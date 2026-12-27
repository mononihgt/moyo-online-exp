import hashlib
import json
import re
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from ..constants import (
    DEFAULT_PIECE_INK,
    MAP_MODE_AB,
    MAP_MODE_BOTH,
    MAP_MODES,
    MAP_SLOT_A,
    MAP_SLOT_B,
    MAP_SLOT_BOTH,
    MAP_SLOT_BY_ROLE,
    MAP_SLOTS,
    PIECE_INK_MODES,
    VERSION_ARCHIVED,
    VERSION_DRAFT,
    VERSION_PUBLISHED,
)
from ..game.presentation import normalize_presentation
from ..models import (
    GameRuleProfileVersion,
    Map,
    MapGroupVersion,
    MediaAsset,
    TroopProfileVersion,
)
from ..timeutil import isoformat_utc, utcnow
from .game_rules import GameRuleValidationError, validate_game_rule_values
from .media import inspect_media_asset

ALLOWED_MAP_CONTENT_TYPES = ("image/png", "image/jpeg")
NAME_PARTS_ERROR = "地图名称必须是四段：内容描述-尺寸-因素水平-玩家后缀"
COLOR_PATTERN = re.compile(r"^#[0-9a-fA-F]{6}$")
PAYMENT_FIELDS = (
    ("base_pay_cents", "basePayCents"),
    ("performance_rate_cents", "performanceRateCents"),
    ("performance_floor_cents", "performanceFloorCents"),
    ("performance_cap_cents", "performanceCapCents"),
    ("showup_pay_cents", "showupPayCents"),
    ("scale_pay_cents", "scalePayCents"),
)
SURFACE_CELLS = "cells"
SURFACE_GRASS = "grass"
SURFACE_TYPES = (SURFACE_CELLS, SURFACE_GRASS)
GRASS_RENDER_VERSION = 1
MAX_GRASS_SEED = 2147483647
DIVIDER_NONE = "none"
DIVIDER_RIVER = "river"
DIVIDER_IMAGE = "image"
DIVIDER_TYPES = (DIVIDER_NONE, DIVIDER_RIVER, DIVIDER_IMAGE)
RIVER_ORIENTATIONS = ("horizontal", "vertical")


class MapGroupValidationError(ValueError):
    pass


def _require_int(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise MapGroupValidationError(f"{label} 必须是整数")
    return value


def normalize_name_segment(value: Any) -> str:
    if not isinstance(value, str):
        raise MapGroupValidationError(NAME_PARTS_ERROR)
    normalized = value.strip()
    if not normalized or "-" in normalized:
        raise MapGroupValidationError(NAME_PARTS_ERROR)
    if len(normalized) > 200:
        raise MapGroupValidationError("地图名称每段不能超过 200 个字符")
    return normalized


def map_size_token(rows: int, cols: int) -> str:
    return f"{rows}*{cols}"


def validate_size_token(size_token: str, rows: int, cols: int) -> str:
    expected = map_size_token(rows, cols)
    if size_token != expected:
        raise MapGroupValidationError(f"地图尺寸标识必须为 {expected}")
    return expected


def build_map_name(
    description: str, rows: int, cols: int, factor_level: str, player_suffix: str
) -> dict:
    if player_suffix not in MAP_SLOTS:
        raise MapGroupValidationError("地图玩家后缀必须为 A、B 或 Both")
    description_value = normalize_name_segment(description)
    factor_value = normalize_name_segment(factor_level)
    size_value = validate_size_token(map_size_token(rows, cols), rows, cols)
    name = "-".join((description_value, size_value, factor_value, player_suffix))
    prefix = "-".join((description_value, size_value, factor_value))
    if len(name) > 300:
        raise MapGroupValidationError("地图完整名称不能超过 300 个字符")
    if len(prefix) > 200:
        raise MapGroupValidationError("地图组名称不能超过 200 个字符")
    return {
        "name": name,
        "prefix": prefix,
        "description": description_value,
        "sizeToken": size_value,
        "factorLevel": factor_value,
        "playerSuffix": player_suffix,
    }


def parse_map_name(name: Any, rows: int, cols: int) -> dict:
    if not isinstance(name, str):
        raise MapGroupValidationError(NAME_PARTS_ERROR)
    parts = name.split("-")
    if len(parts) != 4 or any(not part or part != part.strip() for part in parts):
        raise MapGroupValidationError(NAME_PARTS_ERROR)
    description, size_token, factor_level, player_suffix = parts
    validate_size_token(size_token, rows, cols)
    return build_map_name(description, rows, cols, factor_level, player_suffix)


def _map_slot_error(mode: str) -> str:
    if mode == MAP_MODE_BOTH:
        return "both 模式必须恰好包含一张 Both 地图"
    return "ab 模式必须恰好包含 A、B 各一张地图"


def _validate_dimensions(rows: Any, cols: Any) -> tuple[int, int]:
    row_count = _require_int(rows, "rows")
    col_count = _require_int(cols, "cols")
    if row_count < 2 or col_count < 2:
        raise MapGroupValidationError("地图行数和列数必须至少为 2")
    if row_count * col_count > 100:
        raise MapGroupValidationError("地图总格数不能超过 100")
    return row_count, col_count


def _validate_map_cells(cells: Any, total: int, asset_types: dict[str, str]) -> list:
    if not isinstance(cells, list) or len(cells) != total:
        raise MapGroupValidationError(f"地图单元格数量必须为 {total}")
    normalized = []
    for cell in cells:
        if cell is None:
            normalized.append(None)
            continue
        if not isinstance(cell, str) or not cell:
            raise MapGroupValidationError(f"地图单元格数量必须为 {total}")
        content_type = asset_types.get(cell)
        if content_type is None:
            raise MapGroupValidationError("地图单元格引用的图片资源不存在")
        if content_type not in ALLOWED_MAP_CONTENT_TYPES:
            raise MapGroupValidationError("地图单元格仅支持 PNG/JPG 图片")
        normalized.append(cell)
    return normalized


def _validate_map_colors(colors: Any, total: int) -> list:
    if colors is None:
        return [None] * total
    if not isinstance(colors, list) or len(colors) != total:
        raise MapGroupValidationError(f"地图单元格颜色数量必须为 {total}")
    normalized = []
    for color in colors:
        if color is None:
            normalized.append(None)
            continue
        if not isinstance(color, str) or COLOR_PATTERN.fullmatch(color) is None:
            raise MapGroupValidationError("地图单元格背景颜色必须为 #RRGGBB")
        normalized.append(color.upper())
    return normalized


def _validate_factors(value: Any) -> dict[str, str]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise MapGroupValidationError("分析因素必须是键值对象")
    if len(value) > 50:
        raise MapGroupValidationError("分析因素不能超过 50 项")
    normalized: dict[str, str] = {}
    for key, item in value.items():
        if not isinstance(key, str):
            raise MapGroupValidationError("分析因素的名称必须是字符串")
        name = key.strip()
        if not name or name != key:
            raise MapGroupValidationError("分析因素的名称不能为空或包含首尾空白")
        if len(name) > 100:
            raise MapGroupValidationError("分析因素名称不能超过 100 个字符")
        if not isinstance(item, str):
            raise MapGroupValidationError("分析因素的取值必须是字符串")
        level = item.strip()
        if not level or level != item:
            raise MapGroupValidationError("分析因素的取值不能为空或包含首尾空白")
        if len(level) > 200:
            raise MapGroupValidationError("分析因素取值不能超过 200 个字符")
        normalized[name] = level
    return normalized


def _validate_piece_ink(value: Any) -> str:
    if value is None:
        return DEFAULT_PIECE_INK
    if value not in PIECE_INK_MODES:
        raise MapGroupValidationError("棋子颜色必须为 white、dark 或 auto")
    return value


def _validate_max_selection_cells(value: Any, total: int) -> int | None:
    if value is None:
        return None
    limit = _require_int(value, "每回合可选集合区上限")
    if limit < 1 or limit > total:
        raise MapGroupValidationError(
            f"每回合可选集合区上限必须是 1 到 {total} 之间的整数，留空表示不限"
        )
    return limit


def _validate_landmark_cells(value: Any, total: int) -> list[int]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise MapGroupValidationError("地标格必须是索引列表")
    result: list[int] = []
    seen: set[int] = set()
    for item in value:
        index = _require_int(item, "地标格")
        if not 0 <= index < total:
            raise MapGroupValidationError("地标格索引越界")
        if index in seen:
            raise MapGroupValidationError("地标格不能重复")
        seen.add(index)
        result.append(index)
    return sorted(result)


def _asset_content_type(value: Any) -> str | None:
    if isinstance(value, dict):
        content_type = value.get("contentType")
        return content_type if isinstance(content_type, str) else None
    return value if isinstance(value, str) else None


def _validate_surface(value: Any) -> dict:
    if value is None:
        return {"type": SURFACE_CELLS}
    if not isinstance(value, dict):
        raise MapGroupValidationError("地表配置必须是对象")
    surface_type = value.get("type")
    if surface_type == SURFACE_CELLS:
        if set(value) - {"type", "seed", "version"}:
            raise MapGroupValidationError("逐格地表配置只能包含 type")
        if value.get("seed") is not None or value.get("version") is not None:
            raise MapGroupValidationError("逐格地表配置只能包含 type")
        return {"type": SURFACE_CELLS}
    if surface_type == SURFACE_GRASS:
        allowed = {"type", "seed", "version", "renderVersion"}
        if set(value) - allowed:
            raise MapGroupValidationError("草地地表配置包含无效字段")
        seed = value.get("seed")
        if (
            isinstance(seed, bool)
            or not isinstance(seed, int)
            or seed < 0
            or seed > MAX_GRASS_SEED
        ):
            raise MapGroupValidationError("草地种子必须是有效的非负整数")
        if "version" in value and "renderVersion" in value:
            raise MapGroupValidationError("草地绘制版本只能提供一次")
        version_value = value.get("version", value.get("renderVersion"))
        if version_value is None:
            version_value = GRASS_RENDER_VERSION
        if (
            isinstance(version_value, bool)
            or not isinstance(version_value, int)
            or version_value != GRASS_RENDER_VERSION
        ):
            raise MapGroupValidationError("地表绘制版本不受支持")
        return {"type": SURFACE_GRASS, "seed": seed, "version": GRASS_RENDER_VERSION}
    raise MapGroupValidationError("地表类型必须为 cells 或 grass")


def _validate_divider(
    value: Any,
    rows: int,
    cols: int,
    asset_types: dict[str, Any],
    asset_meta: dict[str, dict] | None,
) -> dict:
    if value is None:
        return {"type": DIVIDER_NONE}
    if not isinstance(value, dict):
        raise MapGroupValidationError("分割配置必须是对象")
    divider_type = value.get("type")
    if divider_type == DIVIDER_NONE:
        if set(value) - {"type", "direction", "assetId"}:
            raise MapGroupValidationError("无分割配置只能包含 type")
        if value.get("direction") is not None or value.get("assetId") is not None:
            raise MapGroupValidationError("无分割配置只能包含 type")
        return {"type": DIVIDER_NONE}
    if divider_type == DIVIDER_RIVER:
        if set(value) - {"type", "orientation", "direction", "assetId"}:
            raise MapGroupValidationError("河流分割配置包含无效字段")
        if value.get("assetId") is not None:
            raise MapGroupValidationError("河流分割不能引用图片素材")
        orientation = value.get("orientation")
        direction_value = value.get("direction")
        if orientation is not None and direction_value is not None:
            if orientation != direction_value:
                raise MapGroupValidationError("河流方向只能提供一次")
        if orientation is None:
            orientation = direction_value
        if orientation not in RIVER_ORIENTATIONS:
            raise MapGroupValidationError("河流方向必须为 horizontal 或 vertical")
        if orientation == "horizontal" and rows % 2 == 0:
            raise MapGroupValidationError("横向河流需要奇数行")
        if orientation == "vertical" and cols % 2 == 0:
            raise MapGroupValidationError("纵向河流需要奇数列")
        return {"type": DIVIDER_RIVER, "orientation": orientation}
    if divider_type == DIVIDER_IMAGE:
        if set(value) - {"type", "assetId", "asset_id", "direction"}:
            raise MapGroupValidationError("分割图层配置包含无效字段")
        if value.get("direction") is not None:
            raise MapGroupValidationError("分割图层不能设置河流方向")
        if "assetId" in value and "asset_id" in value:
            raise MapGroupValidationError("分割图层素材只能提供一次")
        asset_id = value.get("assetId", value.get("asset_id"))
        if not isinstance(asset_id, str) or not asset_id:
            raise MapGroupValidationError("分割图必须引用图片资源")
        content_type = _asset_content_type(asset_types.get(asset_id))
        if content_type is None:
            raise MapGroupValidationError("地图分割图引用的图片资源不存在")
        if content_type != "image/png":
            raise MapGroupValidationError("地图分割图仅支持 PNG 图片")
        if asset_meta is not None:
            meta = asset_meta.get(asset_id)
            if meta is None:
                raise MapGroupValidationError("地图分割图引用的图片资源不存在")
            if meta.get("exists") is False:
                raise MapGroupValidationError("地图分割图资源文件缺失")
            if (
                meta.get("invalid")
                or meta.get("format") != "PNG"
                or int(meta.get("frames", 1)) != 1
            ):
                raise MapGroupValidationError("地图分割图必须是单帧 PNG")
            if not meta.get("hasTransparency"):
                raise MapGroupValidationError("地图分割图必须包含透明区域")
            width = meta.get("width")
            height = meta.get("height")
            if (
                isinstance(width, bool)
                or not isinstance(width, int)
                or width <= 0
                or isinstance(height, bool)
                or not isinstance(height, int)
                or height <= 0
            ):
                raise MapGroupValidationError("地图分割图尺寸无效")
            if width * rows != height * cols:
                raise MapGroupValidationError(
                    f"地图分割图宽高比必须为 {cols}:{rows}，当前为 {width}:{height}"
                )
        return {"type": DIVIDER_IMAGE, "assetId": asset_id}
    raise MapGroupValidationError("分割类型必须为 none、river 或 image")


def _rule_values_for_validation(
    payload: dict, rule_profile: Any, total: int
) -> tuple[dict, str | None, int | None, bool]:
    rule_version_id = payload.get("game_rule_profile_version_id")
    if rule_profile is None:
        if rule_version_id:
            raise MapGroupValidationError("缺少游戏规则方案版本信息")
        max_selection_cells = _validate_max_selection_cells(
            payload.get("max_selection_cells"), total
        )
        return (
            {
                "selection_mode": "discrete",
                "selection_limit": max_selection_cells,
                "weight_mode": None,
                "logistics_mode": "off",
            },
            None,
            max_selection_cells,
            True,
        )
    if not isinstance(rule_profile, dict):
        rule_profile = {
            "version_id": getattr(rule_profile, "id", None),
            "selection_mode": getattr(rule_profile, "selection_mode", None),
            "selection_limit": getattr(rule_profile, "selection_limit", None),
            "weight_mode": getattr(rule_profile, "weight_mode", None),
            "logistics_mode": getattr(rule_profile, "logistics_mode", None),
            "logistics_constant": rule_profile.logistics_constant,
        }
    if payload.get("max_selection_cells") is not None:
        raise MapGroupValidationError("已绑定游戏规则方案，不能同时设置每回合选择上限")
    selection_mode = rule_profile.get("selection_mode", rule_profile.get("selectionMode"))
    if "selection_limit" in rule_profile:
        selection_limit = rule_profile["selection_limit"]
    else:
        selection_limit = rule_profile.get("selectionLimit")
    weight_mode = rule_profile.get("weight_mode", rule_profile.get("weightMode"))
    logistics_mode = rule_profile.get("logistics_mode", rule_profile.get("logisticsMode"))
    version_id = (
        rule_profile.get("version_id")
        or rule_profile.get("versionId")
        or rule_version_id
    )
    if not version_id:
        raise MapGroupValidationError("缺少游戏规则方案版本信息")
    try:
        values = validate_game_rule_values(
            selection_mode, selection_limit, weight_mode, logistics_mode,
            rule_profile.get("logistics_constant", rule_profile.get("logisticsConstant", 6)),
        )
    except GameRuleValidationError as exc:
        raise MapGroupValidationError(str(exc)) from exc
    return values, version_id, None, False


def _stored_colors(values: Any, total: int) -> list:
    source = values if isinstance(values, list) else []
    normalized = []
    for index in range(total):
        color = source[index] if index < len(source) else None
        normalized.append(color if isinstance(color, str) else None)
    return normalized


def _stored_int_list(values: Any, total: int) -> list[int]:
    source = values if isinstance(values, list) else []
    return sorted(
        {
            int(value)
            for value in source
            if isinstance(value, int) and not isinstance(value, bool) and 0 <= value < total
        }
    )


def _validate_payment(payment: Any) -> dict:
    if not isinstance(payment, dict):
        raise MapGroupValidationError("费用参数必须是对象")
    normalized = {}
    zero_allowed = ("performance_floor_cents", "scale_pay_cents")
    for field, _camel in PAYMENT_FIELDS:
        raw = payment.get(field)
        if field == "scale_pay_cents" and raw is None:
            raw = 0
        value = _require_int(raw, field)
        if value < 0 or (field not in zero_allowed and value == 0):
            raise MapGroupValidationError(
                "回合上限、倒计时、休息和费用必须为正数，绩效保底和量表费可以为 0"
            )
        normalized[field] = value
    if normalized["performance_floor_cents"] > normalized["performance_cap_cents"]:
        raise MapGroupValidationError("绩效保底不能高于绩效上限")
    return normalized


def _validate_timing(payload: dict) -> dict:
    normalized = {}
    for field in (
        "practice_turn_cap",
        "practice_turn_seconds",
        "formal_turn_cap",
        "formal_turn_seconds",
        "rest_seconds",
    ):
        value = _require_int(payload.get(field), field)
        if value <= 0:
            raise MapGroupValidationError("回合上限、倒计时、休息和费用必须为正数")
        normalized[field] = value
    return normalized


def _presentation_input(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    if not isinstance(value.get("selection"), str):
        return value
    if set(value) - {"selection", "combat", "loss", "speed"}:
        return value
    selection = "segments" if value.get("selection") in ("continuous", "segments") else "cells"
    speed_map = {"slow": 0.5, "normal": 1, "fast": 2}
    speed = value.get("speed")
    playback = speed_map.get(speed, speed)
    return {
        "selection": {"type": selection, "version": 1},
        "combat": {"type": value.get("combat"), "version": 1},
        "loss": {"type": value.get("loss"), "version": 1},
        "playbackSpeed": playback,
    }


def validate_map_group_payload(
    payload: dict,
    asset_types: dict[str, Any],
    profile_formal_trials: int,
    *,
    rule_profile: dict | None = None,
    asset_meta: dict[str, dict] | None = None,
) -> dict:
    mode = payload.get("mode")
    if mode not in MAP_MODES:
        raise MapGroupValidationError("地图组模式必须为 both 或 ab")
    rows, cols = _validate_dimensions(payload.get("rows"), payload.get("cols"))
    total = rows * cols

    practice_trials = _require_int(payload.get("practice_trials", 1), "practice_trials")
    if practice_trials != 1:
        raise MapGroupValidationError("练习对局数固定为 1")
    formal_trials = _require_int(payload.get("formal_trials"), "formal_trials")
    if formal_trials < 1:
        raise MapGroupValidationError("正式对局数至少为 1")
    if formal_trials != profile_formal_trials:
        raise MapGroupValidationError("地图组正式对局数与兵力配置不一致")

    maps = payload.get("maps")
    if not isinstance(maps, list):
        raise MapGroupValidationError("地图组必须包含地图")
    slots = [item.get("slot") for item in maps if isinstance(item, dict)]
    valid_slots = all(isinstance(item, dict) for item in maps)
    if mode == MAP_MODE_BOTH:
        if not valid_slots or len(slots) != 1 or slots[0] != MAP_SLOT_BOTH:
            raise MapGroupValidationError(_map_slot_error(mode))
    else:
        if not valid_slots or len(maps) != 2 or sorted(slots) != sorted((MAP_SLOT_A, MAP_SLOT_B)):
            raise MapGroupValidationError(_map_slot_error(mode))

    rule_values, rule_version_id, max_selection_cells, legacy = _rule_values_for_validation(
        payload, rule_profile, total
    )
    try:
        presentation = normalize_presentation(
            _presentation_input(payload.get("presentation")),
            rule_values["selection_mode"],
            rule_values["logistics_mode"],
            legacy=legacy,
        )
    except ValueError as exc:
        raise MapGroupValidationError(str(exc)) from exc

    normalized_maps = []
    for item in maps:
        slot = item["slot"]
        description = item.get("description")
        factor_level = item.get("factor_level", item.get("factorLevel"))
        built = build_map_name(description, rows, cols, factor_level, slot)
        cells = _validate_map_cells(item.get("cells"), total, asset_types)
        colors = _validate_map_colors(item.get("colors"), total)
        landmark_cells = _validate_landmark_cells(
            item.get("landmark_cells", item.get("landmarkCells")), total
        )
        surface = _validate_surface(item.get("surface"))
        divider = _validate_divider(
            item.get("divider"), rows, cols, asset_types, asset_meta
        )
        normalized_maps.append(
            {
                "slot": slot,
                "name": built["name"],
                "description": built["description"],
                "sizeToken": built["sizeToken"],
                "factorLevel": built["factorLevel"],
                "playerSuffix": built["playerSuffix"],
                "cells": cells,
                "colors": colors,
                "landmarkCells": landmark_cells,
                "surface": surface,
                "divider": divider,
                "prefix": built["prefix"],
            }
        )

    if mode == MAP_MODE_AB:
        prefixes = {item["prefix"] for item in normalized_maps}
        if len(prefixes) != 1:
            raise MapGroupValidationError("A/B 地图的前三段必须一致")

    spawns = payload.get("spawns")
    if not isinstance(spawns, dict):
        raise MapGroupValidationError("出生格 A 和 B 必须在范围内且不能重合")
    spawn_a = _require_int(spawns.get(MAP_SLOT_A), "出生格 A")
    spawn_b = _require_int(spawns.get(MAP_SLOT_B), "出生格 B")
    if not (0 <= spawn_a < total) or not (0 <= spawn_b < total) or spawn_a == spawn_b:
        raise MapGroupValidationError("出生格 A 和 B 必须在范围内且不能重合")

    timing = _validate_timing(payload)
    payment = _validate_payment(payload.get("payment"))
    factors = _validate_factors(payload.get("factors"))
    randomize_formal = payload.get("randomize_formal")
    if not isinstance(randomize_formal, bool):
        raise MapGroupValidationError("randomize_formal 必须是布尔值")
    piece_ink = _validate_piece_ink(payload.get("piece_ink"))

    first = normalized_maps[0]
    return {
        "mode": mode,
        "factors": factors,
        "rows": rows,
        "cols": cols,
        "spawn_a_index": spawn_a,
        "spawn_b_index": spawn_b,
        "practice_trials": 1,
        "formal_trials": formal_trials,
        "randomize_formal": randomize_formal,
        "piece_ink": piece_ink,
        "max_selection_cells": max_selection_cells,
        "game_rule_profile_version_id": rule_version_id,
        "game_rule_profile": rule_values,
        "presentation": presentation,
        "name": first["prefix"],
        "maps": normalized_maps,
        "payment": payment,
        **timing,
    }


def map_group_content_hash(data: dict) -> str:
    rule = data.get("game_rule_profile")
    # 默认值沿用既有版本的哈希输入。
    if rule and rule.get("logistics_constant") == 6:
        rule = dict(rule)
        del rule["logistics_constant"]
    canonical = {
        "name": data["name"],
        "mode": data["mode"],
        "rows": data["rows"],
        "cols": data["cols"],
        "spawns": {"A": data["spawn_a_index"], "B": data["spawn_b_index"]},
        "troopProfileVersionId": data["troop_profile_version_id"],
        "gameRuleProfileVersionId": data.get("game_rule_profile_version_id"),
        "gameRuleProfile": rule,
        "presentation": data.get("presentation"),
        "practiceTrials": 1,
        "formalTrials": data["formal_trials"],
        "practiceTurnCap": data["practice_turn_cap"],
        "practiceTurnSeconds": data["practice_turn_seconds"],
        "formalTurnCap": data["formal_turn_cap"],
        "formalTurnSeconds": data["formal_turn_seconds"],
        "restSeconds": data["rest_seconds"],
        "randomizeFormal": data["randomize_formal"],
        "pieceInk": data["piece_ink"],
        "factors": data["factors"],
        "payment": {camel: data["payment"][field] for field, camel in PAYMENT_FIELDS},
        "maps": [
            {
                "slot": item["slot"],
                "name": item["name"],
                "description": item["description"],
                "sizeToken": item["sizeToken"],
                "factorLevel": item["factorLevel"],
                "playerSuffix": item["playerSuffix"],
                "cells": item["cells"],
                "colors": item["colors"],
                "landmarkCells": item["landmarkCells"],
                "surface": item.get("surface", {"type": SURFACE_CELLS}),
                "divider": item.get("divider", {"type": DIVIDER_NONE}),
            }
            for item in data["maps"]
        ],
    }
    if data.get("max_selection_cells") is not None:
        canonical["maxSelectionCells"] = data["max_selection_cells"]
    encoded = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


def map_group_payment(version: MapGroupVersion) -> dict:
    return {
        "basePayCents": version.base_pay_cents,
        "performanceRateCents": version.performance_rate_cents,
        "performanceFloorCents": version.performance_floor_cents,
        "performanceCapCents": version.performance_cap_cents,
        "showupPayCents": version.showup_pay_cents,
        "scalePayCents": version.scale_pay_cents,
    }


def _sorted_maps(version: MapGroupVersion) -> list[Map]:
    order = {MAP_SLOT_A: 0, MAP_SLOT_B: 1, MAP_SLOT_BOTH: 0}
    return sorted(version.maps, key=lambda item: (order.get(item.slot, 9), item.slot))


def _serialize_surface(raw: Any) -> dict:
    if isinstance(raw, dict) and raw.get("type") == SURFACE_GRASS:
        seed = raw.get("seed")
        version_value = raw.get("version")
        if isinstance(seed, int) and not isinstance(seed, bool) and seed >= 0:
            if not isinstance(version_value, int) or isinstance(version_value, bool):
                version_value = GRASS_RENDER_VERSION
            return {
                "type": SURFACE_GRASS,
                "seed": seed,
                "version": version_value,
            }
    return {"type": SURFACE_CELLS, "seed": None, "version": None}


def _serialize_divider(raw: Any, fallback_asset_id: Any = None) -> dict:
    if isinstance(raw, dict):
        divider_type = raw.get("type")
        if divider_type == DIVIDER_RIVER:
            direction = raw.get("direction")
            if direction is None:
                direction = raw.get("orientation")
            if direction in RIVER_ORIENTATIONS:
                return {
                    "type": DIVIDER_RIVER,
                    "direction": direction,
                    "assetId": None,
                }
        if divider_type == DIVIDER_IMAGE:
            asset_id = (
                raw.get("assetId")
                or raw.get("asset_id")
                or fallback_asset_id
            )
            if isinstance(asset_id, str) and asset_id:
                return {
                    "type": DIVIDER_IMAGE,
                    "direction": None,
                    "assetId": asset_id,
                }
    if raw is None and isinstance(fallback_asset_id, str) and fallback_asset_id:
        return {"type": DIVIDER_IMAGE, "direction": None, "assetId": fallback_asset_id}
    return {"type": DIVIDER_NONE, "direction": None, "assetId": None}


def _map_layer_fields(item: dict) -> tuple[dict, dict, str | None]:
    surface = _serialize_surface(item.get("surface"))
    divider = _serialize_divider(item.get("divider"))
    divider_asset_id = (
        divider.get("assetId") if divider.get("type") == DIVIDER_IMAGE else None
    )
    return surface, divider, divider_asset_id


def _effective_rule_values(
    version: MapGroupVersion,
) -> tuple[str, int | None, str | None, str, bool]:
    if version.game_rule_profile_version_id:
        rule_version = version.game_rule_profile_version
        if rule_version is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"游戏规则方案版本不存在：{version.game_rule_profile_version_id}",
            )
        return (
            rule_version.selection_mode,
            rule_version.selection_limit,
            rule_version.weight_mode,
            rule_version.logistics_mode,
            False,
        )
    return "discrete", version.max_selection_cells, None, "off", True


def map_group_rule_payload(version: MapGroupVersion) -> dict:
    if version.game_rule_profile_version_id:
        rule_version = version.game_rule_profile_version
        if rule_version is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"游戏规则方案版本不存在：{version.game_rule_profile_version_id}",
            )
        profile = rule_version.game_rule_profile
        return {
            "profileId": rule_version.game_rule_profile_id,
            "versionId": rule_version.id,
            "name": profile.name if profile is not None else None,
            "version": rule_version.version,
            "status": rule_version.status,
            "selectionMode": rule_version.selection_mode,
            "selectionLimit": rule_version.selection_limit,
            "weightMode": rule_version.weight_mode,
            "logisticsMode": rule_version.logistics_mode,
            "logisticsConstant": rule_version.logistics_constant,
        }
    return {
        "profileId": None,
        "versionId": None,
        "name": None,
        "version": None,
        "status": None,
        "selectionMode": "discrete",
        "selectionLimit": getattr(version, "max_selection_cells", None),
        "weightMode": None,
        "logisticsMode": "off",
        "logisticsConstant": 6,
    }


def map_group_presentation(version: MapGroupVersion) -> dict:
    selection_mode, _limit, _weight, logistics_mode, legacy = _effective_rule_values(version)
    try:
        return normalize_presentation(
            getattr(version, "presentation_json", None),
            selection_mode,
            logistics_mode,
            legacy=legacy,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


def serialize_map(version: MapGroupVersion) -> list[dict]:
    total = version.rows * version.cols
    return [
        {
            "slot": item.slot,
            "name": item.name,
            "description": item.description,
            "sizeToken": item.size_token,
            "factorLevel": item.factor_level,
            "playerSuffix": item.player_suffix,
            "cells": item.cells_json,
            "colors": _stored_colors(item.colors_json, total),
            "landmarkCells": _stored_int_list(item.landmark_cells_json, total),
            "surface": _serialize_surface(getattr(item, "surface_json", None)),
            "divider": _serialize_divider(
                getattr(item, "divider_json", None),
                getattr(item, "divider_asset_id", None),
            ),
        }
        for item in _sorted_maps(version)
    ]


def serialize_map_group_version(version: MapGroupVersion) -> dict:
    profile_version = version.troop_profile_version
    profile = profile_version.troop_profile
    return {
        "id": version.id,
        "versionId": version.id,
        "name": version.name,
        "version": version.version,
        "mode": version.mode,
        "rows": version.rows,
        "cols": version.cols,
        "spawns": {"A": version.spawn_a_index, "B": version.spawn_b_index},
        "practiceTrials": version.practice_trials,
        "formalTrials": version.formal_trials,
        "practiceTurnCap": version.practice_turn_cap,
        "practiceTurnSeconds": version.practice_turn_seconds,
        "formalTurnCap": version.formal_turn_cap,
        "formalTurnSeconds": version.formal_turn_seconds,
        "restSeconds": version.rest_seconds,
        "randomizeFormal": version.randomize_formal,
        "pieceInk": version.piece_ink,
        "maxSelectionCells": version.max_selection_cells,
        "gameRuleProfile": map_group_rule_payload(version),
        "presentation": map_group_presentation(version),
        "factors": version.factors_json or {},
        "payment": map_group_payment(version),
        "profile": {
            "profileId": profile.id,
            "versionId": profile_version.id,
            "name": profile.name,
            "version": profile_version.version,
            "builtIn": profile.built_in,
            "rows": profile_version.rows_json,
        },
        "maps": serialize_map(version),
        "status": version.status,
        "contentHash": version.content_hash,
        "publishedAt": isoformat_utc(version.published_at),
        "createdAt": isoformat_utc(version.created_at),
    }


def serialize_map_group_snapshot(version: MapGroupVersion) -> dict:
    data = serialize_map_group_version(version)
    data.pop("status", None)
    data.pop("createdAt", None)
    return data


def build_role_visuals(version: MapGroupVersion, role: int) -> list[dict]:
    if role not in MAP_SLOT_BY_ROLE:
        raise ValueError("role 必须是 1 或 2")
    slot = MAP_SLOT_BOTH if version.mode == MAP_MODE_BOTH else MAP_SLOT_BY_ROLE[role]
    selected = next((item for item in version.maps if item.slot == slot), None)
    if selected is None:
        raise ValueError("地图组缺少角色对应的地图")
    cells = selected.cells_json
    colors = _stored_colors(getattr(selected, "colors_json", None), len(cells))
    return [
        {"color": color, "backgroundAssetId": cell}
        for cell, color in zip(cells, colors)
    ]


async def collect_asset_types(db: AsyncSession, asset_ids: set[str]) -> dict[str, str]:
    if not asset_ids:
        return {}
    rows = await db.execute(select(MediaAsset).where(MediaAsset.id.in_(asset_ids)))
    return {asset.id: asset.content_type for asset in rows.scalars().all()}


def _divider_asset_id_from_payload(item: dict) -> str | None:
    divider = item.get("divider")
    if not isinstance(divider, dict) or divider.get("type") != DIVIDER_IMAGE:
        return None
    asset_id = divider.get("assetId", divider.get("asset_id"))
    if isinstance(asset_id, str) and asset_id:
        return asset_id
    return None


def _payload_asset_ids(maps: list) -> set[str]:
    ids: set[str] = set()
    for item in maps:
        if not isinstance(item, dict):
            continue
        cells = item.get("cells")
        if isinstance(cells, list):
            for cell in cells:
                if isinstance(cell, str) and cell:
                    ids.add(cell)
        divider_asset_id = _divider_asset_id_from_payload(item)
        if divider_asset_id:
            ids.add(divider_asset_id)
    return ids


def _divider_asset_ids(maps: list) -> set[str]:
    ids: set[str] = set()
    for item in maps:
        if not isinstance(item, dict):
            continue
        divider_asset_id = _divider_asset_id_from_payload(item)
        if divider_asset_id:
            ids.add(divider_asset_id)
    return ids


async def collect_asset_metadata(
    db: AsyncSession, asset_ids: set[str]
) -> dict[str, dict]:
    if not asset_ids:
        return {}
    rows = await db.execute(select(MediaAsset).where(MediaAsset.id.in_(asset_ids)))
    result: dict[str, dict] = {}
    for asset in rows.scalars().all():
        result[asset.id] = await run_in_threadpool(inspect_media_asset, asset)
    return result


async def _resolve_rule_version(
    db: AsyncSession, version_id: str, *, require_published: bool
) -> GameRuleProfileVersion:
    version = await db.get(GameRuleProfileVersion, version_id)
    if version is None:
        raise MapGroupValidationError(f"游戏规则方案版本不存在：{version_id}")
    if require_published and version.status != VERSION_PUBLISHED:
        if version.status == VERSION_ARCHIVED:
            raise MapGroupValidationError("已归档的游戏规则方案版本不能用于新绑定")
        raise MapGroupValidationError("游戏规则方案版本尚未发布")
    return version


def _rule_profile_info(version: GameRuleProfileVersion) -> dict:
    profile = version.game_rule_profile
    return {
        "version_id": version.id,
        "profile_id": version.game_rule_profile_id,
        "name": profile.name if profile is not None else None,
        "version": version.version,
        "selection_mode": version.selection_mode,
        "selection_limit": version.selection_limit,
        "weight_mode": version.weight_mode,
        "logistics_mode": version.logistics_mode,
        "logistics_constant": version.logistics_constant,
    }


async def validate_map_group_rule_reference(
    db: AsyncSession, version: MapGroupVersion
) -> GameRuleProfileVersion | None:
    if not version.game_rule_profile_version_id:
        return None
    rule_version = await db.get(GameRuleProfileVersion, version.game_rule_profile_version_id)
    if rule_version is None:
        raise MapGroupValidationError(
            f"游戏规则方案版本不存在：{version.game_rule_profile_version_id}"
        )
    return rule_version


async def _validated_map_group_data(
    db: AsyncSession,
    payload: dict,
    formal_trials: int,
    rule_version: GameRuleProfileVersion | None,
) -> dict:
    maps = payload.get("maps") or []
    asset_types = await collect_asset_types(db, _payload_asset_ids(maps))
    asset_meta = await collect_asset_metadata(db, _divider_asset_ids(maps))
    rule_profile = _rule_profile_info(rule_version) if rule_version is not None else None
    return validate_map_group_payload(
        payload,
        asset_types,
        formal_trials,
        rule_profile=rule_profile,
        asset_meta=asset_meta,
    )


async def _get_profile_version(db: AsyncSession, version_id: str) -> TroopProfileVersion:
    version = await db.get(TroopProfileVersion, version_id)
    if version is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "兵力配置方案版本不存在")
    if version.status != VERSION_PUBLISHED:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "兵力配置方案版本尚未发布")
    return version


async def _next_group_version(db: AsyncSession, name: str) -> int:
    current = (
        await db.execute(select(func.max(MapGroupVersion.version)).where(MapGroupVersion.name == name))
    ).scalar_one_or_none()
    return (current or 0) + 1


def _version_payload(version: MapGroupVersion) -> dict:
    return {
        "mode": version.mode,
        "rows": version.rows,
        "cols": version.cols,
        "spawns": {"A": version.spawn_a_index, "B": version.spawn_b_index},
        "troop_profile_version_id": version.troop_profile_version_id,
        "game_rule_profile_version_id": getattr(version, "game_rule_profile_version_id", None),
        "practice_trials": version.practice_trials,
        "formal_trials": version.formal_trials,
        "practice_turn_cap": version.practice_turn_cap,
        "practice_turn_seconds": version.practice_turn_seconds,
        "formal_turn_cap": version.formal_turn_cap,
        "formal_turn_seconds": version.formal_turn_seconds,
        "rest_seconds": version.rest_seconds,
        "randomize_formal": version.randomize_formal,
        "piece_ink": version.piece_ink,
        "max_selection_cells": version.max_selection_cells,
        "presentation": getattr(version, "presentation_json", None),
        "factors": version.factors_json or {},
        "payment": {
            "base_pay_cents": version.base_pay_cents,
            "performance_rate_cents": version.performance_rate_cents,
            "performance_floor_cents": version.performance_floor_cents,
            "performance_cap_cents": version.performance_cap_cents,
            "showup_pay_cents": version.showup_pay_cents,
            "scale_pay_cents": version.scale_pay_cents,
        },
        "maps": [
            {
                "slot": item.slot,
                "description": item.description,
                "factor_level": item.factor_level,
                "cells": item.cells_json,
                "colors": _stored_colors(item.colors_json, version.rows * version.cols),
                "landmark_cells": _stored_int_list(
                    item.landmark_cells_json, version.rows * version.cols
                ),
                "surface": _serialize_surface(getattr(item, "surface_json", None)),
                "divider": _serialize_divider(
                    getattr(item, "divider_json", None),
                    getattr(item, "divider_asset_id", None),
                ),
            }
            for item in _sorted_maps(version)
        ],
    }


def _apply_validated(version: MapGroupVersion, data: dict) -> None:
    version.name = data["name"]
    version.mode = data["mode"]
    version.rows = data["rows"]
    version.cols = data["cols"]
    version.spawn_a_index = data["spawn_a_index"]
    version.spawn_b_index = data["spawn_b_index"]
    version.practice_trials = 1
    version.formal_trials = data["formal_trials"]
    version.practice_turn_cap = data["practice_turn_cap"]
    version.practice_turn_seconds = data["practice_turn_seconds"]
    version.formal_turn_cap = data["formal_turn_cap"]
    version.formal_turn_seconds = data["formal_turn_seconds"]
    version.rest_seconds = data["rest_seconds"]
    version.randomize_formal = data["randomize_formal"]
    version.piece_ink = data["piece_ink"]
    version.max_selection_cells = data["max_selection_cells"]
    version.game_rule_profile_version_id = data.get("game_rule_profile_version_id")
    version.presentation_json = data["presentation"]
    version.factors_json = data["factors"]
    version.base_pay_cents = data["payment"]["base_pay_cents"]
    version.performance_rate_cents = data["payment"]["performance_rate_cents"]
    version.performance_floor_cents = data["payment"]["performance_floor_cents"]
    version.performance_cap_cents = data["payment"]["performance_cap_cents"]
    version.showup_pay_cents = data["payment"]["showup_pay_cents"]
    version.scale_pay_cents = data["payment"]["scale_pay_cents"]
    version.content_hash = map_group_content_hash(data)


def _replace_maps(version: MapGroupVersion, maps: list[dict]) -> None:
    existing = {item.slot: item for item in version.maps}
    kept_slots: set[str] = set()
    for item in maps:
        kept_slots.add(item["slot"])
        surface, divider, divider_asset_id = _map_layer_fields(item)
        row = existing.get(item["slot"])
        if row is None:
            version.maps.append(
                Map(
                    slot=item["slot"],
                    name=item["name"],
                    description=item["description"],
                    size_token=item["sizeToken"],
                    factor_level=item["factorLevel"],
                    player_suffix=item["playerSuffix"],
                    cells_json=item["cells"],
                    colors_json=item["colors"],
                    landmark_cells_json=item["landmarkCells"],
                    surface_json=surface,
                    divider_json=divider,
                    divider_asset_id=divider_asset_id,
                )
            )
            continue
        row.name = item["name"]
        row.description = item["description"]
        row.size_token = item["sizeToken"]
        row.factor_level = item["factorLevel"]
        row.player_suffix = item["playerSuffix"]
        row.cells_json = item["cells"]
        row.colors_json = item["colors"]
        row.landmark_cells_json = item["landmarkCells"]
        row.surface_json = surface
        row.divider_json = divider
        row.divider_asset_id = divider_asset_id
    for slot, row in existing.items():
        if slot not in kept_slots:
            version.maps.remove(row)


async def create_map_group(db: AsyncSession, payload: dict) -> MapGroupVersion:
    profile_version = await _get_profile_version(db, payload.get("troop_profile_version_id"))
    rule_version = None
    rule_version_id = payload.get("game_rule_profile_version_id")
    if rule_version_id:
        if payload.get("max_selection_cells") is not None:
            raise MapGroupValidationError("已绑定游戏规则方案，不能同时设置每回合选择上限")
        rule_version = await _resolve_rule_version(db, rule_version_id, require_published=True)
    data = await _validated_map_group_data(
        db, payload, profile_version.formal_trials, rule_version
    )
    data["troop_profile_version_id"] = profile_version.id
    version = MapGroupVersion(
        name=data["name"],
        version=await _next_group_version(db, data["name"]),
        troop_profile_version=profile_version,
        game_rule_profile_version=rule_version,
        status=VERSION_DRAFT,
    )
    _apply_validated(version, data)
    version.game_rule_profile_version = rule_version
    _replace_maps(version, data["maps"])
    db.add(version)
    await db.flush()
    return version


async def update_map_group(db: AsyncSession, version: MapGroupVersion, patch: dict) -> MapGroupVersion:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "已发布的版本不可修改，请创建新版本")
    payload = _version_payload(version)
    rule_version = None
    if version.game_rule_profile_version_id:
        rule_version = await _resolve_rule_version(
            db, version.game_rule_profile_version_id, require_published=False
        )
    rule_changed = False
    if "game_rule_profile_version_id" in patch:
        requested_rule_id = patch.get("game_rule_profile_version_id")
        if requested_rule_id is None:
            if version.game_rule_profile_version_id is not None:
                raise MapGroupValidationError("已绑定游戏规则方案版本，不能取消绑定")
        elif requested_rule_id != version.game_rule_profile_version_id:
            rule_version = await _resolve_rule_version(
                db, requested_rule_id, require_published=True
            )
            rule_changed = True
    if rule_version is not None:
        if "max_selection_cells" in patch and patch.get("max_selection_cells") is not None:
            raise MapGroupValidationError("已绑定游戏规则方案，不能同时设置每回合选择上限")
        payload["max_selection_cells"] = None
    elif "max_selection_cells" in patch:
        payload["max_selection_cells"] = patch.get("max_selection_cells")
    payload["game_rule_profile_version_id"] = (
        rule_version.id if rule_version is not None else None
    )
    if "presentation" in patch:
        payload["presentation"] = patch.get("presentation")
    elif rule_changed:
        payload["presentation"] = None
    if patch.get("maps") is not None:
        existing_by_slot = {item.slot: item for item in version.maps}
        merged_maps = []
        for item in patch["maps"]:
            entry = dict(item)
            old = existing_by_slot.get(entry.get("slot"))
            if old is not None:
                if entry.get("surface") is None:
                    entry["surface"] = _serialize_surface(
                        getattr(old, "surface_json", None)
                    )
                if entry.get("divider") is None:
                    entry["divider"] = _serialize_divider(
                        getattr(old, "divider_json", None),
                        getattr(old, "divider_asset_id", None),
                    )
            merged_maps.append(entry)
        payload["maps"] = merged_maps
    for key, value in patch.items():
        if key in (
            "maps",
            "max_selection_cells",
            "presentation",
            "game_rule_profile_version_id",
        ):
            continue
        if value is not None:
            payload[key] = value
    profile_version = version.troop_profile_version
    if patch.get("troop_profile_version_id") is not None:
        profile_version = await _get_profile_version(db, patch["troop_profile_version_id"])
    payload["troop_profile_version_id"] = profile_version.id
    data = await _validated_map_group_data(
        db, payload, profile_version.formal_trials, rule_version
    )
    data["troop_profile_version_id"] = profile_version.id
    conflict = await db.execute(
        select(MapGroupVersion.id).where(
            MapGroupVersion.name == data["name"],
            MapGroupVersion.version == version.version,
            MapGroupVersion.id != version.id,
        )
    )
    if conflict.scalars().first() is not None:
        raise MapGroupValidationError("地图组名称与已有版本冲突")
    _apply_validated(version, data)
    version.troop_profile_version = profile_version
    version.game_rule_profile_version = rule_version
    _replace_maps(version, data["maps"])
    await db.flush()
    return version


async def publish_map_group(db: AsyncSession, version: MapGroupVersion) -> MapGroupVersion:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "已发布的版本不可修改，请创建新版本")
    payload = _version_payload(version)
    rule_version = await validate_map_group_rule_reference(db, version)
    data = await _validated_map_group_data(
        db,
        payload,
        version.troop_profile_version.formal_trials,
        rule_version,
    )
    data["troop_profile_version_id"] = version.troop_profile_version_id
    previous = await db.execute(
        select(MapGroupVersion).where(
            MapGroupVersion.name == version.name,
            MapGroupVersion.status == VERSION_PUBLISHED,
            MapGroupVersion.id != version.id,
        )
    )
    for row in previous.scalars().all():
        row.status = VERSION_ARCHIVED
    _apply_validated(version, data)
    version.game_rule_profile_version = rule_version
    version.status = VERSION_PUBLISHED
    version.published_at = utcnow()
    await db.flush()
    return version


async def copy_map_group(db: AsyncSession, version: MapGroupVersion) -> MapGroupVersion:
    payload = _version_payload(version)
    rule_version = None
    if version.game_rule_profile_version_id:
        rule_version = await _resolve_rule_version(
            db, version.game_rule_profile_version_id, require_published=True
        )
    data = await _validated_map_group_data(
        db,
        payload,
        version.troop_profile_version.formal_trials,
        rule_version,
    )
    profile_version = version.troop_profile_version
    data["troop_profile_version_id"] = profile_version.id
    copied = MapGroupVersion(
        name=data["name"],
        version=await _next_group_version(db, data["name"]),
        troop_profile_version=profile_version,
        game_rule_profile_version=rule_version,
        status=VERSION_DRAFT,
    )
    _apply_validated(copied, data)
    copied.game_rule_profile_version = rule_version
    _replace_maps(copied, data["maps"])
    db.add(copied)
    await db.flush()
    return copied


async def delete_map_group(db: AsyncSession, version: MapGroupVersion) -> None:
    if version.status != VERSION_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "只有草稿版本可以删除")
    await db.delete(version)
    await db.flush()


async def get_map_group_version(db: AsyncSession, version_id: str) -> MapGroupVersion:
    version = await db.get(MapGroupVersion, version_id)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "地图组版本不存在")
    return version


async def list_map_groups(db: AsyncSession) -> list[dict]:
    rows = await db.execute(
        select(MapGroupVersion).order_by(MapGroupVersion.name, MapGroupVersion.version.desc())
    )
    return [serialize_map_group_version(version) for version in rows.scalars().all()]
