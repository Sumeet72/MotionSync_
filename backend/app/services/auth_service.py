import hashlib
import hmac
import os
import re
import secrets
import smtplib
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Optional

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field, field_validator

from app.database.db import get_connection

EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
OTP_TTL_SECONDS = 300
TOKEN_TTL_DAYS = 7


class OtpRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    email: str = Field(..., min_length=3, max_length=120)

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Name is required")
        return cleaned

    @field_validator("email")
    @classmethod
    def clean_email(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if not EMAIL_REGEX.match(cleaned):
            raise ValueError("Enter a valid email address")
        return cleaned


class OtpRequestResponse(BaseModel):
    message: str
    email: str
    expires_in_seconds: int
    delivery: str


class OtpVerifyRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=120)
    otp: str = Field(..., min_length=6, max_length=6)

    @field_validator("email")
    @classmethod
    def clean_email(cls, v: str) -> str:
        return v.strip().lower()

    @field_validator("otp")
    @classmethod
    def clean_otp(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned.isdigit() or len(cleaned) != 6:
            raise ValueError("OTP must be a 6-digit number")
        return cleaned


class UserProfile(BaseModel):
    id: int
    name: str
    email: str


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserProfile


def _hash_otp(email: str, otp: str) -> str:
    return hashlib.sha256(f"{email}:{otp}".encode("utf-8")).hexdigest()


def _try_send_email(to_email: str, name: str, otp: str) -> bool:
    """Optionally send OTP via SMTP if SMTP environment variables are configured."""
    host = os.environ.get("SMTP_HOST")
    user = os.environ.get("SMTP_USER")
    password = os.environ.get("SMTP_PASS")
    if not (host and user and password):
        return False

    port = int(os.environ.get("SMTP_PORT", "587"))
    msg = EmailMessage()
    msg["Subject"] = "MotionSync Login OTP"
    msg["From"] = user
    msg["To"] = to_email
    msg.set_content(
        f"Hi {name},\n\nYour MotionSync 6-digit login OTP is: {otp}\n"
        f"It expires in {OTP_TTL_SECONDS // 60} minutes.\n"
    )
    with smtplib.SMTP(host, port, timeout=10) as server:
        server.starttls()
        server.login(user, password)
        server.send_message(msg)
    return True


def request_otp(payload: OtpRequest) -> OtpRequestResponse:
    """Generate a 6-digit OTP on the backend, persist its hash, and log/email it.

    Inputs:
        payload: OtpRequest containing user's name and email.
    Logic:
        Invalidates previous unused OTPs for the email, generates a CSPRNG 6-digit
        code, stores its SHA-256 hash with a 5-minute expiration in SQLite, and
        outputs the OTP on the backend console (or SMTP if configured).
    Output:
        OtpRequestResponse confirming generation and expiration window.
    """
    otp = str(secrets.randbelow(900000) + 100000)
    now = datetime.now(timezone.utc)
    expires_at = (now + timedelta(seconds=OTP_TTL_SECONDS)).isoformat()
    otp_hash = _hash_otp(payload.email, otp)

    with get_connection() as conn:
        conn.execute(
            "UPDATE otp_codes SET used = 1 WHERE email = ? AND used = 0",
            (payload.email,),
        )
        conn.execute(
            """
            INSERT INTO otp_codes (email, name, otp_hash, expires_at, used, created_at)
            VALUES (?, ?, ?, ?, 0, ?)
            """,
            (payload.email, payload.name, otp_hash, expires_at, now.isoformat()),
        )

    sent_email = False
    try:
        sent_email = _try_send_email(payload.email, payload.name, otp)
    except Exception as exc:  # pragma: no cover - fallback to console log
        print(f"[MOTIONSYNC OTP EMAIL FALLBACK] {exc}", flush=True)

    print(
        f"\n[MOTIONSYNC BACKEND OTP] User: {payload.name} <{payload.email}> | OTP: {otp} (expires in 5 min)\n",
        flush=True,
    )

    delivery = "email" if sent_email else "backend_console"
    msg = (
        f"OTP sent to {payload.email}."
        if sent_email
        else "OTP generated on backend. Check the FastAPI backend console for your 6-digit code."
    )
    return OtpRequestResponse(
        message=msg,
        email=payload.email,
        expires_in_seconds=OTP_TTL_SECONDS,
        delivery=delivery,
    )


def verify_otp(payload: OtpVerifyRequest) -> AuthResponse:
    """Verify the submitted 6-digit OTP and issue a bearer session token."""
    now = datetime.now(timezone.utc)

    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT * FROM otp_codes
            WHERE email = ? AND used = 0
            ORDER BY id DESC
            LIMIT 1
            """,
            (payload.email,),
        ).fetchone()

        if not row:
            raise HTTPException(status_code=401, detail="No active OTP found. Request a new code.")

        expires_at = datetime.fromisoformat(row["expires_at"])
        if now > expires_at:
            conn.execute("UPDATE otp_codes SET used = 1 WHERE id = ?", (row["id"],))
            raise HTTPException(status_code=401, detail="OTP has expired. Request a new code.")

        expected_hash = row["otp_hash"]
        actual_hash = _hash_otp(payload.email, payload.otp)
        if not hmac.compare_digest(expected_hash, actual_hash):
            raise HTTPException(status_code=401, detail="Invalid OTP code.")

        conn.execute("UPDATE otp_codes SET used = 1 WHERE id = ?", (row["id"],))

        user_row = conn.execute(
            "SELECT * FROM users WHERE email = ?",
            (payload.email,),
        ).fetchone()
        if user_row:
            conn.execute(
                "UPDATE users SET name = ? WHERE id = ?",
                (row["name"], user_row["id"]),
            )
            user_id = int(user_row["id"])
        else:
            cursor = conn.execute(
                "INSERT INTO users (name, email, created_at) VALUES (?, ?, ?)",
                (row["name"], payload.email, now.isoformat()),
            )
            user_id = int(cursor.lastrowid)

        token = secrets.token_urlsafe(32)
        token_expires = (now + timedelta(days=TOKEN_TTL_DAYS)).isoformat()
        conn.execute(
            "INSERT INTO auth_tokens (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (token, user_id, token_expires, now.isoformat()),
        )

        user_out = conn.execute("SELECT id, name, email FROM users WHERE id = ?", (user_id,)).fetchone()

    return AuthResponse(
        access_token=token,
        user=UserProfile(**dict(user_out)),
    )


def get_optional_user(authorization: Optional[str] = Header(default=None)) -> Optional[UserProfile]:
    """Resolve UserProfile from Bearer header if provided, else return None."""
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization[7:].strip()
    if not token:
        return None

    now = datetime.now(timezone.utc)
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.name, u.email, t.expires_at
            FROM auth_tokens t
            JOIN users u ON u.id = t.user_id
            WHERE t.token = ?
            """,
            (token,),
        ).fetchone()

        if not row:
            return None
        if now > datetime.fromisoformat(row["expires_at"]):
            conn.execute("DELETE FROM auth_tokens WHERE token = ?", (token,))
            return None

    return UserProfile(id=int(row["id"]), name=row["name"], email=row["email"])


def require_user(authorization: Optional[str] = Header(default=None)) -> UserProfile:
    """Require a valid Bearer token and return the authenticated UserProfile."""
    user = get_optional_user(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required")
    return user


def logout_token(authorization: Optional[str] = Header(default=None)) -> None:
    """Invalidate the provided Bearer token."""
    if not authorization or not authorization.startswith("Bearer "):
        return
    token = authorization[7:].strip()
    if token:
        with get_connection() as conn:
            conn.execute("DELETE FROM auth_tokens WHERE token = ?", (token,))
