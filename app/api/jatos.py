from fastapi import APIRouter, Body, HTTPException, Request, status
from fastapi.responses import FileResponse

from ..config import get_settings
from ..models import MediaAsset, QuestionnaireVersion
from ..schemas import QuestionnaireCompleteRequest, QuestionnaireDraftRequest
from ..security import client_ip, rate_limiter
from ..services.jatos import read_questionnaire_token
from ..services.media import media_absolute_path
from ..services.questionnaire_flow import complete_with_token, load_context, questionnaire_context, save_draft
from ..services.questionnaires import questionnaire_media_ids
from ..services.runtime import runtime_manager
from .deps import DbSession

router = APIRouter(prefix="/api/jatos")


def _limit(request: Request) -> None:
    settings = get_settings()
    rate_limiter.check(
        f"questionnaire:{client_ip(request, settings)}",
        settings.questionnaire_rate_limit_attempts,
        settings.questionnaire_rate_limit_seconds,
    )


@router.get("/questionnaire")
async def get_questionnaire(token: str, request: Request, db: DbSession):
    _limit(request)
    context = await questionnaire_context(db, token)
    context["platformBaseUrl"] = get_settings().public_base_url.rstrip("/")
    return context


@router.post("/questionnaire/heartbeat", include_in_schema=False)
async def questionnaire_heartbeat(request: Request, db: DbSession, token: str = Body(embed=True)):
    settings = get_settings()
    rate_limiter.check(
        f"questionnaire-heartbeat:{client_ip(request, settings)}",
        settings.questionnaire_rate_limit_attempts,
        settings.questionnaire_rate_limit_seconds,
    )
    room, participant, _ = await load_context(db, token)
    runtime_manager.questionnaire_heartbeat(room.id, participant.participant_id)
    return {"ok": True}


@router.post("/questionnaire/draft")
async def post_draft(payload: QuestionnaireDraftRequest, request: Request, db: DbSession):
    _limit(request)
    return await save_draft(db, payload.token, payload.answers)


@router.get("/questionnaire/media/{asset_id}")
async def get_questionnaire_media(asset_id: str, token: str, db: DbSession):
    payload = read_questionnaire_token(token)
    questionnaire = await db.get(QuestionnaireVersion, payload["questionnaireVersionId"])
    if questionnaire is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "问卷版本不存在")
    if asset_id not in questionnaire_media_ids(questionnaire.schema_json):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "问卷未引用该图片")
    asset = await db.get(MediaAsset, asset_id)
    if asset is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "媒体文件不存在")
    path = media_absolute_path(asset)
    if not path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "媒体文件不存在")
    return FileResponse(
        path,
        media_type=asset.content_type,
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.post("/questionnaire/complete")
async def post_complete(payload: QuestionnaireCompleteRequest, request: Request, db: DbSession):
    _limit(request)
    result = await complete_with_token(
        db,
        payload.token,
        {
            "answers": payload.answers,
            "jatos_worker_id": payload.jatos_worker_id,
            "jatos_study_result_id": payload.jatos_study_result_id,
            "jatos_component_result_id": payload.jatos_component_result_id,
        },
    )
    room, _room_participant, _questionnaire = await load_context(db, payload.token)
    await runtime_manager.notify_room(room.id)
    return result
