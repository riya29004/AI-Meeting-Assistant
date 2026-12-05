"""Employee-specific task analytics endpoints."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends

from database import connect
from routes.auth import require_employee, require_manager

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/manager")
def manager_analytics(user: dict = Depends(require_manager)):
    today = date.today()
    with connect() as db:
        meetings = db.execute(
            "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE transcript <> '') AS processed "
            "FROM meetings WHERE workspace_id = ?",
            (user["workspace_id"],),
        ).fetchone()
        tasks = db.execute(
            "SELECT tasks.assignee_user_id, tasks.status, tasks.due_date "
            "FROM tasks JOIN meetings ON meetings.id = tasks.meeting_id "
            "WHERE meetings.workspace_id = ? AND tasks.status IN ('pending', 'completed', 'needs_review')",
            (user["workspace_id"],),
        ).fetchall()
        deleted_rows = db.execute(
            "SELECT assignee_user_id, COUNT(*) AS count FROM deleted_completed_tasks "
            "WHERE workspace_id = ? GROUP BY assignee_user_id",
            (user["workspace_id"],),
        ).fetchall()
        employees = db.execute(
            "SELECT users.id, users.email, users.name FROM workspace_members "
            "JOIN users ON users.id = workspace_members.user_id "
            "WHERE workspace_members.workspace_id = ? AND workspace_members.role IN ('employee', 'member') "
            "ORDER BY users.name, users.email",
            (user["workspace_id"],),
        ).fetchall()

    deleted_by_employee = {row["assignee_user_id"]: row["count"] for row in deleted_rows if row["assignee_user_id"]}
    deleted_total = sum(row["count"] for row in deleted_rows)
    employee_totals: dict[str, dict[str, int | str]] = {}
    open_tasks = completed_live = overdue = needs_review = 0
    for employee in employees:
        employee_totals[employee["id"]] = {
            "id": employee["id"],
            "name": str(employee["name"] or "").strip() or employee["email"],
            "email": employee["email"],
            "open": 0,
            "completed": deleted_by_employee.get(employee["id"], 0),
        }
    for task in tasks:
        if task["status"] == "needs_review":
            needs_review += 1
            continue
        if task["status"] == "pending":
            open_tasks += 1
            if task["assignee_user_id"] in employee_totals:
                employee_totals[task["assignee_user_id"]]["open"] += 1
            if task["due_date"]:
                try:
                    if date.fromisoformat(str(task["due_date"])[:10]) < today:
                        overdue += 1
                except ValueError:
                    pass
        elif task["status"] == "completed":
            completed_live += 1
            if task["assignee_user_id"] in employee_totals:
                employee_totals[task["assignee_user_id"]]["completed"] += 1

    completed = completed_live + deleted_total
    assigned = open_tasks + completed
    for employee in employee_totals.values():
        employee["assigned"] = employee["open"] + employee["completed"]
    return {
        "as_of": today.isoformat(),
        "meetings": meetings["total"],
        "processed_meetings": meetings["processed"],
        "assigned": assigned,
        "open": open_tasks,
        "completed": completed,
        "overdue": overdue,
        "needs_review": needs_review,
        "completion_rate": round(completed / assigned * 100) if assigned else 0,
        "employees": list(employee_totals.values()),
    }


@router.get("/employee")
def employee_analytics(user: dict = Depends(require_employee)):
    today = date.today()
    with connect() as db:
        tasks = db.execute(
            """SELECT tasks.status, tasks.due_date
               FROM tasks
               JOIN meetings ON meetings.id = tasks.meeting_id
               WHERE meetings.workspace_id = ?
                 AND tasks.assignee_user_id = ?
                 AND tasks.status IN ('pending', 'completed')""",
            (user["workspace_id"], user["id"]),
        ).fetchall()
        archived_completed = db.execute(
            "SELECT COUNT(*) AS count FROM deleted_completed_tasks WHERE workspace_id = ? AND assignee_user_id = ?",
            (user["workspace_id"], user["id"]),
        ).fetchone()["count"]

    completed = sum(1 for task in tasks if task["status"] == "completed") + archived_completed
    open_tasks = sum(1 for task in tasks if task["status"] == "pending")
    overdue = 0
    for task in tasks:
        if task["status"] != "pending" or not task["due_date"]:
            continue
        try:
            due_date = date.fromisoformat(str(task["due_date"])[:10])
        except ValueError:
            continue
        if due_date < today:
            overdue += 1

    assigned = len(tasks) + archived_completed
    return {
        "as_of": today.isoformat(),
        "assigned": assigned,
        "open": open_tasks,
        "completed": completed,
        "overdue": overdue,
        "completion_rate": round(completed / assigned * 100) if assigned else 0,
    }
