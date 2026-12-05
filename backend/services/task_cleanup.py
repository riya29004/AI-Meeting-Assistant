"""Automatic expiration for AI task suggestions awaiting review."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from database import connect

logger = logging.getLogger(__name__)
REVIEW_RETENTION = timedelta(hours=24)
CLEANUP_INTERVAL_SECONDS = 300


def delete_expired_review_tasks(now: datetime | None = None) -> int:
    """Delete needs_review tasks that have been waiting for at least 24 hours."""
    cutoff = ((now or datetime.now(timezone.utc)) - REVIEW_RETENTION).isoformat()
    with connect() as db:
        cursor = db.execute(
            "DELETE FROM tasks WHERE status = 'needs_review' AND created_at <= ?",
            (cutoff,),
        )
        return cursor.rowcount


async def review_expiry_worker() -> None:
    """Run review suggestion cleanup periodically while the API is running."""
    while True:
        try:
            deleted = await asyncio.to_thread(delete_expired_review_tasks)
            if deleted:
                logger.info("Deleted %s task suggestion(s) older than 24 hours", deleted)
        except Exception:
            logger.exception("Review task expiration check failed")
        await asyncio.sleep(CLEANUP_INTERVAL_SECONDS)
