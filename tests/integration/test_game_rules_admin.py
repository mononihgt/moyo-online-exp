import io
import uuid

import pytest
from PIL import Image

from conftest import (
    ApiClient,
    create_instruction,
    create_questionnaire,
    create_room,
    create_troop_profile,
)


def _payment() -> dict:
    return {
        "basePayCents": 4500,
        "performanceRateCents": 1,
        "performanceFloorCents": 0,
        "performanceCapCents": 2000,
        "showupPayCents": 1000,
        "scalePayCents": 0,
    }


def _create_rule(admin: ApiClient, payload: dict) -> dict:
    return admin.json("POST", "/admin/api/game-rule-profiles", json=payload)[
        "gameRuleProfile"
    ]


def _publish_rule(admin: ApiClient, version_id: str) -> dict:
    return admin.json(
        "POST", f"/admin/api/game-rule-profiles/{version_id}/publish"
    )["gameRuleProfile"]


def _map_group_payload(
    troop_version_id: str,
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
                "description": "连续草地",
                "factorLevel": "标准",
                "cells": [None] * total,
            }
        ]
    payload = {
        "mode": "both",
        "factors": {"river": "horizontal"},
        "rows": rows,
        "cols": cols,
        "spawns": {"A": 0, "B": total - 1},
        "troopProfileVersionId": troop_version_id,
        "practiceTrials": 1,
        "formalTrials": 2,
        "practiceTurnCap": 22,
        "practiceTurnSeconds": 60,
        "formalTurnCap": 22,
        "formalTurnSeconds": 25,
        "restSeconds": 1,
        "randomizeFormal": True,
        "payment": _payment(),
        "maps": maps,
    }
    payload.update(overrides)
    return payload


def _create_map_group(
    admin: ApiClient, payload: dict, *, publish: bool = True
) -> dict:
    created = admin.json("POST", "/admin/api/map-groups", json=payload)["mapGroup"]
    if publish:
        created = admin.json(
            "POST", f"/admin/api/map-groups/{created['id']}/publish"
        )["mapGroup"]
    return created


def _upload(admin: ApiClient, data: bytes, *, filename: str, kind: str, content_type: str = "image/png"):
    return admin.request(
        "POST",
        "/admin/api/media",
        files={"file": (filename, data, content_type)},
        data={"kind": kind},
    )


def _rgba_png(size: tuple[int, int], *, transparent: bool = True) -> bytes:
    image = Image.new("RGBA", size, (30, 120, 60, 255))
    if transparent:
        image.putpixel((0, 0), (0, 0, 0, 0))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _palette_png(size: tuple[int, int]) -> bytes:
    image = Image.new("P", size, 1)
    image.putpalette([0, 0, 0, 40, 160, 70] + [0] * 762)
    image.putpixel((0, 0), 0)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", transparency=0)
    return buffer.getvalue()


def _jpeg_bytes(size: tuple[int, int]) -> bytes:
    image = Image.new("RGB", size, (30, 120, 60))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG")
    return buffer.getvalue()


@pytest.mark.integration
def test_game_rule_profile_versions_and_references(server):
    admin = ApiClient(server.base_url).login_admin()
    name = f"连续规则-{uuid.uuid4().hex[:8]}"

    first = _create_rule(
        admin,
        {
            "name": name,
            "selectionMode": "continuous",
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
    )
    assert first["selectionMode"] == "continuous"
    assert first["selectionLimit"] == 3
    assert first["weightMode"] == "player"
    assert first["logisticsMode"] == "dynamic6"
    assert first["logisticsConstant"] == 6
    assert first["status"] == "draft"

    unlimited = _create_rule(
        admin,
        {
            "name": f"不限规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": None,
            "weightMode": "equal",
            "logisticsMode": "off",
        },
    )
    assert unlimited["selectionLimit"] is None

    invalid_missing_weight = admin.request(
        "POST",
        "/admin/api/game-rule-profiles",
        json={
            "name": f"缺少权重-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "logisticsMode": "off",
        },
    )
    assert invalid_missing_weight.status_code == 400
    assert "连续模式必须选择权重方式" in invalid_missing_weight.json()["detail"]

    invalid_discrete_weight = admin.request(
        "POST",
        "/admin/api/game-rule-profiles",
        json={
            "name": f"离散权重-{uuid.uuid4().hex[:8]}",
            "selectionMode": "discrete",
            "weightMode": "player",
            "logisticsMode": "off",
        },
    )
    assert invalid_discrete_weight.status_code == 400
    assert "离散模式不能设置权重方式" in invalid_discrete_weight.json()["detail"]

    set_unlimited = admin.json(
        "PATCH",
        f"/admin/api/game-rule-profiles/{first['versionId']}",
        json={"selectionLimit": None},
    )["gameRuleProfile"]
    assert set_unlimited["selectionLimit"] is None

    invalid_patch = admin.request(
        "PATCH",
        f"/admin/api/game-rule-profiles/{first['versionId']}",
        json={"selectionMode": "discrete"},
    )
    assert invalid_patch.status_code == 400
    assert "离散模式不能设置权重方式" in invalid_patch.json()["detail"]

    discrete = admin.json(
        "PATCH",
        f"/admin/api/game-rule-profiles/{first['versionId']}",
        json={"selectionMode": "discrete", "weightMode": None, "selectionLimit": None},
    )["gameRuleProfile"]
    assert discrete["selectionMode"] == "discrete"
    assert discrete["weightMode"] is None

    continuous = admin.json(
        "PATCH",
        f"/admin/api/game-rule-profiles/{first['versionId']}",
        json={
            "selectionMode": "continuous",
            "weightMode": "equal",
            "selectionLimit": 2,
            "logisticsMode": "off",
        },
    )["gameRuleProfile"]
    assert continuous["selectionLimit"] == 2
    assert continuous["weightMode"] == "equal"

    published_first = _publish_rule(admin, first["versionId"])
    assert published_first["status"] == "published"
    conflict = admin.request(
        "PATCH",
        f"/admin/api/game-rule-profiles/{first['versionId']}",
        json={"selectionLimit": 4},
    )
    assert conflict.status_code == 409

    second = _create_rule(
        admin,
        {
            "name": name,
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
    )
    assert second["version"] == 2
    admin.json(
        "PATCH", f"/admin/api/game-rule-profiles/{second['versionId']}",
        json={"logisticsConstant": 8},
    )
    published_second = _publish_rule(admin, second["versionId"])
    assert published_second["logisticsConstant"] == 8

    detail_first = admin.json(
        "GET", f"/admin/api/game-rule-profiles/{first['versionId']}"
    )["gameRuleProfile"]
    assert detail_first["status"] == "archived"

    profiles = admin.json("GET", "/admin/api/game-rule-profiles")["profiles"]
    profile = next(item for item in profiles if item["name"] == name)
    assert [version["version"] for version in profile["versions"]] == [2, 1]
    assert [version["status"] for version in profile["versions"]] == [
        "published",
        "archived",
    ]

    copy_name = f"复制规则-{uuid.uuid4().hex[:8]}"
    copied = admin.json(
        "POST",
        f"/admin/api/game-rule-profiles/{published_second['versionId']}/copy",
        json={"name": copy_name},
    )["gameRuleProfile"]
    assert copied["status"] == "draft"
    assert copied["selectionMode"] == "continuous"
    assert copied["selectionLimit"] == 3
    assert copied["weightMode"] == "player"
    assert copied["logisticsMode"] == "dynamic6"
    assert copied["logisticsConstant"] == 8

    duplicate_copy = admin.request(
        "POST",
        f"/admin/api/game-rule-profiles/{published_second['versionId']}/copy",
        json={"name": copy_name},
    )
    assert duplicate_copy.status_code == 400

    admin.json("DELETE", f"/admin/api/game-rule-profiles/{copied['versionId']}")
    profiles = admin.json("GET", "/admin/api/game-rule-profiles")["profiles"]
    assert all(item["name"] != copy_name for item in profiles)

    troop = create_troop_profile(admin)
    map_group = _create_map_group(
        admin,
        _map_group_payload(
            troop["id"], gameRuleProfileVersionId=published_second["versionId"]
        ),
    )
    detail_with_reference = admin.json(
        "GET", f"/admin/api/game-rule-profiles/{published_second['versionId']}"
    )["gameRuleProfile"]
    assert detail_with_reference["referencedMapGroups"] == [
        {
            "id": map_group["id"],
            "versionId": map_group["id"],
            "name": map_group["name"],
            "version": map_group["version"],
            "status": "published",
        }
    ]
    assert admin.request(
        "DELETE",
        f"/admin/api/game-rule-profiles/{published_second['versionId']}",
    ).status_code == 409

    admin.close()


@pytest.mark.integration
def test_map_group_game_rule_presentation_and_layers(server):
    admin = ApiClient(server.base_url).login_admin()
    troop = create_troop_profile(admin)
    rule = _create_rule(
        admin,
        {
            "name": f"地图规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
    )
    _publish_rule(admin, rule["versionId"])
    draft_rule = _create_rule(
        admin,
        {
            "name": f"草稿规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "equal",
            "logisticsMode": "off",
        },
    )

    palette_response = _upload(
        admin,
        _palette_png((10, 6)),
        filename="palette.png",
        kind="map-divider",
    )
    assert palette_response.status_code == 200, palette_response.text
    palette_asset = palette_response.json()["asset"]
    assert palette_asset["contentType"] == "image/png"
    stored = admin.request("GET", f"/media/{palette_asset['id']}")
    assert stored.status_code == 200
    with Image.open(io.BytesIO(stored.content)) as image:
        assert image.format == "PNG"
        assert image.mode == "P"
        assert "transparency" in image.info
        assert image.convert("RGBA").getchannel("A").getextrema()[0] == 0

    rgba_response = _upload(
        admin,
        _rgba_png((8, 6)),
        filename="rgba.png",
        kind="map",
    )
    assert rgba_response.status_code == 200, rgba_response.text
    rgba_asset = rgba_response.json()["asset"]

    opaque = _upload(
        admin,
        _rgba_png((10, 6), transparent=False),
        filename="opaque.png",
        kind="map-divider",
    )
    assert opaque.status_code == 400
    assert opaque.json()["detail"] == "分割图必须包含透明区域"
    jpeg = _upload(
        admin,
        _jpeg_bytes((10, 6)),
        filename="layer.jpg",
        kind="map-divider",
        content_type="image/jpeg",
    )
    assert jpeg.status_code == 400
    assert jpeg.json()["detail"] == "分割图必须是单帧 PNG"

    conflict_limit = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            gameRuleProfileVersionId=rule["versionId"],
            maxSelectionCells=2,
        ),
    )
    assert conflict_limit.status_code == 400
    assert "不能同时设置每回合选择上限" in conflict_limit.json()["detail"]

    draft_binding = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            gameRuleProfileVersionId=draft_rule["versionId"],
        ),
    )
    assert draft_binding.status_code == 400
    assert "尚未发布" in draft_binding.json()["detail"]

    missing_binding = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            gameRuleProfileVersionId=str(uuid.uuid4()),
        ),
    )
    assert missing_binding.status_code == 400
    assert "游戏规则方案版本不存在" in missing_binding.json()["detail"]

    grass_maps = [
        {
            "slot": "Both",
            "description": "草地河流",
            "factorLevel": "水平",
            "cells": [None] * 9,
            "surface": {"type": "grass", "seed": 4242, "version": 1},
            "divider": {"type": "river", "orientation": "horizontal"},
        }
    ]
    grass_group = _create_map_group(
        admin,
        _map_group_payload(
            troop["id"],
            gameRuleProfileVersionId=rule["versionId"],
            maps=grass_maps,
        ),
        publish=False,
    )
    assert grass_group["maxSelectionCells"] is None
    assert grass_group["gameRuleProfile"]["versionId"] == rule["versionId"]
    assert grass_group["gameRuleProfile"]["selectionMode"] == "continuous"
    assert grass_group["gameRuleProfile"]["selectionLimit"] == 3
    assert grass_group["gameRuleProfile"]["weightMode"] == "player"
    assert grass_group["gameRuleProfile"]["logisticsMode"] == "dynamic6"
    assert grass_group["presentation"] == {
        "selection": {"type": "segments", "version": 1},
        "combat": {"type": "fire", "version": 1},
        "loss": {"type": "grain", "version": 1},
        "playbackSpeed": 0.5,
    }
    assert grass_group["maps"][0]["surface"] == {
        "type": "grass",
        "seed": 4242,
        "version": 1,
    }
    assert grass_group["maps"][0]["divider"] == {
        "type": "river",
        "direction": "horizontal",
        "assetId": None,
    }

    preserved = admin.json(
        "PATCH",
        f"/admin/api/map-groups/{grass_group['id']}",
        json={
            "maps": [
                {
                    "slot": "Both",
                    "description": "草地河流",
                    "factorLevel": "水平",
                    "cells": [None] * 9,
                    "colors": ["#112233"] + [None] * 8,
                    "divider": {"type": "river", "orientation": "horizontal"},
                }
            ]
        },
    )["mapGroup"]
    assert preserved["maps"][0]["surface"] == {
        "type": "grass",
        "seed": 4242,
        "version": 1,
    }

    copied = admin.json(
        "POST", f"/admin/api/map-groups/{grass_group['id']}/copy"
    )["mapGroup"]
    assert copied["status"] == "draft"
    assert copied["maps"][0]["surface"] == {
        "type": "grass",
        "seed": 4242,
        "version": 1,
    }
    assert copied["gameRuleProfile"]["versionId"] == rule["versionId"]
    assert copied["presentation"] == grass_group["presentation"]
    admin.json("DELETE", f"/admin/api/map-groups/{copied['id']}")

    published_grass = admin.json(
        "POST", f"/admin/api/map-groups/{grass_group['id']}/publish"
    )["mapGroup"]
    assert published_grass["status"] == "published"

    image_maps = [
        {
            "slot": "Both",
            "description": "透明图层",
            "factorLevel": "水平",
            "cells": [None] * 15,
            "divider": {"type": "image", "assetId": rgba_asset["id"]},
        }
    ]
    wrong_ratio = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            rows=3,
            cols=5,
            gameRuleProfileVersionId=rule["versionId"],
            maps=image_maps,
        ),
    )
    assert wrong_ratio.status_code == 400
    assert "宽高比必须为 5:3" in wrong_ratio.json()["detail"]

    missing_layer = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            rows=3,
            cols=5,
            gameRuleProfileVersionId=rule["versionId"],
            maps=[
                {
                    **image_maps[0],
                    "divider": {"type": "image", "assetId": str(uuid.uuid4())},
                }
            ],
        ),
    )
    assert missing_layer.status_code == 400
    assert "引用的图片资源不存在" in missing_layer.json()["detail"]

    image_maps[0]["divider"] = {"type": "image", "assetId": palette_asset["id"]}
    image_group = _create_map_group(
        admin,
        _map_group_payload(
            troop["id"],
            rows=3,
            cols=5,
            gameRuleProfileVersionId=rule["versionId"],
            maps=image_maps,
        ),
        publish=False,
    )
    assert image_group["maps"][0]["divider"] == {
        "type": "image",
        "direction": None,
        "assetId": palette_asset["id"],
    }
    published_image = admin.json(
        "POST", f"/admin/api/map-groups/{image_group['id']}/publish"
    )["mapGroup"]
    assert published_image["maps"][0]["divider"] == {
        "type": "image",
        "direction": None,
        "assetId": palette_asset["id"],
    }

    instruction_a = create_instruction(admin, published_grass["id"], 1, "# 玩家一", 0)
    instruction_b = create_instruction(admin, published_grass["id"], 2, "# 玩家二", 0)
    questionnaire = create_questionnaire(admin)
    room = create_room(
        admin,
        published_grass["id"],
        instruction_a["id"],
        instruction_b["id"],
        questionnaire["id"],
        starts_in_seconds=600,
        label="规则房间",
    )
    detail = admin.json("GET", f"/admin/api/rooms/{room['id']}")
    summary = detail["room"]
    assert summary["mapGroup"]["gameRuleProfile"]["selectionMode"] == "continuous"
    assert summary["mapGroup"]["gameRuleProfile"]["selectionLimit"] == 3
    assert summary["mapGroup"]["gameRuleProfile"]["weightMode"] == "player"
    assert summary["mapGroup"]["gameRuleProfile"]["logisticsMode"] == "dynamic6"
    assert summary["mapGroup"]["presentation"]["selection"]["type"] == "segments"
    assert summary["mapGroup"]["maps"][0]["surface"] == {
        "type": "grass",
        "seed": 4242,
        "version": 1,
    }
    assert summary["mapGroup"]["maps"][0]["divider"] == {
        "type": "river",
        "direction": "horizontal",
        "assetId": None,
    }

    archived_rule = _create_rule(
        admin,
        {
            "name": rule["name"],
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
    )
    _publish_rule(admin, archived_rule["versionId"])
    archived_binding = admin.request(
        "POST",
        "/admin/api/map-groups",
        json=_map_group_payload(
            troop["id"],
            gameRuleProfileVersionId=rule["versionId"],
        ),
    )
    assert archived_binding.status_code == 400
    assert "已归档" in archived_binding.json()["detail"]

    admin.close()


@pytest.mark.integration
def test_legacy_map_group_serializes_legacy_rule_and_animation(server):
    admin = ApiClient(server.base_url).login_admin()
    troop = create_troop_profile(admin)
    map_group = _create_map_group(
        admin,
        _map_group_payload(
            troop["id"],
            maxSelectionCells=2,
        ),
    )
    assert map_group["maxSelectionCells"] == 2
    assert map_group["gameRuleProfile"]["selectionMode"] == "discrete"
    assert map_group["gameRuleProfile"]["selectionLimit"] == 2
    assert map_group["gameRuleProfile"]["weightMode"] is None
    assert map_group["gameRuleProfile"]["logisticsMode"] == "off"
    assert map_group["gameRuleProfile"]["versionId"] is None
    assert map_group["presentation"] == {
        "selection": {"type": "cells", "version": 1},
        "combat": {"type": "red_border", "version": 1},
        "loss": {"type": "none", "version": 1},
        "playbackSpeed": 1,
    }
    assert map_group["maps"][0]["surface"] == {
        "type": "cells",
        "seed": None,
        "version": None,
    }
    assert map_group["maps"][0]["divider"] == {
        "type": "none",
        "direction": None,
        "assetId": None,
    }

    draft = _create_map_group(
        admin,
        _map_group_payload(troop["id"], maxSelectionCells=2),
        publish=False,
    )
    cleared = admin.json(
        "PATCH",
        f"/admin/api/map-groups/{draft['id']}",
        json={"maxSelectionCells": None},
    )["mapGroup"]
    assert cleared["maxSelectionCells"] is None
    assert cleared["gameRuleProfile"]["selectionLimit"] is None
    invalid = admin.request(
        "PATCH",
        f"/admin/api/map-groups/{draft['id']}",
        json={"maxSelectionCells": 10},
    )
    assert invalid.status_code == 400
    assert "每回合可选集合区上限" in invalid.json()["detail"]
    admin.close()
