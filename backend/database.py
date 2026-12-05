"""Neon PostgreSQL connection setup and local audio data paths."""

from __future__ import annotations

import os
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("MEETMIND_DATA_DIR") or BACKEND_DIR / "data").expanduser().resolve()
UPLOAD_DIR = DATA_DIR / "recordings"
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()


class PostgresConnection:
    """Adapt the app's portable query placeholders for Neon Postgres."""

    def __init__(self, connection):
        self.connection = connection

    def execute(self, sql, params=()):
        if sql.lstrip().upper().startswith("INSERT OR IGNORE INTO"):
            sql = sql.replace("INSERT OR IGNORE INTO", "INSERT INTO", 1) + " ON CONFLICT DO NOTHING"
        sql = sql.replace("key_points = ?", "key_points = ?::jsonb").replace("decisions = ?", "decisions = ?::jsonb")
        return self.connection.execute(sql.replace("?", "%s"), params)

    def __getattr__(self, name):
        return getattr(self.connection, name)


@contextmanager
def connect():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL is required. Set it in backend/.env using your Neon connection string.")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise RuntimeError("Install backend requirements to connect to Neon Postgres.") from exc
    connection = psycopg.connect(DATABASE_URL, row_factory=dict_row)
    try:
        yield PostgresConnection(connection)
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database() -> None:
    try:
        with connect() as db:
            db.execute("SELECT id FROM users LIMIT 1")
            db.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''")
            db.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT ''")
            # Backfill old email-only assignments to employee accounts in the
            # same workspace so existing tasks remain visible to their owners.
            db.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignee_user_id TEXT REFERENCES users(id) ON DELETE SET NULL")
            db.execute("UPDATE tasks AS task SET assignee_user_id = users.id, assignee = users.email FROM meetings, workspace_members, users WHERE task.assignee_user_id IS NULL AND task.meeting_id = meetings.id AND workspace_members.workspace_id = meetings.workspace_id AND users.id = workspace_members.user_id AND workspace_members.role IN ('employee', 'member') AND lower(task.assignee) = lower(users.email)")
            db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_assignee_user ON tasks(assignee_user_id, status)")
            db.execute("CREATE TABLE IF NOT EXISTS deleted_completed_tasks (task_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, assignee_user_id TEXT REFERENCES users(id) ON DELETE CASCADE, deleted_at TEXT NOT NULL)")
            db.execute("ALTER TABLE deleted_completed_tasks ALTER COLUMN assignee_user_id DROP NOT NULL")
            db.execute("CREATE INDEX IF NOT EXISTS idx_deleted_completed_tasks_user ON deleted_completed_tasks(workspace_id, assignee_user_id)")
            current_time = datetime.now(timezone.utc).isoformat()
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (current_time,))
            db.execute("DELETE FROM invitations WHERE expires_at <= ?", (current_time,))
            db.execute(
                "UPDATE meetings SET status = 'interrupted', ended_at = COALESCE(ended_at, ?), error = ? WHERE status = 'recording'",
                (current_time, "Backend restarted during recording. Any saved audio remains available."),
            )
            db.execute(
                "UPDATE meetings SET status = CASE WHEN transcript != '' THEN 'saved' ELSE 'failed' END, ended_at = COALESCE(ended_at, ?), error = CASE WHEN transcript != '' THEN ? ELSE ? END WHERE status = 'processing'",
                (current_time, "Backend restarted during AI analysis. The transcript was saved; retry analysis.", "Backend restarted during transcription. The recording was retained when available."),
            )
    except Exception as exc:
        raise RuntimeError("Neon connection/schema check failed. Verify DATABASE_URL and run backend/neon_schema.sql.") from exc
    prune_expired_recordings()


def prune_expired_recordings() -> None:
    if os.getenv("KEEP_AUDIO", "false").lower() == "true":
        return
    days = max(0, int(os.getenv("AUDIO_RETENTION_DAYS", "30")))
    cutoff = time.time() - days * 86400
    with connect() as db:
        rows = [dict(row) for row in db.execute("SELECT id, recording_path FROM meetings WHERE recording_path IS NOT NULL AND status NOT IN ('recording', 'processing')").fetchall()]
    for row in rows:
        path = Path(row["recording_path"])
        if path.parent.resolve() != UPLOAD_DIR.resolve():
            continue
        try:
            if path.stat().st_mtime <= cutoff:
                path.unlink(missing_ok=True)
                with connect() as db:
                    db.execute("UPDATE meetings SET recording_path = NULL WHERE id = ?", (row["id"],))
        except FileNotFoundError:
            with connect() as db:
                db.execute("UPDATE meetings SET recording_path = NULL WHERE id = ?", (row["id"],))
