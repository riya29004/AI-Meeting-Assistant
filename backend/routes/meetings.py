"""Meeting, audio streaming, transcript, and task API routes."""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocketState

from database import UPLOAD_DIR, connect
from routes.auth import COOKIE_NAME, require_manager, require_user, session_user
from services.analysis import analyze_transcript
from services.reminders import send_task_assignment_email
from services.transcription import transcribe_file
from services.speakers import label_speakers

router = APIRouter(prefix="/api/meetings", tags=["meetings"])
logger = logging.getLogger(__name__)
MAX_RECORDING_BYTES = int(os.getenv("MAX_RECORDING_MB", "500")) * 1024 * 1024
MAX_CHUNK_BYTES = 8 * 1024 * 1024


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def send_processing_phase(websocket: WebSocket, phase: str) -> None:
    if websocket.application_state != WebSocketState.CONNECTED:
        return
    try:
        await websocket.send_json({"type": "status", "status": "processing", "phase": phase})
    except Exception:
        # Processing continues and is saved even if the browser has disconnected.
        pass


def json_list(value: Any) -> list[str]:
    if isinstance(value, str):
        return json.loads(value or "[]")
    return value or []


def update_meeting_record(meeting_id: str, values: dict[str, Any]) -> None:
    assignments = ", ".join(f"{column} = ?" for column in values)
    with connect() as db:
        db.execute(f"UPDATE meetings SET {assignments} WHERE id = ?", (*values.values(), meeting_id))


def insert_transcript_segment(meeting_id: str, segment: dict[str, Any]) -> None:
    values = {
        "meeting_id": meeting_id,
        "start_seconds": segment["start"],
        "end_seconds": segment["end"],
        "speaker": segment.get("speaker"),
        "text": segment["text"],
        "created_at": now(),
    }
    with connect() as db:
        db.execute("INSERT INTO transcript_segments (meeting_id, start_seconds, end_seconds, speaker, text, created_at) VALUES (?, ?, ?, ?, ?, ?)", tuple(values.values()))


def get_transcript_segments(meeting_id: str) -> list[dict[str, Any]]:
    with connect() as db:
        return [dict(row) for row in db.execute("SELECT start_seconds AS start, end_seconds AS end, speaker, text FROM transcript_segments WHERE meeting_id = ? ORDER BY start_seconds", (meeting_id,)).fetchall()]


def public_meeting(row: Any, db: Any) -> dict:
    meeting = dict(row)
    meeting["key_points"] = json_list(meeting.get("key_points"))
    meeting["decisions"] = json_list(meeting.get("decisions"))
    tasks = [dict(item) for item in db.execute("SELECT tasks.*, users.email AS account_email FROM tasks LEFT JOIN users ON users.id = tasks.assignee_user_id WHERE tasks.meeting_id = ? ORDER BY tasks.created_at", (meeting["id"],))]
    for task in tasks:
        task["assignee"] = task.pop("account_email") or task["assignee"] or ""
    meeting["tasks"] = tasks
    meeting["segments"] = [dict(item) for item in db.execute("SELECT start_seconds AS start, end_seconds AS end, speaker, text FROM transcript_segments WHERE meeting_id = ? ORDER BY start_seconds", (meeting["id"],))]
    meeting.pop("recording_path", None)
    return meeting


class MeetingCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    assignee_user_id: str | None = Field(default=None, max_length=64)
    due_date: str | None = Field(default=None, max_length=40)
    status: str | None = Field(default=None, pattern="^(needs_review|pending|completed|rejected)$")


@router.post("", status_code=201)
def create_meeting(payload: MeetingCreate, user: dict = Depends(require_manager)):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Meeting title cannot be blank")
    meeting_id, created_at = str(uuid.uuid4()), now()
    with connect() as db:
        db.execute("INSERT INTO meetings (id, workspace_id, title, status, created_at) VALUES (?, ?, ?, 'ready', ?)", (meeting_id, user["workspace_id"], title, created_at))
        row = db.execute("SELECT * FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        return public_meeting(row, db)


@router.get("")
def list_meetings(user: dict = Depends(require_user)):
    if user["role"] not in {"manager", "employee"}:
        raise HTTPException(status_code=403, detail="This account has no valid workspace role")
    with connect() as db:
        if user["role"] == "employee":
            rows = db.execute(
                "SELECT meetings.id AS workspace_meeting_id, meetings.title AS workspace_meeting_title, "
                "meetings.created_at AS workspace_meeting_created_at, tasks.*, users.email AS account_email "
                "FROM meetings JOIN tasks ON tasks.meeting_id = meetings.id "
                "JOIN users ON users.id = tasks.assignee_user_id "
                "WHERE meetings.workspace_id = ? AND tasks.assignee_user_id = ? "
                "AND tasks.status IN ('pending', 'completed') "
                "ORDER BY meetings.created_at DESC, tasks.created_at",
                (user["workspace_id"], user["id"]),
            ).fetchall()
            employee_records: dict[str, dict[str, Any]] = {}
            for row in rows:
                meeting_id = row["workspace_meeting_id"]
                if meeting_id not in employee_records:
                    employee_records[meeting_id] = {
                        "id": meeting_id,
                        "title": row["workspace_meeting_title"],
                        "created_at": row["workspace_meeting_created_at"],
                        "tasks": [],
                    }
                task = dict(row)
                task.pop("workspace_meeting_id", None)
                task.pop("workspace_meeting_title", None)
                task.pop("workspace_meeting_created_at", None)
                task["assignee"] = task.pop("account_email") or task["assignee"] or ""
                employee_records[meeting_id]["tasks"].append(task)
            # Employee task views must not expose the meeting transcript or other employees' work.
            return list(employee_records.values())
        rows = db.execute("SELECT * FROM meetings WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 500", (user["workspace_id"],)).fetchall()
        meetings = [dict(row) for row in rows]
        if not meetings:
            return []
        meeting_ids = [meeting["id"] for meeting in meetings]
        placeholders = ", ".join("?" for _ in meeting_ids)
        task_rows = db.execute(
            f"SELECT tasks.*, users.email AS account_email FROM tasks "
            f"LEFT JOIN users ON users.id = tasks.assignee_user_id "
            f"WHERE tasks.meeting_id IN ({placeholders}) ORDER BY tasks.created_at",
            tuple(meeting_ids),
        ).fetchall()
        tasks_by_meeting: dict[str, list[dict[str, Any]]] = {meeting_id: [] for meeting_id in meeting_ids}
        for row in task_rows:
            task = dict(row)
            task["assignee"] = task.pop("account_email") or task["assignee"] or ""
            tasks_by_meeting[task["meeting_id"]].append(task)
        for meeting in meetings:
            meeting["key_points"] = json_list(meeting.get("key_points"))
            meeting["decisions"] = json_list(meeting.get("decisions"))
            meeting["tasks"] = tasks_by_meeting[meeting["id"]]
            meeting.pop("recording_path", None)
        return meetings


@router.get("/{meeting_id}")
def get_meeting(meeting_id: str, user: dict = Depends(require_manager)):
    with connect() as db:
        row = db.execute("SELECT * FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Meeting not found")
        return public_meeting(row, db)


@router.delete("/{meeting_id}", status_code=204)
def delete_meeting(meeting_id: str, user: dict = Depends(require_manager)):
    with connect() as db:
        row = db.execute("SELECT recording_path FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Meeting not found")
        recording = Path(row["recording_path"]) if row["recording_path"] else None
        db.execute("DELETE FROM meetings WHERE id = ?", (meeting_id,))
    if recording and recording.parent.resolve() == UPLOAD_DIR.resolve():
        recording.unlink(missing_ok=True)


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    assignee_user_id: str | None = Field(default=None, max_length=64)
    due_date: str | None = Field(default=None, max_length=40)


@router.post("/{meeting_id}/tasks", status_code=201)
def create_task(meeting_id: str, payload: TaskCreate, user: dict = Depends(require_manager)):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Task title cannot be blank")
    task_id = str(uuid.uuid4())
    with connect() as db:
        meeting = db.execute("SELECT id, title FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        if not meeting:
            raise HTTPException(status_code=404, detail="Meeting not found")
        employee_email = validate_task_assignee(db, payload.assignee_user_id, user["workspace_id"])
        status = "pending" if payload.assignee_user_id else "needs_review"
        db.execute("INSERT INTO tasks (id, meeting_id, title, assignee, assignee_user_id, due_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (task_id, meeting_id, title, employee_email, payload.assignee_user_id, payload.due_date, status, now()))
        created = dict(db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())
    if payload.assignee_user_id:
        created["assignment_email_status"] = send_task_assignment_email(
            employee_email,
            title=title,
            due_date=payload.due_date,
            meeting_title=str(meeting["title"]),
        )
    return created


def validate_task_assignee(db: Any, employee_id: str | None, workspace_id: str) -> str:
    if not employee_id:
        return ""
    employee = db.execute("SELECT users.email FROM users JOIN workspace_members ON workspace_members.user_id = users.id WHERE users.id = ? AND workspace_members.workspace_id = ? AND workspace_members.role IN ('employee', 'member')", (employee_id, workspace_id)).fetchone()
    if not employee:
        raise HTTPException(status_code=422, detail="Choose an employee from this workspace")
    return employee["email"]


def match_employee_name(db: Any, workspace_id: str, spoken_name: Any) -> Any | None:
    """Match an explicitly extracted assignee name to one unique workspace employee."""
    if not isinstance(spoken_name, str) or not spoken_name.strip():
        return None
    target_parts = [part.casefold() for part in re.findall(r"[\w]+", spoken_name, flags=re.UNICODE) if len(part) > 1]
    if not target_parts:
        return None
    target = "".join(target_parts)
    employees = db.execute(
        "SELECT users.id, users.email, users.name FROM workspace_members "
        "JOIN users ON users.id = workspace_members.user_id "
        "WHERE workspace_members.workspace_id = ? "
        "AND workspace_members.role IN ('employee', 'member')",
        (workspace_id,),
    ).fetchall()
    matches = []
    for employee in employees:
        local = re.sub(r"[._+-]+", " ", employee["email"].split("@", 1)[0])
        parts = [part.casefold() for part in re.findall(r"[\w]+", f"{employee['name'] or ''} {local}", flags=re.UNICODE) if len(part) > 1]
        aliases = {"".join(parts), *parts}
        if target in aliases or (len(target_parts) > 1 and all(part in parts for part in target_parts)):
            matches.append(employee)
    return matches[0] if len(matches) == 1 else None


def task_assignee(db: Any, workspace_id: str, task: dict[str, Any]) -> tuple[str, str]:
    employee = match_employee_name(db, workspace_id, task.get("assignee"))
    if employee is None:
        return "", ""
    return employee["id"], employee["email"]


@router.post("/{meeting_id}/analyze")
async def analyze_meeting(meeting_id: str, user: dict = Depends(require_manager)):
    with connect() as db:
        meeting = db.execute("SELECT transcript FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    if not meeting["transcript"].strip():
        raise HTTPException(status_code=409, detail="A transcript is required before analysis")
    try:
        result = await run_in_threadpool(analyze_transcript, meeting["transcript"], meeting_id)
        if result.get("status") != "complete":
            raise RuntimeError("Configure an LLM provider in backend/.env before rerunning analysis.")
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    with connect() as db:
        db.execute("UPDATE meetings SET summary = ?, key_points = ?, decisions = ?, error = NULL WHERE id = ? AND workspace_id = ?", (result["summary"], json.dumps(result["key_points"]), json.dumps(result["decisions"]), meeting_id, user["workspace_id"]))
        db.execute("DELETE FROM tasks WHERE meeting_id = ? AND status = 'needs_review'", (meeting_id,))
        for task in result["tasks"]:
            title = str(task.get("title", "")).strip()[:300]
            if title:
                assignee_id, assignee_email = task_assignee(db, user["workspace_id"], task)
                db.execute("INSERT INTO tasks (id, meeting_id, title, assignee, assignee_user_id, due_date, status, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, 'needs_review', ?, ?)", (str(uuid.uuid4()), meeting_id, title, assignee_email, assignee_id or None, str(task.get("due_date", ""))[:40] or None, str(task.get("source_text", ""))[:1000], now()))
        row = db.execute("SELECT * FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        return public_meeting(row, db)

@router.patch("/{meeting_id}/tasks/{task_id}")
def update_task(meeting_id: str, task_id: str, payload: TaskUpdate, user: dict = Depends(require_user)):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Provide at least one task field to update")
    if any(value is None for key, value in changes.items() if key not in {"due_date", "assignee_user_id"}):
        raise HTTPException(status_code=422, detail="Task fields cannot be null")
    if user["role"] == "employee":
        if set(changes) != {"status"} or changes["status"] not in {"pending", "completed"}:
            raise HTTPException(status_code=403, detail="Employees can only update the status of their assigned tasks")
    elif user["role"] != "manager":
        raise HTTPException(status_code=403, detail="This account has no valid workspace role")
    assignment_email: str | None = None
    assignment_payload: dict[str, str | None] | None = None
    with connect() as db:
        query = "SELECT tasks.*, meetings.title AS meeting_title FROM tasks JOIN meetings ON meetings.id = tasks.meeting_id WHERE tasks.id = ? AND tasks.meeting_id = ? AND meetings.workspace_id = ?"
        params: tuple[Any, ...] = (task_id, meeting_id, user["workspace_id"])
        if user["role"] == "employee":
            query += " AND tasks.assignee_user_id = ? AND tasks.status IN ('pending', 'completed')"
            params += (user["id"],)
        current = db.execute(query, params).fetchone()
        if not current:
            raise HTTPException(status_code=404, detail="Task not found")

        if user["role"] == "manager" and "assignee_user_id" in changes:
            changes["assignee"] = validate_task_assignee(db, changes["assignee_user_id"], user["workspace_id"])
        new_assignee_id = changes.get("assignee_user_id", current["assignee_user_id"])
        new_status = changes.get("status", current["status"])
        if user["role"] == "manager" and new_status == "pending" and not new_assignee_id:
            raise HTTPException(status_code=422, detail="Assign this task to a workspace employee before confirming it")

        # Notify on first confirmation and on reassignment of an already active task.
        assignment_changed = bool(new_assignee_id and new_assignee_id != current["assignee_user_id"])
        newly_confirmed = new_status == "pending" and current["status"] != "pending"
        if user["role"] == "manager" and new_assignee_id and new_status == "pending" and (assignment_changed or newly_confirmed):
            assignment_email = validate_task_assignee(db, new_assignee_id, user["workspace_id"])
            assignment_payload = {
                "title": str(changes.get("title", current["title"])),
                "due_date": changes.get("due_date", current["due_date"]),
                "meeting_title": str(current["meeting_title"]),
            }

        db.execute("UPDATE tasks SET " + ", ".join(f"{key} = ?" for key in changes) + " WHERE id = ? AND meeting_id = ?", (*changes.values(), task_id, meeting_id))
        updated = dict(db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())

    if assignment_email and assignment_payload:
        updated["assignment_email_status"] = send_task_assignment_email(assignment_email, **assignment_payload)
    return updated


@router.delete("/{meeting_id}/tasks/{task_id}", status_code=204)
def delete_completed_task(meeting_id: str, task_id: str, user: dict = Depends(require_manager)):
    with connect() as db:
        task = db.execute(
            "SELECT tasks.id, tasks.assignee_user_id, meetings.workspace_id "
            "FROM tasks JOIN meetings ON meetings.id = tasks.meeting_id "
            "WHERE tasks.id = ? AND tasks.meeting_id = ? AND meetings.workspace_id = ? AND tasks.status = 'completed' FOR UPDATE OF tasks",
            (task_id, meeting_id, user["workspace_id"]),
        ).fetchone()
        if not task:
            exists = db.execute(
                "SELECT 1 FROM tasks JOIN meetings ON meetings.id = tasks.meeting_id "
                "WHERE tasks.id = ? AND tasks.meeting_id = ? AND meetings.workspace_id = ?",
                (task_id, meeting_id, user["workspace_id"]),
            ).fetchone()
            if not exists:
                raise HTTPException(status_code=404, detail="Task not found")
            raise HTTPException(status_code=409, detail="Only completed tasks can be deleted")
        db.execute(
            "INSERT INTO deleted_completed_tasks (task_id, workspace_id, assignee_user_id, deleted_at) VALUES (?, ?, ?, ?) ON CONFLICT (task_id) DO NOTHING",
            (task["id"], task["workspace_id"], task["assignee_user_id"], now()),
        )
        db.execute("DELETE FROM tasks WHERE id = ? AND meeting_id = ?", (task_id, meeting_id))


@router.get("/{meeting_id}/minutes", response_class=PlainTextResponse)
def download_minutes(meeting_id: str, user: dict = Depends(require_manager)):
    with connect() as db:
        row = db.execute("SELECT * FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Meeting not found")
        tasks = db.execute("SELECT * FROM tasks WHERE meeting_id = ? ORDER BY created_at", (meeting_id,)).fetchall()
    points, decisions = json_list(row["key_points"]), json_list(row["decisions"])
    body = [f"# {row['title']}", "", f"Date: {row['created_at']}", f"Status: {row['status']}", "", "## Summary", row["summary"] or "No summary available.", "", "## Key points"]
    body += [f"- {item}" for item in points] or ["- No key points available."]
    body += ["", "## Decisions"] + ([f"- {item}" for item in decisions] or ["- No decisions available."])
    body += ["", "## Action items"]
    body += [f"- [{task['status']}] {task['title']} — {task['assignee'] or 'Unassigned'} — due {task['due_date'] or 'not set'}" for task in tasks] or ["- No action items."]
    body += ["", "## Transcript", row["transcript"] or "No transcript available.", ""]
    return PlainTextResponse("\n".join(body), headers={"Content-Disposition": f'attachment; filename="minutes-{meeting_id}.md"'})


@router.get("/calendar/export.ics", response_class=PlainTextResponse)
def export_calendar(user: dict = Depends(require_manager)):
    with connect() as db:
        tasks = db.execute("SELECT tasks.*, meetings.title AS meeting_title FROM tasks JOIN meetings ON meetings.id = tasks.meeting_id WHERE tasks.due_date IS NOT NULL AND tasks.status != 'rejected' AND meetings.workspace_id = ? ORDER BY tasks.due_date", (user["workspace_id"],)).fetchall()
    def escape(value: str) -> str:
        return value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MeetMind//Local Calendar//EN", "CALSCALE:GREGORIAN"]
    for task in tasks:
        try:
            due = datetime.fromisoformat(task["due_date"][:10]).strftime("%Y%m%d")
        except ValueError:
            continue
        lines.extend(["BEGIN:VEVENT", f"UID:{task['id']}@meetmind.local", f"DTSTAMP:{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}", f"DTSTART;VALUE=DATE:{due}", f"SUMMARY:{escape(task['title'])}", f"DESCRIPTION:{escape('Meeting: ' + task['meeting_title'] + '. Assignee: ' + (task['assignee'] or 'Unassigned'))}", "END:VEVENT"])
    lines.append("END:VCALENDAR")
    return PlainTextResponse("\r\n".join(lines), media_type="text/calendar", headers={"Content-Disposition": 'attachment; filename="meetmind-tasks.ics"'})

@router.websocket("/{meeting_id}/audio")
async def stream_audio(websocket: WebSocket, meeting_id: str):
    origin = websocket.headers.get("origin", "")
    allowed = {"http://localhost:5173", "http://127.0.0.1:5173"}
    if origin not in allowed:
        await websocket.close(code=4403, reason="Origin not allowed")
        return
    user = session_user(websocket.cookies.get(COOKIE_NAME))
    if not user:
        await websocket.close(code=4401, reason="Sign in to continue")
        return
    if user["role"] != "manager":
        await websocket.close(code=4403, reason="Manager access is required")
        return
    with connect() as db:
        row = db.execute("SELECT id, status FROM meetings WHERE id = ? AND workspace_id = ?", (meeting_id, user["workspace_id"])).fetchone()
    if row is None or row["status"] not in {"ready", "failed", "interrupted"}:
        await websocket.close(code=4409, reason="Meeting unavailable")
        return
    await websocket.accept()
    recording_path = UPLOAD_DIR / f"{meeting_id}.webm"
    total_bytes, elapsed = 0, 0.0
    seen_segments: set[tuple[int, str]] = set()
    transcription_failed = False
    transcription_error = ""
    preview_attempted = False
    command_started = False
    finalized = False
    client_disconnected = False
    try:
        with recording_path.open("xb") as recording:
            while True:
                try:
                    message = await websocket.receive()
                except WebSocketDisconnect:
                    # A dropped browser connection still leaves a usable recording.
                    client_disconnected = True
                    break
                if message.get("type") == "websocket.disconnect":
                    # Starlette returns the disconnect event from receive(); do not
                    # call receive() again after it, or it raises RuntimeError.
                    client_disconnected = True
                    break
                if message.get("bytes") is not None:
                    chunk = message["bytes"]
                    if len(chunk) > MAX_CHUNK_BYTES or total_bytes + len(chunk) > MAX_RECORDING_BYTES:
                        await websocket.send_json({"type": "error", "message": "Recording size limit reached. Stop the meeting and try a shorter recording."})
                        raise ValueError("Recording limit exceeded")
                    recording.write(chunk)
                    total_bytes += len(chunk)
                    elapsed += 3
                    recording.flush()
                    # Transcribe one short preview, not a growing copy of the entire
                    # recording every few seconds. Reprocessing every prefix made
                    # long meetings increasingly slow and competed with audio capture.
                    if elapsed >= 30 and total_bytes > 4096 and not preview_attempted:
                        elapsed = 0
                        preview_attempted = True
                        snapshot_path: Path | None = None
                        try:
                            with tempfile.NamedTemporaryFile(suffix=".webm", dir=UPLOAD_DIR, delete=False) as snapshot:
                                snapshot_path = Path(snapshot.name)
                            with recording_path.open("rb") as source, snapshot_path.open("wb") as target:
                                shutil.copyfileobj(source, target)
                            segments = await run_in_threadpool(transcribe_file, snapshot_path)
                            for segment in segments:
                                key = (round(segment["start"]), segment["text"])
                                if key not in seen_segments:
                                    seen_segments.add(key)
                                    insert_transcript_segment(meeting_id, segment)
                                    await websocket.send_json({"type": "transcript", "segment": segment})
                        except RuntimeError as exc:
                            transcription_failed, transcription_error = True, str(exc)
                            await websocket.send_json({"type": "notice", "message": transcription_error})
                        except Exception:
                            # Growing WebM snapshots may not be decodable until the recorder finalizes.
                            pass
                        finally:
                            if snapshot_path is not None:
                                snapshot_path.unlink(missing_ok=True)
                    continue
                if message.get("text"):
                    command = json.loads(message["text"])
                    if command.get("type") == "start" and not command_started:
                        command_started = True
                        update_meeting_record(meeting_id, {"status": "recording", "started_at": now(), "recording_path": str(recording_path), "error": None})
                        await websocket.send_json({"type": "status", "status": "recording"})
                    elif command.get("type") == "stop":
                        break
        if not command_started:
            raise ValueError("Recording session did not start")
        update_meeting_record(meeting_id, {"status": "processing", "ended_at": now(), "recording_path": str(recording_path)})
        if client_disconnected:
            logger.warning("Audio WebSocket disconnected for meeting %s; finalizing received audio", meeting_id)
        await send_processing_phase(websocket, "transcription")
        final_segments: list[dict[str, Any]] = []
        try:
            final_segments = await run_in_threadpool(transcribe_file, recording_path)
            transcription_failed, transcription_error = False, ""
        except RuntimeError as exc:
            transcription_failed, transcription_error = True, str(exc)
        except Exception:
            logger.exception("Final transcription failed for meeting %s", meeting_id)
            transcription_failed, transcription_error = True, "Transcription failed. The recording was retained for retry."
        if not final_segments and not transcription_failed:
            transcription_failed = True
            transcription_error = "Whisper did not detect speech in this recording. Check the shared-tab audio and try again."
        if transcription_failed:
            # Keep interim segments as a recoverable partial transcript; do not call the LLM on failed ASR.
            final_segments = get_transcript_segments(meeting_id)
        speaker_notice = None
        if final_segments and not transcription_failed:
            await send_processing_phase(websocket, "speaker_labels")
            try:
                final_segments, speaker_notice = await run_in_threadpool(label_speakers, recording_path, final_segments)
            except Exception:
                logger.exception("Speaker labeling failed for meeting %s", meeting_id)
                speaker_notice = "Speaker labels could not be generated; the transcript is still available."
        transcript = "\n".join(f"[{part['start']:0.1f}s] {part['speaker'] + ': ' if part.get('speaker') else ''}{part['text']}" for part in final_segments)
        if not transcription_failed:
            # Replace interim snapshots with the finalized transcript segments.
            with connect() as db:
                db.execute("DELETE FROM transcript_segments WHERE meeting_id = ?", (meeting_id,))
                for segment in final_segments:
                    db.execute("INSERT INTO transcript_segments (meeting_id, start_seconds, end_seconds, speaker, text, created_at) VALUES (?, ?, ?, ?, ?, ?)", (meeting_id, segment["start"], segment["end"], segment["speaker"], segment["text"], now()))
        analysis: dict[str, Any] = {"summary": "", "key_points": [], "decisions": [], "tasks": [], "status": "skipped"}
        analysis_error = ""
        if transcript and not transcription_failed:
            await send_processing_phase(websocket, "analysis")
            try:
                analysis = await run_in_threadpool(analyze_transcript, transcript, meeting_id)
            except Exception as exc:
                logger.exception("Meeting analysis failed for meeting %s", meeting_id)
                analysis_error = f"Transcript saved, but AI analysis did not complete. You can retry it later. ({exc})"
        final_status = "failed" if transcription_failed else ("completed" if transcript else "saved")
        await send_processing_phase(websocket, "saving")
        with connect() as db:
            meeting_row = db.execute("SELECT workspace_id FROM meetings WHERE id = ?", (meeting_id,)).fetchone()
            meeting_workspace_id = meeting_row["workspace_id"] if meeting_row else ""
            db.execute("UPDATE meetings SET status = ?, ended_at = COALESCE(ended_at, ?), transcript = ?, summary = ?, key_points = ?, decisions = ?, error = ? WHERE id = ?", (final_status, now(), transcript, analysis.get("summary", ""), json.dumps(analysis.get("key_points", [])), json.dumps(analysis.get("decisions", [])), analysis_error or transcription_error, meeting_id))
            for task in analysis.get("tasks", []):
                title = str(task.get("title", "")).strip()[:300]
                if title:
                    assignee_id, assignee_email = task_assignee(db, meeting_workspace_id, task)
                    db.execute("INSERT INTO tasks (id, meeting_id, title, assignee, assignee_user_id, due_date, status, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, 'needs_review', ?, ?)", (str(uuid.uuid4()), meeting_id, title, assignee_email, assignee_id or None, str(task.get("due_date", ""))[:40] or None, str(task.get("source_text", ""))[:1000], now()))
        finalized = True
        retention_days = int(os.getenv("AUDIO_RETENTION_DAYS", "30"))
        if retention_days <= 0:
            recording_path.unlink(missing_ok=True)
            update_meeting_record(meeting_id, {"recording_path": None})
        if analysis_error:
            process_message = analysis_error
        elif transcription_error:
            process_message = transcription_error
        elif not transcript:
            process_message = "Recording saved. Install faster-whisper to enable transcription."
        elif analysis.get("status") != "complete":
            process_message = "Transcript saved. Configure an LLM provider to generate meeting insights."
        else:
            process_message = ""
        message = "; ".join(item for item in (process_message, speaker_notice) if item)
        try:
            await websocket.send_json({"type": "complete", "status": final_status, "transcript": transcript, "analysis": analysis, "speaker_notice": speaker_notice, "message": message})
        except Exception:
            # Final results are durable even if the client closed before receiving them.
            logger.info("Final results for meeting %s were saved after the client disconnected", meeting_id)
    except WebSocketDisconnect:
        logger.warning("Audio WebSocket disconnected for meeting %s before completion", meeting_id)
        update_meeting_record(meeting_id, {"status": "interrupted", "ended_at": now(), "recording_path": str(recording_path) if recording_path.exists() else None, "error": "Audio connection ended before processing completed. The recording was retained when available."})
    except Exception:
        logger.exception("Audio recording pipeline failed for meeting %s", meeting_id)
        if finalized:
            # Results are committed; a failed final notification must not undo them.
            return
        error_message = "Recording processing failed. Check the backend terminal for details; the recording was retained when available."
        partial_segments = get_transcript_segments(meeting_id)
        partial_transcript = "\n".join(f"[{item['start']:0.1f}s] {item['speaker'] + ': ' if item['speaker'] else ''}{item['text']}" for item in partial_segments)
        update_meeting_record(meeting_id, {"status": "failed", "ended_at": now(), "recording_path": str(recording_path) if recording_path.exists() else None, "transcript": partial_transcript, "error": error_message})
        try:
            if websocket.application_state == WebSocketState.CONNECTED:
                await websocket.send_json({"type": "error", "status": "failed", "message": error_message, "transcript": partial_transcript})
                await websocket.close()
        except Exception:
            # The client may already have disconnected while the server was processing audio.
            pass
