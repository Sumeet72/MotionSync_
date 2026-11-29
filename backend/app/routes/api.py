from typing import List

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from app.ai_engine import EXERCISES_CATALOG, analyze_pose
from app.services.session_service import (
    ExerciseInfo,
    PoseAnalyzeRequest,
    PoseAnalyzeResponse,
    RoutineInfo,
    SessionCreate,
    SessionResponse,
    StatsResponse,
    create_session,
    delete_session,
    export_sessions_csv,
    get_routines,
    get_stats,
    list_sessions,
)

router = APIRouter(prefix="/api", tags=["MotionSync"])


@router.get("/health")
def health():
    return {"status": "ok", "service": "MotionSync"}


@router.get("/exercises", response_model=List[ExerciseInfo])
def get_exercises():
    return EXERCISES_CATALOG


@router.get("/routines", response_model=List[RoutineInfo])
def list_routines():
    return get_routines()


@router.post("/analyze-pose", response_model=PoseAnalyzeResponse)
def analyze_pose_endpoint(payload: PoseAnalyzeRequest):
    landmarks = [point.model_dump() for point in payload.landmarks]
    result = analyze_pose(
        exercise_name=payload.exercise_name,
        landmarks=landmarks,
        use_3d=payload.use_3d,
    )
    return PoseAnalyzeResponse(**result)


@router.get("/sessions/export")
def export_sessions():
    csv_data = export_sessions_csv()
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="motionsync_sessions.csv"'},
    )


@router.get("/sessions", response_model=List[SessionResponse])
def get_sessions(limit: int = Query(20, ge=1, le=100)):
    return list_sessions(limit=limit)


@router.post("/sessions", response_model=SessionResponse, status_code=201)
def save_session(payload: SessionCreate):
    return create_session(payload)


@router.delete("/sessions/{session_id}")
def remove_session(session_id: int):
    deleted = delete_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Workout session not found")
    return {"deleted": True, "id": session_id}


@router.get("/stats", response_model=StatsResponse)
def workout_stats():
    return get_stats()
