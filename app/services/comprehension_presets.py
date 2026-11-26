import copy
import json
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .comprehension import validate_comprehension_questions
from .media import save_image

PRESET_DIR = Path(__file__).resolve().parent.parent / "comprehension_presets"
PRESET_FILES = ("horizontal_a.json",)
COMPREHENSION_IMAGE_KIND = "comprehension-image"


def _load(key: str) -> dict:
    for filename in PRESET_FILES:
        path = PRESET_DIR / filename
        payload = json.loads(path.read_text(encoding="utf-8"))
        if payload.get("key") == key:
            return payload
    raise HTTPException(status.HTTP_404_NOT_FOUND, "理解测验预设不存在")


def _summary(payload: dict) -> dict:
    questions = payload.get("questions", [])
    return {
        "key": payload["key"],
        "label": payload["label"],
        "questionCount": len(questions),
        "imageCount": sum(1 for question in questions if question.get("imageFile")),
    }


def list_presets() -> list[dict]:
    return [_summary(_load(payload_key)) for payload_key in ("horizontal_a",)]


async def materialize_preset(db: AsyncSession, key: str, role: int) -> dict:
    payload = _load(key)
    questions = copy.deepcopy(payload.get("questions", []))
    for question in questions:
        correct_by_role = question.pop("correctByRole", None)
        if correct_by_role is not None:
            question["correctValue"] = correct_by_role[str(role)]
        image_file = question.pop("imageFile", None)
        if image_file is None:
            continue
        image_path = PRESET_DIR / "images" / key / image_file
        if not image_path.exists():
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                f"理解测验预设缺少图片: {image_file}",
            )
        asset = await save_image(
            db,
            image_path.read_bytes(),
            f"comprehension-{key}-{image_path.stem}.png",
            COMPREHENSION_IMAGE_KIND,
        )
        question["imageAssetId"] = asset.id
    try:
        validated = validate_comprehension_questions(questions)
    except ValueError as exc:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, str(exc)) from exc
    await db.flush()
    return {"preset": _summary(payload), "questions": validated}
