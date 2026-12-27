import hashlib
import json
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..constants import VERSION_ARCHIVED, VERSION_DRAFT, VERSION_PUBLISHED
from ..game.presentation import (
    LOGISTICS_MODES,
    SELECTION_MODE_CONTINUOUS,
    SELECTION_MODES,
    WEIGHT_MODES,
)
from ..models import GameRuleProfile, GameRuleProfileVersion, MapGroupVersion
from ..timeutil import isoformat_utc, utcnow

DEFAULT_CONTINUOUS_SELECTION_LIMIT = 3


class GameRuleValidationError(ValueError):
    pass


def normalize_rule_profile_name(name: Any) -> str:
    if not isinstance(name, str) or not name.strip():
        raise GameRuleValidationError("方案名称不能为空")
    normalized = name.strip()
    if len(normalized) > 200:
        raise GameRuleValidationError("方案名称不能超过 200 个字符")
    return normalized


def validate_selection_limit(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise GameRuleValidationError("每回合选择上限必须是正整数，留空表示不限")
    if value < 1:
        raise GameRuleValidationError("每回合选择上限必须是正整数，留空表示不限")
    return value


def validate_game_rule_values(
    selection_mode: Any,
    selection_limit: Any,
    weight_mode: Any,
    logistics_mode: Any,
    logistics_constant: Any = 6,
) -> dict:
    if type(logistics_constant) is not int or not 2 <= logistics_constant <= 2147483647:
        raise GameRuleValidationError("后勤耗损常数必须为 2 至 2147483647 的整数")
    if selection_mode not in SELECTION_MODES:
        raise GameRuleValidationError("选择模式必须为 discrete 或 continuous")
    if logistics_mode not in LOGISTICS_MODES:
        raise GameRuleValidationError("后勤模式必须为 off 或 dynamic6")
    limit = validate_selection_limit(selection_limit)
    if selection_mode == SELECTION_MODE_CONTINUOUS:
        if weight_mode not in WEIGHT_MODES:
            raise GameRuleValidationError("连续模式必须选择权重方式 player 或 equal")
    else:
        if weight_mode is not None:
            raise GameRuleValidationError("离散模式不能设置权重方式")
    return {
        "selection_mode": selection_mode,
        "selection_limit": limit,
        "weight_mode": weight_mode,
        "logistics_mode": logistics_mode,
        "logistics_constant": logistics_constant,
    }


def game_rule_content_hash(
    name: str,
    selection_mode: str,
    selection_limit: int | None,
    weight_mode: str | None,
    logistics_mode: str,
    logistics_constant: int = 6,
) -> str:
    canonical = {
        "name": name,
        "selectionMode": selection_mode,
        "selectionLimit": selection_limit,
        "weightMode": weight_mode,
        "logisticsMode": logistics_mode,
    }
    if logistics_constant != 6:
        canonical["logisticsConstant"] = logistics_constant
    encoded = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


def rule_values_payload(version: GameRuleProfileVersion) -> dict:
    return {
        "selection_mode": version.selection_mode,
        "selection_limit": version.selection_limit,
        "weight_mode": version.weight_mode,
        "logistics_mode": version.logistics_mode,
        "logistics_constant": version.logistics_constant,
    }


def serialize_game_rule_profile_version(
    version: GameRuleProfileVersion,
    referenced_map_groups: list[dict] | None = None,
) -> dict:
    profile = version.game_rule_profile
    return {
        "id": version.id,
        "versionId": version.id,
        "profileId": version.game_rule_profile_id,
        "name": profile.name,
        "version": version.version,
        "selectionMode": version.selection_mode,
        "selectionLimit": version.selection_limit,
        "weightMode": version.weight_mode,
        "logisticsMode": version.logistics_mode,
        "logisticsConstant": version.logistics_constant,
        "status": version.status,
        "contentHash": version.content_hash,
        "publishedAt": isoformat_utc(version.published_at),
        "createdAt": isoformat_utc(version.created_at),
        "referencedMapGroups": referenced_map_groups or [],
    }


def serialize_game_rule_profile(
    profile: GameRuleProfile,
    versions: list[GameRuleProfileVersion],
    references: dict[str, list[dict]] | None = None,
) -> dict:
    reference_map = references or {}
    return {
        "id": profile.id,
        "name": profile.name,
        "createdAt": isoformat_utc(profile.created_at),
        "versions": [
            serialize_game_rule_profile_version(version, reference_map.get(version.id, []))
            for version in versions
        ],
    }


async def _next_version_number(db: AsyncSession, rule_profile_id: str) -> int:
    current = (
        await db.execute(
            select(func.max(GameRuleProfileVersion.version)).where(
                GameRuleProfileVersion.game_rule_profile_id == rule_profile_id
            )
        )
    ).scalar_one_or_none()
    return (current or 0) + 1


async def _find_profile(db: AsyncSession, name: str) -> GameRuleProfile | None:
    rows = await db.execute(select(GameRuleProfile).where(GameRuleProfile.name == name))
    return rows.scalars().first()


async def _map_group_references(
    db: AsyncSession, version_ids: list[str]
) -> dict[str, list[dict]]:
    if not version_ids:
        return {}
    rows = await db.execute(
        select(MapGroupVersion)
        .where(MapGroupVersion.game_rule_profile_version_id.in_(version_ids))
        .order_by(MapGroupVersion.name, MapGroupVersion.version.desc())
    )
    grouped: dict[str, list[dict]] = {}
    for row in rows.scalars().all():
        grouped.setdefault(row.game_rule_profile_version_id, []).append(
            {
                "id": row.id,
                "versionId": row.id,
                "name": row.name,
                "version": row.version,
                "status": row.status,
            }
        )
    return grouped


async def get_game_rule_profile_version(
    db: AsyncSession, version_id: str
) -> GameRuleProfileVersion:
    version = await db.get(GameRuleProfileVersion, version_id)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "游戏规则方案版本不存在")
    return version


async def list_game_rule_profiles(db: AsyncSession) -> list[dict]:
    profiles = list(
        (await db.execute(select(GameRuleProfile).order_by(GameRuleProfile.name)))
        .scalars()
        .all()
    )
    versions = list(
        (
            await db.execute(
                select(GameRuleProfileVersion).order_by(
                    GameRuleProfileVersion.game_rule_profile_id,
                    GameRuleProfileVersion.version.desc(),
                )
            )
        )
        .scalars()
        .all()
    )
    grouped: dict[str, list[GameRuleProfileVersion]] = {}
    for version in versions:
        grouped.setdefault(version.game_rule_profile_id, []).append(version)
    references = await _map_group_references(db, [version.id for version in versions])
    return [
        serialize_game_rule_profile(profile, grouped.get(profile.id, []), references)
        for profile in profiles
    ]


async def get_game_rule_profile_detail(
    db: AsyncSession, version: GameRuleProfileVersion
) -> dict:
    references = await _map_group_references(db, [version.id])
    return serialize_game_rule_profile_version(version, references.get(version.id, []))


async def create_game_rule_profile(
    db: AsyncSession, payload: dict
) -> GameRuleProfileVersion:
    normalized_name = normalize_rule_profile_name(payload.get("name"))
    selection_limit_provided = "selection_limit" in payload
    selection_mode = payload.get("selection_mode")
    selection_limit = payload.get("selection_limit")
    if (
        not selection_limit_provided
        and selection_mode == SELECTION_MODE_CONTINUOUS
    ):
        selection_limit = DEFAULT_CONTINUOUS_SELECTION_LIMIT
    weight_mode = payload.get("weight_mode")
    logistics_mode = payload.get("logistics_mode")
    values = validate_game_rule_values(
        selection_mode, selection_limit, weight_mode, logistics_mode,
        payload.get("logistics_constant", 6),
    )
    profile = await _find_profile(db, normalized_name)
    if profile is None:
        profile = GameRuleProfile(name=normalized_name)
        db.add(profile)
        await db.flush()
    version = GameRuleProfileVersion(
        game_rule_profile=profile,
        version=await _next_version_number(db, profile.id),
        selection_mode=values["selection_mode"],
        selection_limit=values["selection_limit"],
        weight_mode=values["weight_mode"],
        logistics_mode=values["logistics_mode"],
        logistics_constant=values["logistics_constant"],
        status=VERSION_DRAFT,
        content_hash=game_rule_content_hash(
            normalized_name,
            values["selection_mode"],
            values["selection_limit"],
            values["weight_mode"],
            values["logistics_mode"],
            values["logistics_constant"],
        ),
    )
    db.add(version)
    await db.flush()
    return version


async def update_game_rule_profile(
    db: AsyncSession, version: GameRuleProfileVersion, patch: dict
) -> GameRuleProfileVersion:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "已发布的版本不可修改，请创建新版本")
    profile = version.game_rule_profile
    new_name = profile.name
    if "name" in patch:
        normalized_name = normalize_rule_profile_name(patch.get("name"))
        if normalized_name != profile.name:
            existing = await _find_profile(db, normalized_name)
            if existing is not None and existing.id != profile.id:
                raise GameRuleValidationError("方案名称已存在")
            profile.name = normalized_name
            new_name = normalized_name
    selection_mode = (
        patch["selection_mode"] if "selection_mode" in patch else version.selection_mode
    )
    selection_limit = (
        patch["selection_limit"] if "selection_limit" in patch else version.selection_limit
    )
    weight_mode = patch["weight_mode"] if "weight_mode" in patch else version.weight_mode
    logistics_mode = (
        patch["logistics_mode"] if "logistics_mode" in patch else version.logistics_mode
    )
    values = validate_game_rule_values(
        selection_mode, selection_limit, weight_mode, logistics_mode,
        patch.get("logistics_constant", version.logistics_constant),
    )
    version.selection_mode = values["selection_mode"]
    version.selection_limit = values["selection_limit"]
    version.weight_mode = values["weight_mode"]
    version.logistics_mode = values["logistics_mode"]
    version.logistics_constant = values["logistics_constant"]
    version.content_hash = game_rule_content_hash(
        new_name,
        values["selection_mode"],
        values["selection_limit"],
        values["weight_mode"],
        values["logistics_mode"],
        values["logistics_constant"],
    )
    await db.flush()
    return version


async def publish_game_rule_profile(
    db: AsyncSession, version: GameRuleProfileVersion
) -> GameRuleProfileVersion:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "只有草稿版本可以发布")
    values = validate_game_rule_values(
        version.selection_mode,
        version.selection_limit,
        version.weight_mode,
        version.logistics_mode,
        version.logistics_constant,
    )
    previous = await db.execute(
        select(GameRuleProfileVersion).where(
            GameRuleProfileVersion.game_rule_profile_id == version.game_rule_profile_id,
            GameRuleProfileVersion.status == VERSION_PUBLISHED,
            GameRuleProfileVersion.id != version.id,
        )
    )
    for row in previous.scalars().all():
        row.status = VERSION_ARCHIVED
    version.selection_mode = values["selection_mode"]
    version.selection_limit = values["selection_limit"]
    version.weight_mode = values["weight_mode"]
    version.logistics_mode = values["logistics_mode"]
    version.status = VERSION_PUBLISHED
    version.published_at = utcnow()
    version.content_hash = game_rule_content_hash(
        version.game_rule_profile.name,
        values["selection_mode"],
        values["selection_limit"],
        values["weight_mode"],
        values["logistics_mode"],
        values["logistics_constant"],
    )
    await db.flush()
    return version


async def copy_game_rule_profile(
    db: AsyncSession, version: GameRuleProfileVersion, name: Any
) -> GameRuleProfileVersion:
    normalized_name = normalize_rule_profile_name(name)
    existing = await _find_profile(db, normalized_name)
    if existing is not None:
        raise GameRuleValidationError("方案名称已存在")
    profile = GameRuleProfile(name=normalized_name)
    db.add(profile)
    await db.flush()
    copied = GameRuleProfileVersion(
        game_rule_profile=profile,
        version=1,
        selection_mode=version.selection_mode,
        selection_limit=version.selection_limit,
        weight_mode=version.weight_mode,
        logistics_mode=version.logistics_mode,
        logistics_constant=version.logistics_constant,
        status=VERSION_DRAFT,
        content_hash=game_rule_content_hash(
            normalized_name,
            version.selection_mode,
            version.selection_limit,
            version.weight_mode,
            version.logistics_mode,
            version.logistics_constant,
        ),
    )
    db.add(copied)
    await db.flush()
    return copied


async def delete_game_rule_profile(
    db: AsyncSession, version: GameRuleProfileVersion
) -> None:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "只有草稿版本可以删除")
    referenced = await db.execute(
        select(MapGroupVersion.id)
        .where(MapGroupVersion.game_rule_profile_version_id == version.id)
        .limit(1)
    )
    if referenced.scalars().first() is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "该游戏规则版本已被地图组引用，不能删除")
    profile = version.game_rule_profile
    await db.delete(version)
    await db.flush()
    remaining = (
        await db.execute(
            select(GameRuleProfileVersion.id).where(
                GameRuleProfileVersion.game_rule_profile_id == profile.id
            )
        )
    ).scalars().first()
    if remaining is None:
        await db.delete(profile)
        await db.flush()
