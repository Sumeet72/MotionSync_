from typing import List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import Response

from app.ai_engine import EXERCISES_CATALOG, analyze_pose
from app.services.auth_service import (
    AuthResponse,
    OtpRequest,
    OtpRequestResponse,
    OtpVerifyRequest,
    UserProfile,
    get_optional_user,
    logout_token,
    request_otp,
    require_user,
    verify_otp,
)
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


@router.post("/auth/request-otp", response_model=OtpRequestResponse)
def auth_request_otp(payload: OtpRequest):
    return request_otp(payload)


@router.post("/auth/verify-otp", response_model=AuthResponse)
def auth_verify_otp(payload: OtpVerifyRequest):
    return verify_otp(payload)


@router.get("/auth/me", response_model=UserProfile)
def auth_me(user: UserProfile = Depends(require_user)):
    return user


@router.post("/auth/logout")
def auth_logout(authorization: Optional[str] = Header(default=None)):
    logout_token(authorization)
    return {"logged_out": True}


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
def export_sessions(user: Optional[UserProfile] = Depends(get_optional_user)):
    user_email = user.email if user else None
    csv_data = export_sessions_csv(user_email=user_email)
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="motionsync_sessions.csv"'},
    )


@router.get("/sessions", response_model=List[SessionResponse])
def get_sessions(
    limit: int = Query(20, ge=1, le=100),
    user: Optional[UserProfile] = Depends(get_optional_user),
):
    user_email = user.email if user else None
    return list_sessions(limit=limit, user_email=user_email)


@router.post("/sessions", response_model=SessionResponse, status_code=201)
def save_session(
    payload: SessionCreate,
    user: Optional[UserProfile] = Depends(get_optional_user),
):
    user_email = user.email if user else ""
    return create_session(payload, user_email=user_email)


@router.delete("/sessions/{session_id}")
def remove_session(
    session_id: int,
    user: Optional[UserProfile] = Depends(get_optional_user),
):
    user_email = user.email if user else None
    deleted = delete_session(session_id, user_email=user_email)
    if not deleted:
        raise HTTPException(status_code=404, detail="Workout session not found")
    return {"deleted": True, "id": session_id}


@router.get("/stats", response_model=StatsResponse)
def workout_stats(user: Optional[UserProfile] = Depends(get_optional_user)):
    user_email = user.email if user else None
    return get_stats(user_email=user_email)
