import copy
import json
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .media import save_image

PRESET_DIR = Path(__file__).resolve().parent.parent / "scale_presets"
PRESET_FILES = ("svo_primary.json", "rmet_adult_zh.json")
QUESTIONNAIRE_IMAGE_KIND = "questionnaire-image"


def _load(key: str) -> dict:
    for filename in PRESET_FILES:
        path = PRESET_DIR / filename
        payload = json.loads(path.read_text(encoding="utf-8"))
        if payload.get("key") == key:
            return payload
    raise HTTPException(status.HTTP_404_NOT_FOUND, "量表预设不存在")


def _summary(payload: dict) -> dict:
    pages = payload.get("pages", [])
    questions = [question for page in pages for question in page.get("questions", [])]
    image_count = sum(1 for question in questions if question.get("imageFile"))
    return {
        "key": payload["key"],
        "label": payload["label"],
        "pageCount": len(pages),
        "questionCount": len(questions),
        "imageCount": image_count,
        "hasGlossary": bool(payload.get("glossary")),
    }


def list_presets() -> list[dict]:
    return [_summary(_load(payload_key)) for payload_key in ("svo_primary", "rmet_adult_zh")]


async def materialize_preset(db: AsyncSession, key: str) -> dict:
    payload = _load(key)
    pages = copy.deepcopy(payload.get("pages", []))
    for page in pages:
        for question in page.get("questions", []):
            image_file = question.pop("imageFile", None)
            if image_file is None:
                continue
            image_path = PRESET_DIR / "rmet_images" / image_file
            if not image_path.exists():
                raise HTTPException(
                    status.HTTP_500_INTERNAL_SERVER_ERROR,
                    f"量表预设缺少图片: {image_file}",
                )
            asset = await save_image(
                db,
                image_path.read_bytes(),
                f"rmet-{image_path.stem}.jpg",
                QUESTIONNAIRE_IMAGE_KIND,
            )
            question["imageAssetId"] = asset.id
    await db.flush()
    return {
        "preset": _summary(payload),
        "pages": pages,
        "glossary": copy.deepcopy(payload.get("glossary") or []),
    }
