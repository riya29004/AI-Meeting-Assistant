"""Local account sessions, authentication, and workspace membership routes."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from email.utils import parseaddr
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from database import connect

router = APIRouter(prefix="/api/auth", tags=["authentication"])
COOKIE_NAME = "meetmind_session"
SESSION_DAYS = 7
PBKDF2_ROUNDS = 310_000
LOGIN_ATTEMPTS: dict[str, list[float]] = {}
REGISTER_ATTEMPTS: dict[str, list[float]] = {}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().isoformat()


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, rounds, salt_hex, expected = encoded.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(rounds)).hex()
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_user(token: str | None):
    if not token:
        return None
    with connect() as db:
        row = db.execute("SELECT users.id, users.email, workspace_members.workspace_id, workspace_members.role FROM sessions JOIN users ON users.id = sessions.user_id JOIN workspace_members ON workspace_members.user_id = users.id WHERE sessions.token_hash = ? AND sessions.expires_at > ? ORDER BY workspace_members.joined_at DESC LIMIT 1", (token_hash(token), iso_now())).fetchone()
        if not row:
            return None
        user = dict(row)
        # Normalize existing owner/member rows without requiring a database migration.
        user["role"] = {"owner": "manager", "member": "employee"}.get(user["role"], user["role"])
        return user


def require_user(request: Request) -> dict:
    user = session_user(request.cookies.get(COOKIE_NAME))
    if not user:
        raise HTTPException(status_code=401, detail="Sign in to continue")
    return user


def require_manager(request: Request) -> dict:
    user = require_user(request)
    if user["role"] != "manager":
        raise HTTPException(status_code=403, detail="Manager access is required")
    return user


def require_employee(request: Request) -> dict:
    user = require_user(request)
    if user["role"] != "employee":
        raise HTTPException(status_code=403, detail="Employee access is required")
    return user


def set_session(response: Response, user_id: str) -> None:
    raw_token = secrets.token_urlsafe(32)
    created = utc_now()
    with connect() as db:
        db.execute("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)", (token_hash(raw_token), user_id, (created + timedelta(days=SESSION_DAYS)).isoformat(), created.isoformat()))
    response.set_cookie(COOKIE_NAME, raw_token, max_age=SESSION_DAYS * 86400, httponly=True, secure=False, samesite="strict", path="/")


class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8, max_length=256)
    role: Literal["manager", "employee"] | None = None
    invitation_code: str | None = Field(default=None, min_length=20, max_length=128)


class JoinWorkspace(BaseModel):
    code: str = Field(min_length=20, max_length=128)


class ProfileUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str | None = Field(default=None, max_length=40)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Name cannot be blank")
        return value

    @field_validator("phone")
    @classmethod
    def clean_phone(cls, value: str | None) -> str:
        return (value or "").strip()


def validate_email(value: str) -> str:
    email = value.strip().lower()
    name, parsed = parseaddr(email)
    if name or parsed != email or "@" not in email or "." not in email.rsplit("@", 1)[-1]:
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    return email


def check_rate(request: Request, buckets: dict[str, list[float]], limit: int, window_seconds: int, message: str) -> None:
    ip = request.client.host if request.client else "local"
    current = time.time()
    recent = [stamp for stamp in buckets.get(ip, []) if current - stamp < window_seconds]
    if len(recent) >= limit:
        raise HTTPException(status_code=429, detail=message)
    recent.append(current)
    buckets[ip] = recent


@router.post("/register", status_code=201)
def register(payload: Credentials, response: Response, request: Request):
    check_rate(request, REGISTER_ATTEMPTS, 5, 3600, "Too many account creation attempts. Try again later.")
    email = validate_email(payload.email)
    if len(payload.password) < 8:
        raise HTTPException(status_code=422, detail="Use a password with at least 8 characters")
    role = payload.role or "manager"
    user_id, created = str(uuid.uuid4()), iso_now()
    with connect() as db:
        if db.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="An account with this email already exists")
        invitation = None
        if role == "employee":
            if not payload.invitation_code:
                raise HTTPException(status_code=422, detail="Enter the invitation code from your manager")
            invitation = db.execute("SELECT * FROM invitations WHERE code_hash = ? AND expires_at > ?", (token_hash(payload.invitation_code), iso_now())).fetchone()
            if not invitation:
                raise HTTPException(status_code=404, detail="Invitation is invalid or expired")
            workspace_id = invitation["workspace_id"]
        else:
            workspace_id = str(uuid.uuid4())
        db.execute("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)", (user_id, email, hash_password(payload.password), created))
        if role == "manager":
            workspace_name = email.split("@", 1)[0][:80] + "'s workspace"
            db.execute("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)", (workspace_id, workspace_name, created))
            # One-time migration: assign pre-account local meetings to the first manager.
            db.execute("UPDATE meetings SET workspace_id = ? WHERE workspace_id = ''", (workspace_id,))
        db.execute("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", (workspace_id, user_id, role, created))
        if invitation:
            db.execute("DELETE FROM invitations WHERE code_hash = ?", (token_hash(payload.invitation_code or ""),))
    set_session(response, user_id)
    return {"id": user_id, "email": email, "workspace_id": workspace_id, "role": role}


@router.post("/login")
def login(payload: Credentials, request: Request, response: Response):
    check_rate(request, LOGIN_ATTEMPTS, 8, 900, "Too many sign-in attempts. Wait 15 minutes and try again.")
    email = validate_email(payload.email)
    with connect() as db:
        row = db.execute("SELECT id, email, password_hash FROM users WHERE email = ?", (email,)).fetchone()
    if not row or not verify_password(payload.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Email or password is incorrect")
    user = session_user_for_login(row["id"])
    if not user:
        raise HTTPException(status_code=403, detail="This account is not connected to a workspace")
    if payload.role and payload.role != user["role"]:
        expected = "Manager" if user["role"] == "manager" else "Employee"
        raise HTTPException(status_code=403, detail=f"This account uses the {expected} sign-in")
    LOGIN_ATTEMPTS.pop(request.client.host if request.client else "local", None)
    set_session(response, row["id"])
    return {"id": row["id"], "email": row["email"], "workspace_id": user["workspace_id"], "role": user["role"]}


def session_user_for_login(user_id: str):
    with connect() as db:
        row = db.execute("SELECT workspace_id, role FROM workspace_members WHERE user_id = ? ORDER BY joined_at DESC LIMIT 1", (user_id,)).fetchone()
    if not row:
        return None
    role = {"owner": "manager", "member": "employee"}.get(row["role"], row["role"])
    return {"workspace_id": row["workspace_id"], "role": role}


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE_NAME)
    if token:
        with connect() as db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))
    response.delete_cookie(COOKIE_NAME, path="/", httponly=True, samesite="strict")


@router.get("/me")
def me(request: Request):
    user = require_user(request)
    return {key: user[key] for key in ("id", "email", "workspace_id", "role")}


@router.get("/profile")
def read_profile(request: Request):
    user = require_user(request)
    with connect() as db:
        row = db.execute("SELECT id, email, name, phone FROM users WHERE id = ?", (user["id"],)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Profile not found")
    return dict(row)


@router.patch("/profile")
def update_profile(payload: ProfileUpdate, request: Request):
    user = require_user(request)
    with connect() as db:
        db.execute("UPDATE users SET name = ?, phone = ? WHERE id = ?", (payload.name, payload.phone or "", user["id"]))
        row = db.execute("SELECT id, email, name, phone FROM users WHERE id = ?", (user["id"],)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Profile not found")
    return dict(row)


@router.get("/workspace/members")
def list_members(request: Request):
    user = require_manager(request)
    with connect() as db:
        rows = [dict(row) for row in db.execute("SELECT users.id, users.email, workspace_members.role, workspace_members.joined_at FROM workspace_members JOIN users ON users.id = workspace_members.user_id WHERE workspace_members.workspace_id = ? ORDER BY workspace_members.joined_at", (user["workspace_id"],)).fetchall()]
        for row in rows:
            row["role"] = {"owner": "manager", "member": "employee"}.get(row["role"], row["role"])
        return rows


@router.get("/workspace/employees")
def list_workspace_employees(request: Request):
    user = require_manager(request)
    with connect() as db:
        rows = db.execute(
            "SELECT users.id, users.email, users.name FROM workspace_members "
            "JOIN users ON users.id = workspace_members.user_id "
            "WHERE workspace_members.workspace_id = ? "
            "AND workspace_members.role IN ('employee', 'member') "
            "ORDER BY workspace_members.joined_at, users.email",
            (user["workspace_id"],),
        ).fetchall()
    employees = []
    for row in rows:
        email = row["email"]
        local_part = email.split("@", 1)[0]
        display_name = str(row["name"] or "").strip() or " ".join(part for part in re.split(r"[._+-]+", local_part) if part).title()
        employees.append({"id": row["id"], "email": email, "name": display_name or email})
    return employees


@router.post("/workspace/invitations", status_code=201)
def create_invitation(request: Request):
    user = require_manager(request)
    raw_code = secrets.token_urlsafe(32)
    created = utc_now()
    with connect() as db:
        db.execute("INSERT INTO invitations (code_hash, workspace_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", (token_hash(raw_code), user["workspace_id"], user["id"], (created + timedelta(days=7)).isoformat(), created.isoformat()))
    return {"code": raw_code, "expires_at": (created + timedelta(days=7)).isoformat()}


@router.post("/workspace/join")
def join_workspace(payload: JoinWorkspace, request: Request):
    user = require_user(request)
    if user["role"] != "employee":
        raise HTTPException(status_code=403, detail="Only employee accounts can join a workspace")
    with connect() as db:
        invitation = db.execute("SELECT * FROM invitations WHERE code_hash = ? AND expires_at > ?", (token_hash(payload.code), iso_now())).fetchone()
        if not invitation:
            raise HTTPException(status_code=404, detail="Invitation is invalid or expired")
        db.execute("INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'employee', ?)", (invitation["workspace_id"], user["id"], iso_now()))
        # Invitations are one-use to prevent forwarded codes from being reused.
        db.execute("DELETE FROM invitations WHERE code_hash = ?", (token_hash(payload.code),))
        return {"workspace_id": invitation["workspace_id"], "message": "You joined the workspace. It is now your active workspace."}

