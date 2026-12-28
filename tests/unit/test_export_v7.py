from datetime import datetime

from app.constants import SCHEMA_VERSION
from app.models import Room, Turn
from app.services.export import (
    _map_asset_ids,
    _normalize_map_group_payload,
    _pending_turn_payload,
    _turn_payload,
    room_export_names,
)

ASSET_A = "11111111-1111-4111-8111-111111111111"
ASSET_B = "22222222-2222-4222-8222-222222222222"
BOARD = {"rows": 2, "cols": 2, "owners": [1, 0, 0, 2], "soldiers": [10, 0, 0, 10]}


def test_room_export_names_use_beijing_time_snapshot_and_creation_order():
    rooms = [
        Room(
            id=str(index), internal_label=label, starts_at=datetime(2026, 12, 21, 16, 10, index),
            created_at=datetime(2026, 12, 20, 0, index),
            archive_snapshot_json={"mapGroup": {"maps": [
                {"slot": "B", "factorLevel": "纵向河流"},
                {"slot": "A", "factorLevel": "纵向河流"},
            ]}},
        )
        for index, label in enumerate(["01", "01", "01_02", " 甲 / 乙 ", "甲" * 200])
    ]
    names = room_export_names(rooms[::-1])
    assert names["0"] == "纵向河流_20261222_0010_01"
    assert names["1"] == names["0"] + "_02"
    assert len(set(names.values())) == len(rooms)
    assert names["3"] == "纵向河流_20261222_0010_甲_乙"
    assert len((names["4"] + ".json").encode()) <= 255
    rooms[0].archive_snapshot_json["mapGroup"]["maps"][0]["factorLevel"] = "横向河流"
    assert room_export_names(rooms)["0"] == "纵向河流+横向河流_20261222_0010_01"


def make_turn(**overrides):
    data = {
        "round": 1,
        "selections_json": {"player1": [2, 0], "player2": [3]},
        "selection_sources_json": {"player1": "manual", "player2": "manual"},
        "auto_selected_json": {"player1": False, "player2": False},
        "pre_combat_policy_json": {"player1": [1, 2, 3, 4], "player2": [4, 3, 2, 1]},
        "movements_json": {"player1": [{"from": 0, "to": 1, "soldiers": 5}], "player2": []},
        "policy_json": {"player1": [0, 5, 0, 0], "player2": [0, 0, 0, 6]},
        "war_json": {"location": [1]},
        "losses_json": {"player1": [1], "player2": [2]},
        "logistics_json": {"player1": 1, "player2": 0},
        "num_of_war": 1,
        "turn_seed": "0123456789abcdef",
        "board_json": BOARD,
        "forced": False,
        "created_at": datetime(2026, 10, 20, 6, 18, 0),
        "resolution_details_json": {
            "segments": {
                "player1": [
                    {"start": 0, "end": 2, "weight": 70},
                    {"start": 1, "end": 3, "weight": 30},
                ],
                "player2": [{"start": 3, "end": 3, "weight": 1}],
            },
            "normalizedWeights": {"player1": [0.7, 0.3], "player2": [1.0]},
            "solverStatus": {"player1": "optimal", "player2": "fallback"},
            "roundingDelta": {
                "player1": [{"source": 0, "delta": 1}],
                "player2": [],
            },
            "postCombatBoard": {
                "rows": 2,
                "cols": 2,
                "owners": [1, 1, 0, 2],
                "soldiers": [0, 4, 0, 5],
            },
            "logisticsCenters": {
                "player1": {"preMarch": 0, "postCombat": 0},
                "player2": {"preMarch": 3, "postCombat": 3},
            },
            "logisticsByCell": {
                "player1": [0, 1, 0, 0],
                "player2": [0, 0, 0, 0],
            },
            "resultDisplayMs": 5800,
        },
    }
    data.update(overrides)
    return Turn(**data)


def test_schema_version_is_seven():
    assert SCHEMA_VERSION == 7


def test_turn_payload_merges_camel_case_resolution_details():
    payload = _turn_payload(
        make_turn(),
        {1: "2026-10-20T06:17:42Z", 2: "2026-10-20T06:17:55Z"},
    )
    assert payload["selections"] == {"player1": [0, 2], "player2": [3]}
    assert payload["segments"]["player1"][0] == {"start": 0, "end": 2, "weight": 70}
    assert payload["normalizedWeights"]["player1"] == [0.7, 0.3]
    assert payload["solverStatus"] == {"player1": "optimal", "player2": "fallback"}
    assert payload["roundingDelta"]["player1"] == [{"source": 0, "delta": 1}]
    assert payload["postCombatBoard"]["soldiers"] == [0, 4, 0, 5]
    assert payload["logisticsCenters"]["player1"] == {"preMarch": 0, "postCombat": 0}
    assert payload["logisticsByCell"]["player1"] == [0, 1, 0, 0]
    assert payload["resultDisplayMs"] == 5800
    assert payload["submittedAt"]["player1"] == "2026-10-20T06:17:42Z"
    assert payload["recordedAt"] == "2026-10-20T06:18:00Z"


def test_turn_payload_keeps_historical_missing_details_null():
    payload = _turn_payload(make_turn(round=2, resolution_details_json=None))
    assert payload["segments"] == {"player1": None, "player2": None}
    assert payload["normalizedWeights"] == {"player1": None, "player2": None}
    assert payload["solverStatus"] == {"player1": None, "player2": None}
    assert payload["roundingDelta"] == {"player1": None, "player2": None}
    assert payload["logisticsCenters"] == {"player1": None, "player2": None}
    assert payload["logisticsByCell"] == {"player1": None, "player2": None}
    assert payload["postCombatBoard"] is None
    assert payload["resultDisplayMs"] is None


def test_turn_payload_round_zero_and_discrete_details_have_empty_segments():
    round_zero = _turn_payload(
        make_turn(
            round=0,
            selections_json={"player1": [], "player2": []},
            selection_sources_json={"player1": None, "player2": None},
            resolution_details_json=None,
        )
    )
    assert round_zero["segments"] == {"player1": [], "player2": []}
    assert round_zero["normalizedWeights"] == {"player1": [], "player2": []}
    assert round_zero["resultDisplayMs"] == 0

    discrete = _turn_payload(
        make_turn(
            resolution_details_json={
                "segments": {"player1": [], "player2": []},
                "normalizedWeights": {"player1": [], "player2": []},
                "solverStatus": {"player1": None, "player2": None},
                "roundingDelta": {"player1": [], "player2": []},
                "postCombatBoard": None,
                "logisticsCenters": {
                    "player1": {"preMarch": 0, "postCombat": 0},
                    "player2": {"preMarch": 3, "postCombat": 3},
                },
                "logisticsByCell": {
                    "player1": [0, 0, 0, 0],
                    "player2": [0, 0, 0, 0],
                },
                "resultDisplayMs": 0,
            }
        )
    )
    assert discrete["segments"] == {"player1": [], "player2": []}
    assert discrete["normalizedWeights"] == {"player1": [], "player2": []}
    assert discrete["resultDisplayMs"] == 0


def test_normalize_map_group_legacy_defaults():
    normalized = _normalize_map_group_payload(
        {
            "maxSelectionCells": 3,
            "maps": [{"slot": "Both", "cells": [None, None, None, None]}],
        }
    )
    profile = normalized["gameRuleProfile"]
    assert profile["selectionMode"] == "discrete"
    assert profile["selectionLimit"] == 3
    assert profile["weightMode"] is None
    assert profile["logisticsMode"] == "off"
    assert profile["versionId"] is None
    assert normalized["presentation"] == {
        "selection": {"type": "cells", "version": 1},
        "combat": {"type": "red_border", "version": 1},
        "loss": {"type": "none", "version": 1},
        "playbackSpeed": 1,
    }
    assert normalized["maps"][0]["surface"] == {"type": "cells"}
    assert normalized["maps"][0]["divider"] == {"type": "none"}


def test_normalize_map_group_keeps_v7_fields_directly():
    original = {
        "gameRuleProfile": {
            "profileId": "profile-1",
            "versionId": "profile-version-1",
            "name": "连续",
            "version": 2,
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
        "presentation": {
            "selection": {"type": "segments", "version": 1},
            "combat": {"type": "fire", "version": 1},
            "loss": {"type": "grain", "version": 1},
            "playbackSpeed": 0.5,
        },
        "maps": [
            {
                "slot": "Both",
                "cells": [None, None, None, None],
                "surface": {"type": "grass", "seed": "seed-1", "version": 1},
                "divider": {"type": "river", "orientation": "horizontal"},
            }
        ],
    }
    normalized = _normalize_map_group_payload(original)
    assert normalized["gameRuleProfile"]["selectionMode"] == "continuous"
    assert normalized["gameRuleProfile"]["selectionLimit"] == 3
    assert normalized["gameRuleProfile"]["weightMode"] == "player"
    assert normalized["gameRuleProfile"]["logisticsMode"] == "dynamic6"
    assert "rules" not in normalized["gameRuleProfile"]
    assert normalized["presentation"]["combat"]["type"] == "fire"
    assert normalized["maps"][0]["surface"]["type"] == "grass"
    assert normalized["maps"][0]["divider"] == {
        "type": "river",
        "orientation": "horizontal",
    }


def test_map_asset_ids_include_divider_image():
    ids = _map_asset_ids(
        {
            "cells": [ASSET_A, None, None, None],
            "surface": {"type": "cells"},
            "divider": {"type": "image", "assetId": ASSET_B},
        }
    )
    assert ids == {ASSET_A, ASSET_B}


def test_pending_turn_payload_reads_runtime_state_without_participant_ids():
    room = Room(
        runtime_state={
            "phase": "turn",
            "trial_index": 1,
            "round": 3,
            "board": BOARD,
            "turn_deadline": "2026-10-20T06:20:00Z",
            "submissions": {
                "1": {
                    "cells": [2, 0],
                    "source": "manual",
                    "segments": [
                        {"start": 0, "end": 2, "weight": 70},
                        {"start": 1, "end": 3, "weight": 30},
                    ],
                    "normalizedWeights": [0.7, 0.3],
                    "at": "2026-10-20T06:19:00Z",
                },
                "2": {"cells": [3], "source": "timeout", "at": "2026-10-20T06:19:05Z"},
            },
        }
    )
    pending = _pending_turn_payload(room, 1, 2)
    assert pending["round"] == 3
    assert pending["submissions"]["player1"]["selections"] == [0, 2]
    assert pending["submissions"]["player1"]["segments"][0]["weight"] == 70
    assert pending["submissions"]["player2"]["autoSelected"] is True
    assert pending["submissions"]["player2"]["segments"] is None
    assert _pending_turn_payload(room, 1, 3) is None
