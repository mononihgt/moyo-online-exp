from typing import Any

SELECTION_MODE_DISCRETE = "discrete"
SELECTION_MODE_CONTINUOUS = "continuous"
SELECTION_MODES = (SELECTION_MODE_DISCRETE, SELECTION_MODE_CONTINUOUS)

WEIGHT_MODE_PLAYER = "player"
WEIGHT_MODE_EQUAL = "equal"
WEIGHT_MODES = (WEIGHT_MODE_PLAYER, WEIGHT_MODE_EQUAL)

LOGISTICS_MODE_OFF = "off"
LOGISTICS_MODE_DYNAMIC6 = "dynamic6"
LOGISTICS_MODES = (LOGISTICS_MODE_OFF, LOGISTICS_MODE_DYNAMIC6)

SELECTION_EFFECT_CELLS = "cells"
SELECTION_EFFECT_SEGMENTS = "segments"
SELECTION_EFFECT_TYPES = (SELECTION_EFFECT_CELLS, SELECTION_EFFECT_SEGMENTS)

COMBAT_EFFECT_RED_BORDER = "red_border"
COMBAT_EFFECT_FIRE = "fire"
COMBAT_EFFECT_TYPES = (COMBAT_EFFECT_RED_BORDER, COMBAT_EFFECT_FIRE)

LOSS_EFFECT_NONE = "none"
LOSS_EFFECT_GRAIN = "grain"
LOSS_EFFECT_TYPES = (LOSS_EFFECT_NONE, LOSS_EFFECT_GRAIN)

PRESENTATION_VERSION = 1
PLAYBACK_SPEEDS = (0.5, 1, 2)
DEFAULT_PLAYBACK_SPEED = 0.5

LEGACY_RED_BORDER_COMBAT_MS = 1000
COMBAT_FIRE_FADE_IN_MS = 100
COMBAT_FIRE_HOLD_MS = 1000
COMBAT_FIRE_FADE_OUT_MS = 400
COMBAT_FIRE_MS = (
    COMBAT_FIRE_FADE_IN_MS + COMBAT_FIRE_HOLD_MS + COMBAT_FIRE_FADE_OUT_MS
)
POST_WAR_HOLD_MS = 900
LOSS_BASE_MS = 1700


def legacy_presentation(selection_mode: str = SELECTION_MODE_DISCRETE) -> dict:
    return {
        "selection": {
            "type": (
                SELECTION_EFFECT_SEGMENTS
                if selection_mode == SELECTION_MODE_CONTINUOUS
                else SELECTION_EFFECT_CELLS
            ),
            "version": PRESENTATION_VERSION,
        },
        "combat": {"type": COMBAT_EFFECT_RED_BORDER, "version": PRESENTATION_VERSION},
        "loss": {"type": LOSS_EFFECT_NONE, "version": PRESENTATION_VERSION},
        "playbackSpeed": 1,
    }


def default_presentation(
    selection_mode: str,
    logistics_mode: str,
    *,
    legacy: bool = False,
) -> dict:
    if legacy:
        return legacy_presentation(selection_mode)
    return {
        "selection": {
            "type": (
                SELECTION_EFFECT_SEGMENTS
                if selection_mode == SELECTION_MODE_CONTINUOUS
                else SELECTION_EFFECT_CELLS
            ),
            "version": PRESENTATION_VERSION,
        },
        "combat": {"type": COMBAT_EFFECT_FIRE, "version": PRESENTATION_VERSION},
        "loss": {
            "type": (
                LOSS_EFFECT_GRAIN
                if logistics_mode == LOGISTICS_MODE_DYNAMIC6
                else LOSS_EFFECT_NONE
            ),
            "version": PRESENTATION_VERSION,
        },
        "playbackSpeed": DEFAULT_PLAYBACK_SPEED,
    }


def validate_presentation(
    value: Any,
    selection_mode: str,
    logistics_mode: str,
    *,
    allow_legacy: bool = False,
) -> dict:
    if not isinstance(value, dict):
        raise ValueError("动画配置必须是对象")
    if set(value) != {"selection", "combat", "loss", "playbackSpeed"}:
        raise ValueError("动画配置必须包含 selection、combat、loss 和 playbackSpeed")
    selection = value.get("selection")
    combat = value.get("combat")
    loss = value.get("loss")
    if not isinstance(selection, dict) or set(selection) != {"type", "version"}:
        raise ValueError("选择效果配置无效")
    if not isinstance(combat, dict) or set(combat) != {"type", "version"}:
        raise ValueError("交战效果配置无效")
    if not isinstance(loss, dict) or set(loss) != {"type", "version"}:
        raise ValueError("耗损效果配置无效")
    if selection.get("version") != PRESENTATION_VERSION:
        raise ValueError("选择效果版本不受支持")
    if combat.get("version") != PRESENTATION_VERSION:
        raise ValueError("交战效果版本不受支持")
    if loss.get("version") != PRESENTATION_VERSION:
        raise ValueError("耗损效果版本不受支持")
    expected_selection = (
        SELECTION_EFFECT_SEGMENTS
        if selection_mode == SELECTION_MODE_CONTINUOUS
        else SELECTION_EFFECT_CELLS
    )
    if selection.get("type") != expected_selection:
        raise ValueError("选择效果类型与游戏规则不一致")
    if combat.get("type") not in COMBAT_EFFECT_TYPES:
        raise ValueError("交战效果类型无效")
    if loss.get("type") not in LOSS_EFFECT_TYPES:
        raise ValueError("耗损效果类型无效")
    if logistics_mode == LOGISTICS_MODE_OFF:
        if loss.get("type") != LOSS_EFFECT_NONE:
            raise ValueError("关闭耗损时不能启用耗损效果")
    else:
        if loss.get("type") != LOSS_EFFECT_GRAIN:
            raise ValueError("动态耗损必须使用内置耗损效果")
        if combat.get("type") == COMBAT_EFFECT_RED_BORDER:
            raise ValueError("旧版红框动画只适用于关闭耗损的地图")
    speed = value.get("playbackSpeed")
    if isinstance(speed, bool) or not isinstance(speed, (int, float)):
        raise ValueError("播放倍率必须是数字")
    if float(speed) not in PLAYBACK_SPEEDS:
        raise ValueError("播放倍率只支持 0.5、1 或 2")
    if allow_legacy:
        return {
            "selection": {"type": selection["type"], "version": PRESENTATION_VERSION},
            "combat": {"type": combat["type"], "version": PRESENTATION_VERSION},
            "loss": {"type": loss["type"], "version": PRESENTATION_VERSION},
            "playbackSpeed": float(speed),
        }
    return {
        "selection": {"type": selection["type"], "version": PRESENTATION_VERSION},
        "combat": {"type": combat["type"], "version": PRESENTATION_VERSION},
        "loss": {"type": loss["type"], "version": PRESENTATION_VERSION},
        "playbackSpeed": float(speed),
    }


def normalize_presentation(
    value: Any,
    selection_mode: str,
    logistics_mode: str,
    *,
    legacy: bool = False,
) -> dict:
    if value is None:
        return default_presentation(selection_mode, logistics_mode, legacy=legacy)
    if not isinstance(value, dict):
        raise ValueError("动画配置必须是对象")
    if (
        "playbackSpeed" not in value
        and isinstance(value.get("combat"), dict)
        and value["combat"].get("type") == COMBAT_EFFECT_RED_BORDER
    ):
        return legacy_presentation(selection_mode)
    return validate_presentation(
        value, selection_mode, logistics_mode, allow_legacy=legacy
    )


def result_timing(
    presentation: dict,
    *,
    has_combat: bool,
    has_loss: bool,
    forced: bool = False,
) -> tuple[int, dict]:
    if forced:
        return 0, {"combatMs": 0, "holdMs": 0, "lossMs": 0}
    combat_type = presentation["combat"]["type"]
    loss_type = presentation["loss"]["type"]
    if combat_type == COMBAT_EFFECT_RED_BORDER:
        combat_ms = LEGACY_RED_BORDER_COMBAT_MS if has_combat else 0
        return combat_ms, {"combatMs": combat_ms, "holdMs": 0, "lossMs": 0}
    combat_ms = COMBAT_FIRE_MS if has_combat else 0
    hold_ms = POST_WAR_HOLD_MS
    loss_ms = 0
    if has_loss and loss_type == LOSS_EFFECT_GRAIN:
        loss_ms = int(round(LOSS_BASE_MS / float(presentation["playbackSpeed"])))
    total = combat_ms + hold_ms + loss_ms
    return total, {"combatMs": combat_ms, "holdMs": hold_ms, "lossMs": loss_ms}
