import hashlib
import json
import re

import nh3
from fastapi import HTTPException, status
from markdown_it import MarkdownIt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..constants import VERSION_ARCHIVED, VERSION_DRAFT, VERSION_PUBLISHED
from ..models import InstructionVersion, MapGroupVersion, MediaAsset
from ..timeutil import isoformat_utc, utcnow
from .comprehension import (
    ComprehensionValidationError,
    validate_comprehension_questions,
)

_MARKDOWN = MarkdownIt("commonmark", {"html": False, "linkify": False}).enable("table").enable("strikethrough")
_ASSET_REF = re.compile(r"asset://([0-9a-fA-F-]{36})")
_ALLOWED_TAGS = {
    "p", "br", "strong", "em", "del", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
    "code", "pre", "hr", "table", "thead", "tbody", "tr", "th", "td", "img", "a", "span", "div",
}
_ALLOWED_ATTRIBUTES = {
    "img": {"src", "alt", "title", "width", "height"},
    "a": {"href", "title"},
    "th": {"align"},
    "td": {"align"},
}


def instruction_name(map_group_prefix: str, role: int) -> str:
    if role not in (1, 2):
        raise ValueError("role 必须是 1 或 2")
    return f"{map_group_prefix}-{'A' if role == 1 else 'B'}"


def validate_instruction(
    markdown: str,
    role: int,
    min_reading_seconds: int,
    comprehension_questions: list[dict] | None = None,
) -> None:
    if role not in (1, 2):
        raise ValueError("role 必须是 1 或 2")
    if not markdown.strip():
        raise ValueError("指导语正文不能为空")
    if min_reading_seconds < 0:
        raise ValueError("最短阅读时间不能为负")
    try:
        validate_comprehension_questions(comprehension_questions or [])
    except ComprehensionValidationError as exc:
        raise ValueError(str(exc)) from exc


async def validate_instruction_assets(
    db: AsyncSession, markdown: str, comprehension_questions: list[dict] | None = None
) -> None:
    asset_ids = set(_ASSET_REF.findall(markdown))
    for question in comprehension_questions or []:
        if question.get("imageAssetId"):
            asset_ids.add(question["imageAssetId"])
    if not asset_ids:
        return
    rows = await db.execute(select(MediaAsset).where(MediaAsset.id.in_(asset_ids)))
    found = {asset.id: asset for asset in rows.scalars().all()}
    missing = asset_ids - set(found)
    if missing:
        raise ValueError("指导语引用了不存在的图片资产: " + ", ".join(sorted(missing)))
    for asset in found.values():
        if not asset.content_type.startswith("image/"):
            raise ValueError("指导语只能引用图片资产")


def render_markdown(markdown: str) -> str:
    html = _MARKDOWN.render(markdown)
    html = _ASSET_REF.sub(lambda match: f"/media/{match.group(1)}", html)
    cleaned = nh3.clean(
        html,
        tags=_ALLOWED_TAGS,
        attributes=_ALLOWED_ATTRIBUTES,
        link_rel="noopener noreferrer",
        url_schemes={"http", "https", "mailto"},
    )
    return cleaned


def markdown_image_sources(markdown: str) -> list[str]:
    sources: list[str] = []
    for token in _MARKDOWN.parse(markdown):
        if token.type != "inline":
            continue
        for child in token.children or []:
            if child.type != "image":
                continue
            src = child.attrGet("src")
            if not src:
                continue
            url = _ASSET_REF.sub(lambda match: f"/media/{match.group(1)}", src)
            if url not in sources:
                sources.append(url)
    return sources


def instruction_content_hash(payload: dict) -> str:
    canonical = {
        "name": payload["name"],
        "mapGroupPrefix": payload["map_group_prefix"],
        "role": payload["role"],
        "markdown": payload["markdown"],
        "minReadingSeconds": payload["min_reading_seconds"],
        "comprehensionQuestions": payload.get("comprehension_questions") or [],
    }
    encoded = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


def serialize_instruction(instruction: InstructionVersion, include_html: bool = True) -> dict:
    data = {
        "versionId": instruction.id,
        "id": instruction.id,
        "name": instruction.name,
        "mapGroupPrefix": instruction.map_group_prefix,
        "version": instruction.version,
        "role": instruction.role,
        "minReadingSeconds": instruction.min_reading_seconds,
        "comprehensionQuestions": instruction.comprehension_questions_json or [],
        "contentMarkdown": instruction.markdown,
        "contentHash": instruction.content_hash,
        "status": instruction.status,
        "publishedAt": isoformat_utc(instruction.published_at),
        "createdAt": isoformat_utc(instruction.created_at),
    }
    if include_html:
        data["contentHtml"] = render_markdown(instruction.markdown)
    return data


async def next_instruction_version(db: AsyncSession, name: str) -> int:
    rows = await db.execute(select(InstructionVersion.version).where(InstructionVersion.name == name))
    versions = rows.scalars().all()
    return max(versions) + 1 if versions else 1


async def _map_group_for_instruction(db: AsyncSession, map_group_version_id: str) -> MapGroupVersion:
    map_group = await db.get(MapGroupVersion, map_group_version_id)
    if map_group is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "地图组版本不存在")
    if map_group.status != VERSION_PUBLISHED:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "地图组版本尚未发布")
    return map_group


async def create_instruction(db: AsyncSession, data: dict) -> InstructionVersion:
    role = data["role"]
    markdown = data["markdown"]
    min_reading_seconds = data["min_reading_seconds"]
    comprehension_questions = data.get("comprehension_questions") or []
    validate_instruction(markdown, role, min_reading_seconds, comprehension_questions)
    await validate_instruction_assets(db, markdown, comprehension_questions)
    map_group = await _map_group_for_instruction(db, data["map_group_version_id"])
    name = instruction_name(map_group.name, role)
    payload = {
        "name": name,
        "map_group_prefix": map_group.name,
        "role": role,
        "markdown": markdown,
        "min_reading_seconds": min_reading_seconds,
        "comprehension_questions": comprehension_questions,
    }
    instruction = InstructionVersion(
        name=name,
        map_group_prefix=map_group.name,
        version=await next_instruction_version(db, name),
        role=role,
        markdown=markdown,
        min_reading_seconds=min_reading_seconds,
        comprehension_questions_json=comprehension_questions,
        status=VERSION_DRAFT,
        content_hash=instruction_content_hash(payload),
    )
    db.add(instruction)
    await db.flush()
    return instruction


async def update_instruction(db: AsyncSession, instruction: InstructionVersion, patch: dict) -> InstructionVersion:
    if instruction.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "已发布的指导语版本不可修改，请创建新版本")
    markdown = patch.get("markdown", instruction.markdown)
    min_reading_seconds = patch.get("min_reading_seconds", instruction.min_reading_seconds)
    comprehension_questions = patch.get(
        "comprehension_questions", instruction.comprehension_questions_json or []
    )
    validate_instruction(markdown, instruction.role, min_reading_seconds, comprehension_questions)
    await validate_instruction_assets(db, markdown, comprehension_questions)
    instruction.markdown = markdown
    instruction.min_reading_seconds = min_reading_seconds
    instruction.comprehension_questions_json = comprehension_questions
    instruction.content_hash = instruction_content_hash(
        {
            "name": instruction.name,
            "map_group_prefix": instruction.map_group_prefix,
            "role": instruction.role,
            "markdown": markdown,
            "min_reading_seconds": min_reading_seconds,
            "comprehension_questions": comprehension_questions,
        }
    )
    await db.flush()
    return instruction


async def publish_instruction(db: AsyncSession, instruction: InstructionVersion) -> InstructionVersion:
    validate_instruction(
        instruction.markdown,
        instruction.role,
        instruction.min_reading_seconds,
        instruction.comprehension_questions_json or [],
    )
    await validate_instruction_assets(
        db, instruction.markdown, instruction.comprehension_questions_json or []
    )
    rows = await db.execute(
        select(InstructionVersion).where(
            InstructionVersion.name == instruction.name,
            InstructionVersion.status == VERSION_PUBLISHED,
            InstructionVersion.id != instruction.id,
        )
    )
    for previous in rows.scalars().all():
        previous.status = VERSION_ARCHIVED
    instruction.status = VERSION_PUBLISHED
    instruction.published_at = utcnow()
    instruction.content_hash = instruction_content_hash(
        {
            "name": instruction.name,
            "map_group_prefix": instruction.map_group_prefix,
            "role": instruction.role,
            "markdown": instruction.markdown,
            "min_reading_seconds": instruction.min_reading_seconds,
            "comprehension_questions": instruction.comprehension_questions_json or [],
        }
    )
    await db.flush()
    return instruction


async def delete_instruction(db: AsyncSession, instruction: InstructionVersion) -> None:
    if instruction.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "只有草稿版本可以删除")
    await db.delete(instruction)
    await db.flush()


async def copy_instruction(
    db: AsyncSession, source: InstructionVersion, data: dict
) -> InstructionVersion:
    map_group = await _map_group_for_instruction(db, data["map_group_version_id"])
    target_role = data["role"]
    target_name = instruction_name(map_group.name, target_role)
    comprehension_questions = [
        dict(question) for question in (source.comprehension_questions_json or [])
    ]
    validate_instruction(
        source.markdown,
        target_role,
        source.min_reading_seconds,
        comprehension_questions,
    )
    await validate_instruction_assets(db, source.markdown, comprehension_questions)
    payload = {
        "name": target_name,
        "map_group_prefix": map_group.name,
        "role": target_role,
        "markdown": source.markdown,
        "min_reading_seconds": source.min_reading_seconds,
        "comprehension_questions": comprehension_questions,
    }
    instruction = InstructionVersion(
        name=target_name,
        map_group_prefix=map_group.name,
        version=await next_instruction_version(db, target_name),
        role=target_role,
        markdown=source.markdown,
        min_reading_seconds=source.min_reading_seconds,
        comprehension_questions_json=comprehension_questions,
        status=VERSION_DRAFT,
        content_hash=instruction_content_hash(payload),
    )
    db.add(instruction)
    await db.flush()
    return instruction
