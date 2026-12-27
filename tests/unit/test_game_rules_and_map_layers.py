import pytest

from app.models import GameRuleProfile, GameRuleProfileVersion, MapGroupVersion
from app.services.game_rules import (
    GameRuleValidationError,
    game_rule_content_hash,
    validate_game_rule_values,
)
from app.services.map_groups import (
    MapGroupValidationError,
    map_group_content_hash,
    map_group_rule_payload,
    validate_map_group_payload,
)


def _payment() -> dict:
    return {
        "base_pay_cents": 4500,
        "performance_rate_cents": 1,
        "performance_floor_cents": 0,
        "performance_cap_cents": 2000,
        "showup_pay_cents": 1000,
    }


def _payload(
    *,
    rows: int = 3,
    cols: int = 3,
    maps: list[dict] | None = None,
    **overrides,
) -> dict:
    total = rows * cols
    if maps is None:
        maps = [
            {
                "slot": "Both",
                "description": "草地河流",
                "factor_level": "水平",
                "cells": [None] * total,
            }
        ]
    data = {
        "mode": "both",
        "rows": rows,
        "cols": cols,
        "spawns": {"A": 0, "B": total - 1},
        "practice_trials": 1,
        "formal_trials": 1,
        "practice_turn_cap": 22,
        "practice_turn_seconds": 60,
        "formal_turn_cap": 22,
        "formal_turn_seconds": 25,
        "rest_seconds": 60,
        "randomize_formal": True,
        "payment": _payment(),
        "maps": maps,
    }
    data.update(overrides)
    return data


def _rule(**overrides) -> dict:
    data = {
        "version_id": "rule-version-1",
        "selection_mode": "continuous",
        "selection_limit": 3,
        "weight_mode": "player",
        "logistics_mode": "dynamic6",
    }
    data.update(overrides)
    return data


def test_validate_game_rule_values_accepts_continuous_modes():
    player = validate_game_rule_values("continuous", 3, "player", "dynamic6")
    assert player == {
        "logistics_constant": 6,
        "selection_mode": "continuous",
        "selection_limit": 3,
        "weight_mode": "player",
        "logistics_mode": "dynamic6",
    }
    equal = validate_game_rule_values("continuous", None, "equal", "off")
    assert equal["selection_limit"] is None
    assert equal["weight_mode"] == "equal"
    discrete = validate_game_rule_values("discrete", None, None, "off")
    assert discrete["weight_mode"] is None


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (("continuous", 3, None, "off"), "连续模式必须选择权重方式"),
        (("continuous", 3, "invalid", "off"), "连续模式必须选择权重方式"),
        (("discrete", 3, "player", "off"), "离散模式不能设置权重方式"),
        (("continuous", 0, "player", "off"), "每回合选择上限必须是正整数"),
        (("continuous", True, "player", "off"), "每回合选择上限必须是正整数"),
        (("continuous", 1.5, "player", "off"), "每回合选择上限必须是正整数"),
        (("continuous", 3, "player", "dynamic5"), "后勤模式必须为 off 或 dynamic6"),
        (("continuous", 3, "player", "dynamic6", 1), "后勤耗损常数"),
        (("continuous", 3, "player", "off", 3.5), "后勤耗损常数"),
        (("continuous", 3, "player", "off", None), "后勤耗损常数"),
        (("unknown", 3, "player", "off"), "选择模式必须为 discrete 或 continuous"),
    ],
)
def test_validate_game_rule_values_rejects_invalid_combinations(args, message):
    with pytest.raises(GameRuleValidationError, match=message):
        validate_game_rule_values(*args)


def test_game_rule_content_hash_covers_all_rule_values():
    base = game_rule_content_hash("方案", "continuous", 3, "player", "dynamic6")
    assert game_rule_content_hash("方案", "continuous", 3, "player", "dynamic6", 8) != base
    assert game_rule_content_hash("方案2", "continuous", 3, "player", "dynamic6") != base
    assert game_rule_content_hash("方案", "continuous", None, "player", "dynamic6") != base
    assert game_rule_content_hash("方案", "continuous", 3, "equal", "dynamic6") != base
    assert game_rule_content_hash("方案", "continuous", 3, "player", "off") != base


def test_validate_continuous_rule_map_group_defaults_presentation_and_layers():
    payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        maps=[
            {
                "slot": "Both",
                "description": "草地河流",
                "factor_level": "水平",
                "cells": [None] * 9,
                "surface": {"type": "grass", "seed": 37, "version": 1},
                "divider": {"type": "river", "orientation": "horizontal"},
            }
        ],
    )
    data = validate_map_group_payload(payload, {}, 1, rule_profile=_rule())
    assert data["game_rule_profile_version_id"] == "rule-version-1"
    assert data["max_selection_cells"] is None
    assert data["game_rule_profile"] == {
        "logistics_constant": 6,
        "selection_mode": "continuous",
        "selection_limit": 3,
        "weight_mode": "player",
        "logistics_mode": "dynamic6",
    }
    assert data["presentation"] == {
        "selection": {"type": "segments", "version": 1},
        "combat": {"type": "fire", "version": 1},
        "loss": {"type": "grain", "version": 1},
        "playbackSpeed": 0.5,
    }
    assert data["maps"][0]["surface"] == {"type": "grass", "seed": 37, "version": 1}
    assert data["maps"][0]["divider"] == {
        "type": "river",
        "orientation": "horizontal",
    }


def test_validate_legacy_map_group_synthesizes_discrete_rule_and_red_border():
    payload = _payload(max_selection_cells=2)
    data = validate_map_group_payload(payload, {}, 1)
    assert data["game_rule_profile_version_id"] is None
    assert data["max_selection_cells"] == 2
    assert data["game_rule_profile"] == {
        "selection_mode": "discrete",
        "selection_limit": 2,
        "weight_mode": None,
        "logistics_mode": "off",
    }
    assert data["presentation"] == {
        "selection": {"type": "cells", "version": 1},
        "combat": {"type": "red_border", "version": 1},
        "loss": {"type": "none", "version": 1},
        "playbackSpeed": 1,
    }
    assert data["maps"][0]["surface"] == {"type": "cells"}
    assert data["maps"][0]["divider"] == {"type": "none"}


def test_validate_rejects_rule_binding_with_legacy_selection_limit():
    payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        max_selection_cells=2,
    )
    with pytest.raises(MapGroupValidationError, match="不能同时设置每回合选择上限"):
        validate_map_group_payload(payload, {}, 1, rule_profile=_rule())


def test_validate_rejects_missing_rule_profile_for_binding():
    payload = _payload(game_rule_profile_version_id="rule-version-1")
    with pytest.raises(MapGroupValidationError, match="缺少游戏规则方案版本信息"):
        validate_map_group_payload(payload, {}, 1)


def test_validate_grass_surface_requires_valid_seed_and_version():
    for surface in (
        {"type": "grass", "seed": -1},
        {"type": "grass", "seed": True},
        {"type": "grass", "seed": "37"},
        {"type": "grass", "seed": 37, "version": 2},
        {"type": "grass", "seed": 37, "version": 1, "renderVersion": 1},
        {"type": "grass", "seed": 37, "extra": True},
        {"type": "unknown"},
        {"type": "cells", "seed": 1},
    ):
        payload = _payload()
        payload["maps"][0]["surface"] = surface
        with pytest.raises(MapGroupValidationError):
            validate_map_group_payload(payload, {}, 1)


def test_validate_grass_surface_accepts_render_version_alias():
    payload = _payload()
    payload["maps"][0]["surface"] = {"type": "grass", "seed": 0, "renderVersion": 1}
    data = validate_map_group_payload(payload, {}, 1)
    assert data["maps"][0]["surface"] == {
        "type": "grass",
        "seed": 0,
        "version": 1,
    }


def test_validate_river_requires_middle_line_dimension_parity():
    even_rows = _payload(rows=2, cols=3)
    even_rows["maps"][0]["divider"] = {
        "type": "river",
        "orientation": "horizontal",
    }
    with pytest.raises(MapGroupValidationError, match="横向河流需要奇数行"):
        validate_map_group_payload(even_rows, {}, 1)

    even_cols = _payload(rows=3, cols=2)
    even_cols["maps"][0]["divider"] = {
        "type": "river",
        "orientation": "vertical",
    }
    with pytest.raises(MapGroupValidationError, match="纵向河流需要奇数列"):
        validate_map_group_payload(even_cols, {}, 1)

    alias = _payload(rows=3, cols=3)
    alias["maps"][0]["divider"] = {"type": "river", "direction": "vertical"}
    data = validate_map_group_payload(alias, {}, 1)
    assert data["maps"][0]["divider"] == {
        "type": "river",
        "orientation": "vertical",
    }


def _divider_payload(meta_overrides: dict | None = None) -> tuple[dict, dict, dict]:
    rows, cols = 3, 5
    total = rows * cols
    payload = _payload(
        rows=rows,
        cols=cols,
        maps=[
            {
                "slot": "Both",
                "description": "图层",
                "factor_level": "水平",
                "cells": [None] * total,
                "divider": {"type": "image", "assetId": "layer-asset"},
            }
        ],
    )
    meta = {
        "exists": True,
        "format": "PNG",
        "frames": 1,
        "hasTransparency": True,
        "width": 10,
        "height": 6,
    }
    meta.update(meta_overrides or {})
    return payload, {"layer-asset": "image/png"}, {"layer-asset": meta}


@pytest.mark.parametrize(("width", "height"), [(10, 6), (20, 12)])
def test_validate_divider_image_accepts_matching_aspect_and_transparency(width, height):
    payload, asset_types, asset_meta = _divider_payload(
        {"width": width, "height": height}
    )
    data = validate_map_group_payload(
        payload, asset_types, 1, asset_meta=asset_meta
    )
    assert data["maps"][0]["divider"] == {
        "type": "image",
        "assetId": "layer-asset",
    }


@pytest.mark.parametrize(
    ("meta_overrides", "asset_type", "message"),
    [
        ({}, "image/jpeg", "仅支持 PNG"),
        ({"exists": False}, "image/png", "资源文件缺失"),
        ({"format": "WEBP"}, "image/png", "必须是单帧 PNG"),
        ({"frames": 2}, "image/png", "必须是单帧 PNG"),
        ({"hasTransparency": False}, "image/png", "必须包含透明区域"),
        ({"width": 3, "height": 3}, "image/png", "宽高比必须为 5:3，当前为 3:3"),
        ({"width": 6, "height": 10}, "image/png", "宽高比必须为 5:3，当前为 6:10"),
    ],
)
def test_validate_divider_image_rejects_invalid_assets(
    meta_overrides, asset_type, message
):
    payload, asset_types, asset_meta = _divider_payload(meta_overrides)
    asset_types["layer-asset"] = asset_type
    with pytest.raises(MapGroupValidationError, match=message):
        validate_map_group_payload(
            payload, asset_types, 1, asset_meta=asset_meta
        )


def test_validate_divider_image_rejects_missing_asset():
    payload, _asset_types, _asset_meta = _divider_payload()
    with pytest.raises(MapGroupValidationError, match="引用的图片资源不存在"):
        validate_map_group_payload(payload, {}, 1, asset_meta={})
    with pytest.raises(MapGroupValidationError, match="引用的图片资源不存在"):
        validate_map_group_payload(
            payload, {"layer-asset": "image/png"}, 1, asset_meta={}
        )


def test_validate_presentation_must_match_rule_modes():
    payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        presentation={
            "selection": {"type": "cells", "version": 1},
            "combat": {"type": "fire", "version": 1},
            "loss": {"type": "grain", "version": 1},
            "playbackSpeed": 0.5,
        },
    )
    with pytest.raises(MapGroupValidationError, match="选择效果类型与游戏规则不一致"):
        validate_map_group_payload(payload, {}, 1, rule_profile=_rule())

    off_payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        presentation={
            "selection": {"type": "segments", "version": 1},
            "combat": {"type": "fire", "version": 1},
            "loss": {"type": "grain", "version": 1},
            "playbackSpeed": 0.5,
        },
    )
    with pytest.raises(MapGroupValidationError, match="关闭耗损时不能启用耗损效果"):
        validate_map_group_payload(
            off_payload,
            {},
            1,
            rule_profile=_rule(logistics_mode="off"),
        )


def test_validate_map_group_accepts_explicit_presentation_for_rule():
    payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        presentation={
            "selection": {"type": "segments", "version": 1},
            "combat": {"type": "fire", "version": 1},
            "loss": {"type": "grain", "version": 1},
            "playbackSpeed": 1,
        },
    )
    data = validate_map_group_payload(payload, {}, 1, rule_profile=_rule())
    assert data["presentation"]["playbackSpeed"] == 1.0


def test_map_group_content_hash_covers_rule_presentation_and_media_layers():
    payload = _payload(
        game_rule_profile_version_id="rule-version-1",
        maps=[
            {
                "slot": "Both",
                "description": "草地河流",
                "factor_level": "水平",
                "cells": [None] * 9,
                "surface": {"type": "grass", "seed": 37, "version": 1},
                "divider": {"type": "river", "orientation": "horizontal"},
            }
        ],
    )
    data = validate_map_group_payload(payload, {}, 1, rule_profile=_rule())
    data["troop_profile_version_id"] = "troop-version"
    base = map_group_content_hash(data)

    changed_rule = dict(data, game_rule_profile_version_id="rule-version-2")
    assert map_group_content_hash(changed_rule) != base
    changed_presentation = dict(
        data,
        presentation={**data["presentation"], "playbackSpeed": 2},
    )
    assert map_group_content_hash(changed_presentation) != base
    changed_seed = dict(
        data,
        maps=[{**data["maps"][0], "surface": {"type": "grass", "seed": 38, "version": 1}}],
    )
    assert map_group_content_hash(changed_seed) != base
    changed_divider = dict(
        data,
        maps=[
            {
                **data["maps"][0],
                "divider": {"type": "river", "orientation": "vertical"},
            }
        ],
    )
    assert map_group_content_hash(changed_divider) != base


def test_map_group_rule_payload_contains_direct_rule_fields():
    legacy = MapGroupVersion(
        game_rule_profile_version_id=None,
        max_selection_cells=2,
    )
    legacy_payload = map_group_rule_payload(legacy)
    assert legacy_payload["selectionMode"] == "discrete"
    assert legacy_payload["selectionLimit"] == 2
    assert legacy_payload["weightMode"] is None
    assert legacy_payload["logisticsMode"] == "off"

    profile = GameRuleProfile(id="rule-profile-1", name="规则方案")
    rule = GameRuleProfileVersion(
        id="rule-version-1",
        game_rule_profile_id="rule-profile-1",
        version=2,
        status="published",
        selection_mode="continuous",
        selection_limit=3,
        weight_mode="equal",
        logistics_mode="dynamic6",
        logistics_constant=8,
        game_rule_profile=profile,
    )
    bound = MapGroupVersion(
        game_rule_profile_version_id="rule-version-1",
        game_rule_profile_version=rule,
        max_selection_cells=None,
    )
    bound_payload = map_group_rule_payload(bound)
    assert bound_payload["selectionMode"] == "continuous"
    assert bound_payload["selectionLimit"] == 3
    assert bound_payload["weightMode"] == "equal"
    assert bound_payload["logisticsMode"] == "dynamic6"
    assert bound_payload["logisticsConstant"] == 8
    assert bound_payload["versionId"] == "rule-version-1"
