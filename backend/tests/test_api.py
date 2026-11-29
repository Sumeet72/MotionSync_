import pytest
from fastapi.testclient import TestClient

from app.ai_engine import analyze_pose, calculate_angle_2d, calculate_angle_3d
from app.database.db import init_db
from app.main import app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_motionsyncai.db"
    monkeypatch.setenv("MOTIONSYNCAI_DB_PATH", str(db_file))
    init_db()
    with TestClient(app) as test_client:
        yield test_client


def _make_landmarks(overrides=None):
    points = [{"x": 0.5, "y": 0.5, "z": 0.0, "visibility": 0.0} for _ in range(33)]
    if overrides:
        for idx, val in overrides.items():
            points[idx] = val
    return points


def test_angle_calculations():
    a = {"x": 0.0, "y": 1.0, "z": 0.0}
    b = {"x": 0.0, "y": 0.0, "z": 0.0}
    c = {"x": 1.0, "y": 0.0, "z": 0.0}
    assert calculate_angle_2d(a, b, c) == 90
    assert calculate_angle_3d(a, b, c) == 90


def test_health_exercises_and_routines(client):
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    exercises = client.get("/api/exercises")
    assert exercises.status_code == 200
    names = {item["name"] for item in exercises.json()}
    assert {
        "Mountain Pose",
        "Tree Pose",
        "Warrior II",
        "Chair Pose",
        "Downward Dog",
        "Cobra Pose",
        "Squats",
        "Lunges",
        "Bicep Curls",
        "Push-ups",
        "Shoulder Press",
        "Side Stretch",
    } <= names

    routines = client.get("/api/routines")
    assert routines.status_code == 200
    routine_data = routines.json()
    assert len(routine_data) >= 3
    assert all(len(r["steps"]) >= 3 for r in routine_data)


def test_analyze_pose_endpoint(client):
    landmarks = _make_landmarks(
        {
            11: {"x": 0.5, "y": 0.2, "z": 0.0, "visibility": 0.99},
            23: {"x": 0.5, "y": 0.5, "z": 0.0, "visibility": 0.99},
            25: {"x": 0.7, "y": 0.5, "z": 0.0, "visibility": 0.99},
            27: {"x": 0.7, "y": 0.8, "z": 0.0, "visibility": 0.99},
        }
    )
    response = client.post(
        "/api/analyze-pose",
        json={"exercise_name": "Squats", "landmarks": landmarks, "use_3d": False},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["primary_angle"] == 90
    assert data["status"] == "good"
    assert data["form_score"] >= 75

    hidden = [{"x": 0.5, "y": 0.5, "z": 0.0, "visibility": 0.1} for _ in range(33)]
    res_hidden = analyze_pose("Squats", hidden)
    assert res_hidden["status"] == "waiting"


def test_session_crud_stats_and_csv_export(client):
    empty_stats = client.get("/api/stats").json()
    assert empty_stats["total_sessions"] == 0
    assert empty_stats["current_streak_days"] == 0
    assert empty_stats["recent_trend"] == []

    created = client.post(
        "/api/sessions",
        json={
            "category": "Fitness",
            "exercise_name": "Squats",
            "reps": 12,
            "hold_seconds": 0,
            "avg_form_score": 88,
            "duration_seconds": 45,
        },
    )
    assert created.status_code == 201
    session = created.json()
    assert session["exercise_name"] == "Squats"
    assert session["reps"] == 12
    assert "12 reps" in session["feedback_summary"]

    listed = client.get("/api/sessions")
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    stats = client.get("/api/stats").json()
    assert stats["total_sessions"] == 1
    assert stats["total_reps"] == 12
    assert stats["average_form_score"] == 88
    assert stats["best_form_score"] == 88
    assert stats["max_reps_session"] == 12
    assert stats["current_streak_days"] == 1
    assert len(stats["recent_trend"]) == 1
    assert stats["favorite_exercise"] == "Squats"

    csv_res = client.get("/api/sessions/export")
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert "Exercise,Reps,Hold Seconds" in csv_res.text
    assert "Squats,12,0,45,88" in csv_res.text

    deleted = client.delete(f"/api/sessions/{session['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    missing = client.delete(f"/api/sessions/{session['id']}")
    assert missing.status_code == 404


def test_auth_otp_login_and_logout(client, capsys):
    import re

    # Unauthenticated /api/auth/me should be rejected
    assert client.get("/api/auth/me").status_code == 401

    req = client.post(
        "/api/auth/request-otp",
        json={"name": "Smily Saini", "email": "smily@example.com"},
    )
    assert req.status_code == 200
    assert req.json()["email"] == "smily@example.com"

    captured = capsys.readouterr().out
    match = re.search(r"OTP:\s*(\d{6})", captured)
    assert match is not None
    otp_code = match.group(1)

    # Wrong OTP fails
    bad = client.post(
        "/api/auth/verify-otp",
        json={"email": "smily@example.com", "otp": "000000"},
    )
    assert bad.status_code == 401

    # Correct OTP succeeds and issues Bearer token
    verified = client.post(
        "/api/auth/verify-otp",
        json={"email": "smily@example.com", "otp": otp_code},
    )
    assert verified.status_code == 200
    auth_data = verified.json()
    token = auth_data["access_token"]
    assert auth_data["user"]["name"] == "Smily Saini"

    headers = {"Authorization": f"Bearer {token}"}
    me = client.get("/api/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["email"] == "smily@example.com"

    # Reusing OTP fails
    reused = client.post(
        "/api/auth/verify-otp",
        json={"email": "smily@example.com", "otp": otp_code},
    )
    assert reused.status_code == 401

    # Session created with Bearer token is scoped to that user
    created = client.post(
        "/api/sessions",
        headers=headers,
        json={
            "category": "Fitness",
            "exercise_name": "Push-ups",
            "reps": 10,
            "hold_seconds": 0,
            "avg_form_score": 92,
            "duration_seconds": 30,
        },
    )
    assert created.status_code == 201
    assert len(client.get("/api/sessions", headers=headers).json()) == 1

    # Logout invalidates token
    assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert client.get("/api/auth/me", headers=headers).status_code == 401
