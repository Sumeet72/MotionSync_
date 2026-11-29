import csv
import io
from datetime import datetime, timedelta, timezone
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from app.ai_engine import generate_session_summary
from app.database.db import get_connection


class LandmarkInput(BaseModel):
    x: float
    y: float
    z: float = 0.0
    visibility: float = 1.0


class PoseAnalyzeRequest(BaseModel):
    exercise_name: str = Field(..., min_length=1, max_length=60)
    landmarks: List[LandmarkInput]
    use_3d: bool = False


class PoseAnalyzeResponse(BaseModel):
    exercise_name: str
    primary_angle: Optional[int]
    form_score: int
    status: str
    cue: str


class ExerciseInfo(BaseModel):
    name: str
    category: str
    mode: str
    description: str
    instructions: str
    target_criteria: str


class RoutineStep(BaseModel):
    exercise_name: str
    category: Literal["Yoga", "Fitness"]
    mode: Literal["reps", "hold"]
    target: int


class RoutineInfo(BaseModel):
    id: str
    name: str
    category: Literal["Yoga", "Fitness"]
    description: str
    steps: List[RoutineStep]


class TrendPoint(BaseModel):
    id: int
    exercise_name: str
    avg_form_score: int
    created_at: str


class SessionCreate(BaseModel):
    category: Literal["Yoga", "Fitness"]
    exercise_name: str = Field(..., min_length=1, max_length=60)
    reps: int = Field(0, ge=0, le=10000)
    hold_seconds: int = Field(0, ge=0, le=86400)
    avg_form_score: int = Field(0, ge=0, le=100)
    duration_seconds: int = Field(0, ge=0, le=86400)


class SessionResponse(BaseModel):
    id: int
    category: str
    exercise_name: str
    reps: int
    hold_seconds: int
    avg_form_score: int
    duration_seconds: int
    feedback_summary: str
    created_at: str


class StatsResponse(BaseModel):
    total_sessions: int
    total_reps: int
    total_hold_seconds: int
    average_form_score: int
    favorite_exercise: Optional[str]
    best_form_score: int
    max_reps_session: int
    longest_hold_seconds: int
    current_streak_days: int
    recent_trend: List[TrendPoint]


ROUTINES_CATALOG: List[RoutineInfo] = [
    RoutineInfo(
        id="strength-circuit",
        name="Beginner Strength Circuit",
        category="Fitness",
        description="Full-body strength flow targeting legs, chest, and arms.",
        steps=[
            RoutineStep(exercise_name="Squats", category="Fitness", mode="reps", target=8),
            RoutineStep(exercise_name="Push-ups", category="Fitness", mode="reps", target=6),
            RoutineStep(exercise_name="Lunges", category="Fitness", mode="reps", target=8),
            RoutineStep(exercise_name="Bicep Curls", category="Fitness", mode="reps", target=10),
        ],
    ),
    RoutineInfo(
        id="morning-yoga",
        name="Morning Yoga Flow",
        category="Yoga",
        description="Balanced standing and spine-opening yoga sequence.",
        steps=[
            RoutineStep(exercise_name="Mountain Pose", category="Yoga", mode="hold", target=15),
            RoutineStep(exercise_name="Warrior II", category="Yoga", mode="hold", target=20),
            RoutineStep(exercise_name="Downward Dog", category="Yoga", mode="hold", target=20),
            RoutineStep(exercise_name="Cobra Pose", category="Yoga", mode="hold", target=15),
        ],
    ),
    RoutineInfo(
        id="upper-core-express",
        name="Upper Body & Mobility Express",
        category="Fitness",
        description="Quick upper-body press circuit finished with lateral mobility.",
        steps=[
            RoutineStep(exercise_name="Shoulder Press", category="Fitness", mode="reps", target=8),
            RoutineStep(exercise_name="Push-ups", category="Fitness", mode="reps", target=8),
            RoutineStep(exercise_name="Side Stretch", category="Fitness", mode="hold", target=15),
        ],
    ),
]


def get_routines() -> List[RoutineInfo]:
    """Return curated guided workout routines."""
    return ROUTINES_CATALOG


def create_session(payload: SessionCreate, user_email: str = "") -> SessionResponse:
    """Persist a completed workout session and return the saved record."""
    created_at = datetime.now(timezone.utc).isoformat()
    feedback = generate_session_summary(
        exercise_name=payload.exercise_name,
        category=payload.category,
        reps=payload.reps,
        hold_seconds=payload.hold_seconds,
        avg_form_score=payload.avg_form_score,
        duration_seconds=payload.duration_seconds,
    )

    with get_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO workout_sessions (
                user_email,
                category,
                exercise_name,
                reps,
                hold_seconds,
                avg_form_score,
                duration_seconds,
                feedback_summary,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_email,
                payload.category,
                payload.exercise_name,
                payload.reps,
                payload.hold_seconds,
                payload.avg_form_score,
                payload.duration_seconds,
                feedback,
                created_at,
            ),
        )
        session_id = cursor.lastrowid
        row = conn.execute(
            "SELECT * FROM workout_sessions WHERE id = ?",
            (session_id,),
        ).fetchone()

    return SessionResponse(**dict(row))


def list_sessions(limit: int = 20, user_email: Optional[str] = None) -> List[SessionResponse]:
    """Return the most recent workout sessions (optionally filtered by user_email)."""
    with get_connection() as conn:
        if user_email:
            rows = conn.execute(
                "SELECT * FROM workout_sessions WHERE user_email = ? ORDER BY id DESC LIMIT ?",
                (user_email, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM workout_sessions ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
    return [SessionResponse(**dict(row)) for row in rows]


def delete_session(session_id: int, user_email: Optional[str] = None) -> bool:
    """Delete a workout session by ID. Returns True if a row was removed."""
    with get_connection() as conn:
        if user_email:
            cursor = conn.execute(
                "DELETE FROM workout_sessions WHERE id = ? AND user_email = ?",
                (session_id, user_email),
            )
        else:
            cursor = conn.execute(
                "DELETE FROM workout_sessions WHERE id = ?",
                (session_id,),
            )
        return cursor.rowcount > 0


def _compute_streak_days(created_timestamps: List[str]) -> int:
    """Count consecutive UTC days with at least one logged workout up to today/yesterday."""
    active_dates = set()
    for ts in created_timestamps:
        try:
            dt = datetime.fromisoformat(ts)
            active_dates.add(dt.astimezone(timezone.utc).date())
        except ValueError:
            continue

    if not active_dates:
        return 0

    today = datetime.now(timezone.utc).date()
    cursor_day = today if today in active_dates else (today - timedelta(days=1))
    if cursor_day not in active_dates:
        return 0

    streak = 0
    while cursor_day in active_dates:
        streak += 1
        cursor_day -= timedelta(days=1)
    return streak


def get_stats(user_email: Optional[str] = None) -> StatsResponse:
    """Aggregate workout statistics, personal bests, streak, and recent form trend."""
    where_clause = "WHERE user_email = ?" if user_email else ""
    params = (user_email,) if user_email else ()

    with get_connection() as conn:
        agg = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_sessions,
                COALESCE(SUM(reps), 0) AS total_reps,
                COALESCE(SUM(hold_seconds), 0) AS total_hold_seconds,
                COALESCE(ROUND(AVG(avg_form_score)), 0) AS average_form_score,
                COALESCE(MAX(avg_form_score), 0) AS best_form_score,
                COALESCE(MAX(reps), 0) AS max_reps_session,
                COALESCE(MAX(hold_seconds), 0) AS longest_hold_seconds
            FROM workout_sessions
            {where_clause}
            """,
            params,
        ).fetchone()

        top = conn.execute(
            f"""
            SELECT exercise_name, COUNT(*) AS cnt
            FROM workout_sessions
            {where_clause}
            GROUP BY exercise_name
            ORDER BY cnt DESC, MAX(id) DESC
            LIMIT 1
            """,
            params,
        ).fetchone()

        date_rows = conn.execute(
            f"SELECT created_at FROM workout_sessions {where_clause} ORDER BY id DESC",
            params,
        ).fetchall()

        trend_rows = conn.execute(
            f"""
            SELECT id, exercise_name, avg_form_score, created_at
            FROM workout_sessions
            {where_clause}
            ORDER BY id DESC
            LIMIT 8
            """,
            params,
        ).fetchall()

    streak = _compute_streak_days([row["created_at"] for row in date_rows])
    trend = [TrendPoint(**dict(row)) for row in reversed(trend_rows)]

    return StatsResponse(
        total_sessions=int(agg["total_sessions"]),
        total_reps=int(agg["total_reps"]),
        total_hold_seconds=int(agg["total_hold_seconds"]),
        average_form_score=int(agg["average_form_score"]),
        favorite_exercise=top["exercise_name"] if top else None,
        best_form_score=int(agg["best_form_score"]),
        max_reps_session=int(agg["max_reps_session"]),
        longest_hold_seconds=int(agg["longest_hold_seconds"]),
        current_streak_days=streak,
        recent_trend=trend,
    )


def export_sessions_csv(user_email: Optional[str] = None) -> str:
    """Serialize saved workout sessions into a CSV string."""
    sessions = list_sessions(limit=500, user_email=user_email)
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "ID",
            "Date (UTC)",
            "Category",
            "Exercise",
            "Reps",
            "Hold Seconds",
            "Duration Seconds",
            "Avg Form Score (%)",
            "Coaching Summary",
        ]
    )
    for item in sessions:
        writer.writerow(
            [
                item.id,
                item.created_at,
                item.category,
                item.exercise_name,
                item.reps,
                item.hold_seconds,
                item.duration_seconds,
                item.avg_form_score,
                item.feedback_summary,
            ]
        )
    return buffer.getvalue()
