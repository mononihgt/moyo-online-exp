import json
import random
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

import pytest
import scipy

from app.game.trials import seed_from_hex, turn_seed
from conftest import (
    ApiClient,
    ServerHandle,
    WsClient,
    create_consent,
    create_instruction,
    create_questionnaire,
    create_room,
    create_troop_profile,
    fetch_all,
    fetch_one,
    reset_database,
    wait_until,
)

PAYMENT = {
    "basePayCents": 4500,
    "performanceRateCents": 1,
    "performanceFloorCents": 0,
    "performanceCapCents": 2000,
    "showupPayCents": 1000,
    "scalePayCents": 0,
}
DEFAULT_PLAYERS = (("连续甲", "13700002001"), ("连续乙", "13700002002"))


@dataclass
class ContinuousSetup:
    room: dict
    map_group: dict
    rule: dict
    rows: int
    cols: int
    spawns: dict
    troop_rows: list[dict]


@dataclass
class ContinuousGame:
    setup: ContinuousSetup
    ws_a: WsClient
    ws_b: WsClient
    participant_a: ApiClient
    participant_b: ApiClient
    role_a: int
    role_b: int
    state_a: dict
    state_b: dict
    start_a: dict
    start_b: dict
    turn_a: dict
    turn_b: dict

    @property
    def room_id(self) -> str:
        return self.setup.room["id"]


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _json_value(value):
    if isinstance(value, str):
        return json.loads(value)
    return value


def _create_rule(
    admin: ApiClient,
    *,
    selection_mode: str,
    selection_limit: int | None,
    weight_mode: str | None,
    logistics_mode: str,
) -> dict:
    created = admin.json(
        "POST",
        "/admin/api/game-rule-profiles",
        json={
            "name": f"连续规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": selection_mode,
            "selectionLimit": selection_limit,
            "weightMode": weight_mode,
            "logisticsMode": logistics_mode,
            "logisticsConstant": 7,
        },
    )["gameRuleProfile"]
    return admin.json(
        "POST", f"/admin/api/game-rule-profiles/{created['versionId']}/publish"
    )["gameRuleProfile"]


def _create_map_group(
    admin: ApiClient,
    troop_version_id: str,
    rule_version_id: str,
    *,
    rows: int,
    cols: int,
    spawns: dict,
    formal_trials: int,
    practice_turn_cap: int,
    practice_turn_seconds: int,
    formal_turn_cap: int,
    formal_turn_seconds: int,
    rest_seconds: int,
) -> dict:
    total = rows * cols
    payload = {
        "mode": "both",
        "factors": {"river": "horizontal"},
        "rows": rows,
        "cols": cols,
        "spawns": spawns,
        "troopProfileVersionId": troop_version_id,
        "gameRuleProfileVersionId": rule_version_id,
        "practiceTrials": 1,
        "formalTrials": formal_trials,
        "practiceTurnCap": practice_turn_cap,
        "practiceTurnSeconds": practice_turn_seconds,
        "formalTurnCap": formal_turn_cap,
        "formalTurnSeconds": formal_turn_seconds,
        "restSeconds": rest_seconds,
        "randomizeFormal": False,
        "payment": PAYMENT,
        "maps": [
            {
                "slot": "Both",
                "description": f"连续地图{uuid.uuid4().hex[:6]}",
                "factorLevel": "标准",
                "cells": [None] * total,
            }
        ],
    }
    created = admin.json("POST", "/admin/api/map-groups", json=payload)["mapGroup"]
    return admin.json(
        "POST", f"/admin/api/map-groups/{created['id']}/publish"
    )["mapGroup"]


class ContinuousContext:
    def __init__(self, server):
        self.server = server
        self.admin = ApiClient(server.base_url).login_admin()
        self.consent = create_consent(self.admin)
        self.questionnaire = create_questionnaire(self.admin)

    def participants(self, players=DEFAULT_PLAYERS):
        clients = []
        for name, phone in players:
            client = ApiClient(self.server.base_url).login_participant(name, phone)
            client.consent()
            clients.append(client)
        return clients

    def make_room(
        self,
        *,
        selection_limit: int | None = 3,
        weight_mode: str | None = "player",
        logistics_mode: str = "dynamic6",
        troop_rows: list[dict],
        grid: tuple[int, int],
        spawns: dict,
        practice_cap: int = 2,
        practice_seconds: int = 5,
        formal_cap: int = 1,
        formal_seconds: int = 5,
        rest_seconds: int = 1,
        reconnect_window: int = 20,
    ) -> ContinuousSetup:
        rows, cols = grid
        rule = _create_rule(
            self.admin,
            selection_mode="continuous",
            selection_limit=selection_limit,
            weight_mode=weight_mode,
            logistics_mode=logistics_mode,
        )
        profile = create_troop_profile(self.admin, troop_rows)
        map_group = _create_map_group(
            self.admin,
            profile["id"],
            rule["versionId"],
            rows=rows,
            cols=cols,
            spawns=spawns,
            formal_trials=len(troop_rows) - 1,
            practice_turn_cap=practice_cap,
            practice_turn_seconds=practice_seconds,
            formal_turn_cap=formal_cap,
            formal_turn_seconds=formal_seconds,
            rest_seconds=rest_seconds,
        )
        instruction_1 = create_instruction(
            self.admin, map_group["id"], 1, "玩家1指导语", min_seconds=0
        )
        instruction_2 = create_instruction(
            self.admin, map_group["id"], 2, "玩家2指导语", min_seconds=0
        )
        room = create_room(
            self.admin,
            map_group["id"],
            instruction_1["id"],
            instruction_2["id"],
            self.questionnaire["id"],
            starts_in_seconds=2,
            wait_window_seconds=30,
            reconnect_window_seconds=reconnect_window,
            label=f"连续房间-{uuid.uuid4().hex[:6]}",
        )
        return ContinuousSetup(
            room=room,
            map_group=map_group,
            rule=rule,
            rows=rows,
            cols=cols,
            spawns=dict(spawns),
            troop_rows=list(troop_rows),
        )


def _connect(server, participant: ApiClient):
    socket = WsClient(server, participant.cookie_value("moyo_participant"))
    state = socket.recv_until("room_state")
    return socket, state


def _wait_can_enter(*clients: ApiClient) -> None:
    wait_until(
        lambda: all(
            (client.json("GET", "/api/my-room")["room"] or {}).get("canEnter")
            for client in clients
        ),
        timeout=20,
    )


def _book(setup: ContinuousSetup, *clients: ApiClient) -> None:
    for client in clients:
        client.json("POST", f"/api/rooms/{setup.room['id']}/book")


def _open_room(server, participant_a: ApiClient, participant_b: ApiClient):
    _wait_can_enter(participant_a, participant_b)
    ws_a, _ = _connect(server, participant_a)
    ws_b, _ = _connect(server, participant_b)
    ws_a.send("enter_room")
    ws_b.send("enter_room")
    ws_a.recv_until("room_state")
    ws_b.recv_until("room_state")
    return ws_a, ws_b


def _start_instructions(ws_a: WsClient, ws_b: WsClient):
    ws_a.send("start_matching")
    ws_b.send("start_matching")
    info_a = ws_a.recv_until("instruction_state")["instruction"]
    info_b = ws_b.recv_until("instruction_state")["instruction"]
    ws_a.send("instruction_ready")
    ws_b.send("instruction_ready")
    for ws in (ws_a, ws_b):
        while True:
            message = ws.recv(timeout=20)
            if (
                message.get("type") == "instruction_state"
                and message["instruction"].get("materialsReady") is True
            ):
                break
    ws_a.send("instruction_complete")
    ws_b.send("instruction_complete")
    for ws in (ws_a, ws_b):
        while True:
            message = ws.recv(timeout=20)
            if (
                message.get("type") == "instruction_state"
                and message["instruction"]["completed"] is True
            ):
                break
    return info_a, info_b


def _start_game(
    server, setup: ContinuousSetup, participant_a: ApiClient, participant_b: ApiClient
) -> ContinuousGame:
    _book(setup, participant_a, participant_b)
    ws_a, ws_b = _open_room(server, participant_a, participant_b)
    info_a, info_b = _start_instructions(ws_a, ws_b)
    ws_a.send("enter_game")
    ws_b.send("enter_game")
    state_a = ws_a.recv_until("room_state")
    state_b = ws_b.recv_until("room_state")
    while state_a.get("status") != "playing":
        state_a = ws_a.recv_until("room_state")
    while state_b.get("status") != "playing":
        state_b = ws_b.recv_until("room_state")
    start_a = ws_a.recv_until("trial_start")
    start_b = ws_b.recv_until("trial_start")
    turn_a = ws_a.recv_until("turn")
    turn_b = ws_b.recv_until("turn")
    return ContinuousGame(
        setup=setup,
        ws_a=ws_a,
        ws_b=ws_b,
        participant_a=participant_a,
        participant_b=participant_b,
        role_a=info_a["role"],
        role_b=info_b["role"],
        state_a=state_a,
        state_b=state_b,
        start_a=start_a,
        start_b=start_b,
        turn_a=turn_a,
        turn_b=turn_b,
    )


def _send_continuous(
    ws: WsClient,
    turn: dict,
    segments: list[dict],
    tag: str,
    *,
    client_msg_id: str | None = None,
) -> str:
    message_id = client_msg_id or f"{tag}-{uuid.uuid4().hex}"
    ws.send(
        "submit_selection",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"],
        round=turn["round"],
        segments=segments,
        clientMsgId=message_id,
    )
    return message_id


def _expect_error(ws: WsClient, code: str) -> dict:
    error = ws.recv_until("error")
    assert error["code"] == code
    return error


def _round_submissions(room_id: str, trial_index: int, round_number: int) -> list[dict]:
    rows = fetch_all(
        "SELECT ts.id, ts.client_msg_id, ts.cells_json, ts.segments_json, "
        "ts.submitted_at, ts.source, rp.role "
        "FROM turn_submissions ts "
        "JOIN room_participants rp ON rp.id = ts.room_participant_id "
        "JOIN game_trials gt ON gt.id = ts.game_trial_id "
        "WHERE gt.room_id = %s AND gt.trial_index = %s AND ts.round = %s "
        "ORDER BY rp.role",
        (room_id, trial_index, round_number),
    )
    for row in rows:
        row["cells_json"] = _json_value(row["cells_json"])
        row["segments_json"] = _json_value(row["segments_json"])
    return rows


def _turns(room_id: str, trial_index: int = 0) -> list[dict]:
    rows = fetch_all(
        "SELECT t.* FROM turns t "
        "JOIN game_trials gt ON gt.id = t.game_trial_id "
        "WHERE gt.room_id = %s AND gt.trial_index = %s AND t.round > 0 "
        "ORDER BY t.round",
        (room_id, trial_index),
    )
    for row in rows:
        row["resolution_details_json"] = _json_value(row["resolution_details_json"])
        row["selections_json"] = _json_value(row["selections_json"])
        row["selection_sources_json"] = _json_value(row["selection_sources_json"])
    return rows


def _expected_display_ms(result: dict, *, has_grain: bool) -> int:
    has_combat = bool(result["warLocation"])
    has_loss = has_grain and (
        result["logistics"]["player1"] > 0 or result["logistics"]["player2"] > 0
    )
    return (1500 if has_combat else 0) + 900 + (3400 if has_loss else 0)


def test_continuous_player_submissions_restore_isolation_and_timing(server):
    context = ContinuousContext(server)
    participant_a, participant_b = context.participants()
    setup = context.make_room(
        selection_limit=3,
        weight_mode="player",
        logistics_mode="dynamic6",
        troop_rows=[
            {"soldiersA": 10, "soldiersB": 10},
            {"soldiersA": 10, "soldiersB": 10},
        ],
        grid=(7, 7),
        spawns={"A": 8, "B": 40},
        practice_cap=2,
        practice_seconds=5,
        formal_cap=1,
        formal_seconds=5,
        rest_seconds=1,
    )
    game = _start_game(server, setup, participant_a, participant_b)

    assert game.start_a["selectionMode"] == "continuous"
    assert game.start_a["selectionLimit"] == 3
    assert game.start_a["weightMode"] == "player"
    assert game.start_a["logisticsMode"] == "dynamic6"
    assert game.start_a["logisticsConstant"] == 7
    assert game.start_a["gameRuleProfile"]["selectionMode"] == "continuous"
    assert game.start_a["presentation"]["selection"]["type"] == "segments"
    assert game.start_a["presentation"]["combat"]["type"] == "fire"
    assert game.start_a["presentation"]["loss"]["type"] == "grain"
    assert game.start_a["presentation"]["playbackSpeed"] == 0.5
    assert game.start_a["map"]["surface"]["type"] == "cells"
    assert game.start_a["map"]["divider"]["type"] == "none"
    assert game.state_a["game"]["selectionMode"] == "continuous"
    assert game.state_a["game"]["selectionLimit"] == 3
    assert game.state_a["game"]["weightMode"] == "player"
    assert game.state_a["game"]["logisticsMode"] == "dynamic6"

    room_id = setup.room["id"]
    example_segments = [
        {"start": 22, "end": 26, "weight": 70},
        {"start": 10, "end": 38, "weight": 30},
    ]
    union_cells = [10, 17, 22, 23, 24, 25, 26, 31, 38]

    invalid_payloads = [
        {"cells": [8], "segments": example_segments},
        {"segments": []},
        {"segments": [{"start": 0, "end": 8, "weight": 1}]},
        {"segments": [{"start": 0, "end": 49, "weight": 1}]},
        {"segments": [{"start": "1", "end": 2, "weight": 1}]},
        {"segments": [{"start": 0, "end": 1, "weight": True}]},
        {"segments": [{"start": 0, "end": 0, "weight": 0}]},
        {
            "segments": [
                {"start": 0, "end": 1, "weight": 1},
                {"start": 7, "end": 8, "weight": 1},
                {"start": 14, "end": 15, "weight": 1},
                {"start": 21, "end": 22, "weight": 1},
            ]
        },
    ]
    for index, payload in enumerate(invalid_payloads):
        game.ws_a.send(
            "submit_selection",
            roomId=room_id,
            trialIndex=game.turn_a["trialIndex"],
            round=game.turn_a["round"],
            clientMsgId=f"invalid-{index}-{uuid.uuid4().hex}",
            **payload,
        )
        expected_code = (
            "selection_limit_exceeded"
            if payload.get("segments") and len(payload["segments"]) == 4 and "cells" not in payload
            else "invalid_selection"
        )
        _expect_error(game.ws_a, expected_code)
    assert _round_submissions(room_id, 0, 1) == []

    message_id = _send_continuous(
        game.ws_a, game.turn_a, example_segments, "initial"
    )
    ack_a = game.ws_a.recv_until("turn")
    ack_b = game.ws_b.recv_until("turn")
    assert ack_a["submitted"] is True
    assert ack_a["submittedCells"] == union_cells
    assert ack_a["submittedSegments"] == example_segments
    assert ack_a["partnerSubmitted"] is False
    assert ack_b["submitted"] is False
    assert ack_b["submittedCells"] is None
    assert ack_b["submittedSegments"] is None
    assert ack_b["partnerSubmitted"] is True
    first_rows = _round_submissions(room_id, 0, 1)
    assert len(first_rows) == 1
    assert first_rows[0]["role"] == game.role_a
    assert first_rows[0]["cells_json"] == union_cells
    assert first_rows[0]["segments_json"] == example_segments
    assert first_rows[0]["source"] == "manual"
    submission_id = first_rows[0]["id"]

    game.ws_a.send(
        "submit_selection",
        roomId=room_id,
        trialIndex=game.turn_a["trialIndex"],
        round=game.turn_a["round"],
        segments=example_segments,
        clientMsgId=message_id,
    )
    duplicate_state = game.ws_a.recv_until("room_state")
    assert duplicate_state["game"]["submittedSegments"] == example_segments
    assert duplicate_state["game"]["submittedCells"] == union_cells
    assert duplicate_state["game"]["partnerSubmitted"] is False
    assert len(_round_submissions(room_id, 0, 1)) == 1

    changed_segments = [
        {"start": 22, "end": 26, "weight": 7},
        {"start": 10, "end": 38, "weight": 3},
    ]
    _send_continuous(game.ws_a, game.turn_a, changed_segments, "weight-change")
    changed_a = game.ws_a.recv_until("turn")
    changed_b = game.ws_b.recv_until("turn")
    assert changed_a["submittedCells"] == union_cells
    assert changed_a["submittedSegments"] == changed_segments
    assert changed_b["submittedCells"] is None
    assert changed_b["submittedSegments"] is None
    assert changed_b["partnerSubmitted"] is True
    changed_rows = _round_submissions(room_id, 0, 1)
    assert len(changed_rows) == 1
    assert changed_rows[0]["id"] == submission_id
    assert changed_rows[0]["cells_json"] == union_cells
    assert changed_rows[0]["segments_json"] == changed_segments
    assert changed_rows[0]["client_msg_id"] != message_id

    game.ws_a.send(
        "submit_selection",
        roomId=room_id,
        trialIndex=game.turn_a["trialIndex"],
        round=game.turn_a["round"],
        segments=[{"start": 0, "end": 1, "weight": 0}],
        clientMsgId=f"invalid-change-{uuid.uuid4().hex}",
    )
    _expect_error(game.ws_a, "invalid_selection")
    assert len(_round_submissions(room_id, 0, 1)) == 1

    game.ws_a.close()
    time.sleep(0.3)
    ws_a2, snapshot_a = _connect(server, participant_a)
    game.ws_a = ws_a2
    assert snapshot_a["status"] == "playing"
    assert snapshot_a["game"]["submitted"] is True
    assert snapshot_a["game"]["submittedCells"] == union_cells
    assert snapshot_a["game"]["submittedSegments"] == changed_segments
    assert snapshot_a["game"]["partnerSubmitted"] is False
    assert "partnerSubmittedSegments" not in snapshot_a["game"]

    segments_b = [{"start": 40, "end": 40, "weight": 5}]
    _send_continuous(game.ws_b, game.turn_b, segments_b, "partner-submit")
    result_a = game.ws_a.recv_until("turn_result")
    result_b = game.ws_b.recv_until("turn_result")
    key_a = f"player{game.role_a}"
    key_b = f"player{game.role_b}"

    assert result_a["round"] == 1
    assert result_a["trialEnded"] is False
    assert result_a["nextRound"] == 2
    assert result_a["selections"] == {key_a: union_cells}
    assert result_b["selections"] == {key_b: [40]}
    assert len(result_a["postCombatBoard"]["owners"]) == 49
    assert len(result_a["postCombatBoard"]["soldiers"]) == 49
    assert len(result_a["logisticsByCell"]) == 49
    assert len(result_b["logisticsByCell"]) == 49
    assert sum(result_a["logisticsByCell"]) == result_a["logistics"][key_a]
    assert sum(result_b["logisticsByCell"]) == result_b["logistics"][key_b]
    for index, owner in enumerate(result_a["postCombatBoard"]["owners"]):
        if owner != game.role_a:
            assert result_a["logisticsByCell"][index] == 0
    for index, owner in enumerate(result_b["postCombatBoard"]["owners"]):
        if owner != game.role_b:
            assert result_b["logisticsByCell"][index] == 0

    expected_ms = _expected_display_ms(result_a, has_grain=True)
    assert result_a["resultDisplayMs"] == expected_ms
    assert result_b["resultDisplayMs"] == expected_ms
    started = _parse_iso(result_a["resultStartedAt"])
    ends = _parse_iso(result_a["resultEndsAt"])
    deadline = _parse_iso(result_a["deadline"])
    assert result_a["resultStartedAt"] == result_b["resultStartedAt"]
    assert result_a["resultEndsAt"] == result_b["resultEndsAt"]
    assert result_a["deadline"] == result_b["deadline"]
    assert (ends - started).total_seconds() * 1000 == expected_ms
    assert (deadline - ends).total_seconds() * 1000 == 5 * 1000
    has_combat = bool(result_a["warLocation"])
    has_loss = (
        result_a["logistics"]["player1"] > 0 or result_a["logistics"]["player2"] > 0
    )
    assert result_a["resultTiming"] == {
        "combatMs": 1500 if has_combat else 0,
        "holdMs": 900,
        "lossMs": 3400 if has_loss else 0,
    }

    turns = _turns(room_id, 0)
    assert len(turns) == 1
    turn_row = turns[0]
    details = turn_row["resolution_details_json"]
    assert details["segments"][key_a] == changed_segments
    assert details["segments"][key_b] == segments_b
    assert details["normalizedWeights"][key_a] == [0.7, 0.3]
    assert details["normalizedWeights"][key_b] == [1.0]
    assert details["selections"][key_a] == union_cells
    assert details["selections"][key_b] == [40]
    assert details["postCombatBoard"] == result_a["postCombatBoard"]
    assert details["logisticsByCell"][key_a] == result_a["logisticsByCell"]
    assert details["logisticsByCell"][key_b] == result_b["logisticsByCell"]
    assert details["resultDisplayMs"] == expected_ms
    assert details["resultStartedAt"] == result_a["resultStartedAt"]
    assert details["resultEndsAt"] == result_a["resultEndsAt"]
    assert key_a in details["solverStatus"]
    assert key_b in details["solverStatus"]
    assert key_a in details["roundingDelta"]
    assert "logisticsCenters" in details

    final_submissions = _round_submissions(room_id, 0, 1)
    assert len(final_submissions) == 2
    by_role = {row["role"]: row for row in final_submissions}
    assert by_role[game.role_a]["segments_json"] == changed_segments
    assert by_role[game.role_a]["cells_json"] == union_cells
    assert by_role[game.role_b]["segments_json"] == segments_b
    assert by_role[game.role_b]["cells_json"] == [40]

    trial_row = fetch_one(
        "SELECT * FROM game_trials WHERE room_id = %s AND trial_index = 0",
        (room_id,),
    )
    mechanics = _json_value(trial_row["mechanics_json"])
    assert mechanics["rules"] == {
        "logisticsConstant": 7,
        "selectionMode": "continuous",
        "selectionLimit": 3,
        "weightMode": "player",
        "logisticsMode": "dynamic6",
    }
    assert mechanics["retreat"] == "adjacent_simultaneous"
    assert mechanics["selectionMode"] == "continuous"
    assert mechanics["logisticsMode"] == "dynamic6"
    assert mechanics["logisticsConstant"] == 7
    assert mechanics["frontAllocation"] == "player"
    assert mechanics["solver"] == "scipy.optimize.linprog/simplex"
    assert mechanics["solverMethod"] == "simplex"
    assert mechanics["scipyVersion"] == scipy.__version__
    assert trial_row["engine_version"] == "3"

    exported = context.admin.json("GET", f"/admin/api/rooms/{room_id}/export.json")
    assert exported["schemaVersion"] == 7
    assert exported["trials"][0]["engineVersion"] == "3"
    assert exported["trials"][0]["mechanics"] == mechanics
    exported_turn = exported["trials"][0]["turns"][1]
    assert exported_turn["segments"][key_a] == changed_segments
    assert exported_turn["normalizedWeights"][key_a] == [0.7, 0.3]
    assert exported_turn["postCombatBoard"] == result_a["postCombatBoard"]
    assert exported_turn["logisticsByCell"][key_a] == result_a["logisticsByCell"]
    assert exported_turn["resultDisplayMs"] == expected_ms

    next_turn_a = game.ws_a.recv_until("turn")
    assert next_turn_a["round"] == 2
    _send_continuous(
        game.ws_a, next_turn_a, [{"start": 8, "end": 8, "weight": 1}], "during-display"
    )
    locked = game.ws_a.recv_until("error")
    assert locked["code"] == "invalid_phase"
    assert _round_submissions(room_id, 0, 2) == []

    game.ws_a.close()
    game.ws_b.close()
    participant_a.close()
    participant_b.close()
    context.admin.close()


def test_continuous_equal_weights_reject_weight_and_enforce_limit(server):
    context = ContinuousContext(server)
    participant_a, participant_b = context.participants()
    setup = context.make_room(
        selection_limit=1,
        weight_mode="equal",
        logistics_mode="off",
        troop_rows=[
            {"soldiersA": 8, "soldiersB": 8},
            {"soldiersA": 8, "soldiersB": 8},
        ],
        grid=(3, 3),
        spawns={"A": 0, "B": 8},
        practice_cap=2,
        practice_seconds=10,
        formal_cap=1,
        formal_seconds=10,
        rest_seconds=1,
    )
    game = _start_game(server, setup, participant_a, participant_b)

    assert game.start_a["selectionMode"] == "continuous"
    assert game.start_a["weightMode"] == "equal"
    assert game.start_a["logisticsMode"] == "off"
    assert game.start_a["presentation"]["loss"]["type"] == "none"

    room_id = setup.room["id"]
    game.ws_a.send(
        "submit_selection",
        roomId=room_id,
        trialIndex=game.turn_a["trialIndex"],
        round=game.turn_a["round"],
        segments=[{"start": 0, "end": 2, "weight": 5}],
        clientMsgId=f"equal-weight-{uuid.uuid4().hex}",
    )
    _expect_error(game.ws_a, "invalid_selection")
    game.ws_a.send(
        "submit_selection",
        roomId=room_id,
        trialIndex=game.turn_a["trialIndex"],
        round=game.turn_a["round"],
        segments=[{"start": 0, "end": 1}, {"start": 3, "end": 4}],
        clientMsgId=f"equal-limit-{uuid.uuid4().hex}",
    )
    _expect_error(game.ws_a, "selection_limit_exceeded")
    game.ws_a.send(
        "submit_selection",
        roomId=room_id,
        trialIndex=game.turn_a["trialIndex"],
        round=game.turn_a["round"],
        cells=[0, 1],
        clientMsgId=f"equal-mixed-{uuid.uuid4().hex}",
    )
    _expect_error(game.ws_a, "invalid_selection")
    assert _round_submissions(room_id, 0, 1) == []

    segments_a = [{"start": 0, "end": 2}]
    _send_continuous(game.ws_a, game.turn_a, segments_a, "equal-valid")
    ack_a = game.ws_a.recv_until("turn")
    ack_b = game.ws_b.recv_until("turn")
    assert ack_a["submittedCells"] == [0, 1, 2]
    assert ack_a["submittedSegments"] == segments_a
    assert ack_b["submittedSegments"] is None
    assert ack_b["partnerSubmitted"] is True
    rows = _round_submissions(room_id, 0, 1)
    assert len(rows) == 1
    assert rows[0]["segments_json"] == segments_a
    assert rows[0]["cells_json"] == [0, 1, 2]

    segments_b = [{"start": 6, "end": 8}]
    _send_continuous(game.ws_b, game.turn_b, segments_b, "equal-partner")
    result_a = game.ws_a.recv_until("turn_result")
    result_b = game.ws_b.recv_until("turn_result")
    key_a = f"player{game.role_a}"
    key_b = f"player{game.role_b}"
    assert result_a["selections"] == {key_a: [0, 1, 2]}
    assert result_b["selections"] == {key_b: [6, 7, 8]}
    expected_ms = _expected_display_ms(result_a, has_grain=False)
    assert expected_ms in (900, 2400)
    assert result_a["resultDisplayMs"] == expected_ms
    assert result_a["resultTiming"] == {
        "combatMs": 1500 if result_a["warLocation"] else 0,
        "holdMs": 900,
        "lossMs": 0,
    }
    assert result_a["logisticsByCell"] == [0] * 9
    assert result_b["logisticsByCell"] == [0] * 9
    details = _turns(room_id, 0)[0]["resolution_details_json"]
    assert details["segments"][key_a] == segments_a
    assert details["segments"][key_b] == segments_b
    assert details["normalizedWeights"][key_a] == [1.0]
    assert details["normalizedWeights"][key_b] == [1.0]
    ends = _parse_iso(result_a["resultEndsAt"])
    started = _parse_iso(result_a["resultStartedAt"])
    assert (ends - started).total_seconds() * 1000 == expected_ms
    assert result_a["nextRound"] == 2
    assert (
        _parse_iso(result_a["deadline"]) - ends
    ).total_seconds() * 1000 == 10 * 1000

    trial_row = fetch_one(
        "SELECT engine_version, mechanics_json FROM game_trials "
        "WHERE room_id = %s AND trial_index = 0",
        (room_id,),
    )
    equal_mechanics = _json_value(trial_row["mechanics_json"])
    assert trial_row["engine_version"] == "3"
    assert equal_mechanics["frontAllocation"] == "equal"
    assert equal_mechanics["movement"] == "continuous"
    assert equal_mechanics["rules"]["weightMode"] == "equal"
    assert equal_mechanics["solver"] == "scipy.optimize.linprog/simplex"
    assert equal_mechanics["solverMethod"] == "simplex"
    assert equal_mechanics["scipyVersion"] == scipy.__version__

    game.ws_a.close()
    game.ws_b.close()
    participant_a.close()
    participant_b.close()
    context.admin.close()


def test_continuous_timeout_generates_single_cell_segments(server):
    context = ContinuousContext(server)
    participant_a, participant_b = context.participants()
    setup = context.make_room(
        selection_limit=None,
        weight_mode="equal",
        logistics_mode="off",
        troop_rows=[
            {"soldiersA": 8, "soldiersB": 8},
            {"soldiersA": 8, "soldiersB": 8},
        ],
        grid=(3, 3),
        spawns={"A": 0, "B": 8},
        practice_cap=2,
        practice_seconds=1,
        formal_cap=1,
        formal_seconds=1,
        rest_seconds=1,
    )
    game = _start_game(server, setup, participant_a, participant_b)
    room_id = setup.room["id"]

    result_a = game.ws_a.recv_until("turn_result", timeout=10)
    result_b = game.ws_b.recv_until("turn_result", timeout=10)
    assert result_a["selectionSources"] == {"player1": "timeout", "player2": "timeout"}
    assert result_a["autoSelected"] == {"player1": True, "player2": True}
    plan = _json_value(
        fetch_one("SELECT trial_plan_json FROM rooms WHERE id = %s", (room_id,))[
            "trial_plan_json"
        ]
    )
    expected = {}
    for role in (1, 2):
        seed = (
            turn_seed(seed_from_hex(plan["seed"]), 0, 1, 0) + role * 7919
        )
        expected[f"player{role}"] = random.Random(seed).choice(range(9))
    for role in (1, 2):
        key = f"player{role}"
        if role == game.role_a:
            assert result_a["selections"] == {key: [expected[key]]}
        else:
            assert result_b["selections"] == {key: [expected[key]]}
    expected_ms = _expected_display_ms(result_a, has_grain=False)
    assert expected_ms in (900, 2400)
    assert result_a["resultDisplayMs"] == expected_ms
    ends = _parse_iso(result_a["resultEndsAt"])
    started = _parse_iso(result_a["resultStartedAt"])
    assert (ends - started).total_seconds() * 1000 == expected_ms
    assert result_a["nextRound"] == 2
    assert (
        _parse_iso(result_a["deadline"]) - ends
    ).total_seconds() * 1000 == 1000

    rows = _round_submissions(room_id, 0, 1)
    assert len(rows) == 2
    for row in rows:
        cell = expected[f"player{row['role']}"]
        assert row["source"] == "timeout"
        assert row["cells_json"] == [cell]
        assert row["segments_json"] == [{"start": cell, "end": cell}]
    details = _turns(room_id, 0)[0]["resolution_details_json"]
    for role in (1, 2):
        key = f"player{role}"
        cell = expected[key]
        assert details["segments"][key] == [{"start": cell, "end": cell}]
        assert details["normalizedWeights"][key] == [1.0]
        assert details["selections"][key] == [cell]
        assert details["logisticsByCell"][key] == [0] * 9

    game.ws_a.close()
    game.ws_b.close()
    participant_a.close()
    participant_b.close()
    context.admin.close()


def test_continuous_unlimited_duplicate_segments_and_full_timing(server):
    context = ContinuousContext(server)
    participant_a, participant_b = context.participants()
    setup = context.make_room(
        selection_limit=None,
        weight_mode="player",
        logistics_mode="dynamic6",
        troop_rows=[
            {"soldiersA": 100, "soldiersB": 100},
            {"soldiersA": 100, "soldiersB": 100},
        ],
        grid=(3, 3),
        spawns={"A": 3, "B": 5},
        practice_cap=2,
        practice_seconds=5,
        formal_cap=1,
        formal_seconds=5,
        rest_seconds=1,
    )
    game = _start_game(server, setup, participant_a, participant_b)
    room_id = setup.room["id"]
    assert game.start_a["selectionLimit"] is None

    middle_cell = 4
    spawn_by_role = {1: setup.spawns["A"], 2: setup.spawns["B"]}
    segments_by_role = {
        role: [
            {"start": spawn, "end": spawn, "weight": 1},
            {"start": spawn, "end": spawn, "weight": 1},
            {"start": middle_cell, "end": middle_cell, "weight": 1},
            {"start": middle_cell, "end": middle_cell, "weight": 1},
        ]
        for role, spawn in spawn_by_role.items()
    }
    segments_a = segments_by_role[game.role_a]
    segments_b = segments_by_role[game.role_b]
    cells_a = sorted({spawn_by_role[game.role_a], middle_cell})
    cells_b = sorted({spawn_by_role[game.role_b], middle_cell})
    _send_continuous(game.ws_a, game.turn_a, segments_a, "unlimited-a")
    ack_a = game.ws_a.recv_until("turn")
    ack_b = game.ws_b.recv_until("turn")
    assert ack_a["submittedCells"] == cells_a
    assert ack_a["submittedSegments"] == segments_a
    assert ack_b["partnerSubmitted"] is True

    _send_continuous(game.ws_b, game.turn_b, segments_b, "unlimited-b")
    result_a = game.ws_a.recv_until("turn_result")
    result_b = game.ws_b.recv_until("turn_result")
    assert result_a["warLocation"] == [middle_cell]
    assert result_a["logistics"]["player1"] > 0
    assert result_a["logistics"]["player2"] > 0
    has_loss = result_a["logistics"]["player1"] > 0 or result_a["logistics"]["player2"] > 0
    assert has_loss
    assert result_a["trialEnded"] is False
    assert result_a["nextRound"] == 2
    assert result_a["resultDisplayMs"] == 5800
    assert result_b["resultDisplayMs"] == 5800
    assert result_a["resultTiming"] == {
        "combatMs": 1500,
        "holdMs": 900,
        "lossMs": 3400,
    }
    starts = _parse_iso(result_a["resultStartedAt"])
    ends = _parse_iso(result_a["resultEndsAt"])
    assert (ends - starts).total_seconds() * 1000 == 5800
    assert (
        _parse_iso(result_a["deadline"]) - ends
    ).total_seconds() * 1000 == 5000
    key_a = f"player{game.role_a}"
    key_b = f"player{game.role_b}"
    details = _turns(room_id, 0)[0]["resolution_details_json"]
    assert details["segments"][key_a] == segments_a
    assert details["segments"][key_b] == segments_b
    assert details["normalizedWeights"][key_a] == [0.25, 0.25, 0.25, 0.25]
    assert details["normalizedWeights"][key_b] == [0.25, 0.25, 0.25, 0.25]
    assert details["selections"][key_a] == cells_a
    assert details["selections"][key_b] == cells_b
    assert sum(details["logisticsByCell"][key_a]) == details["logistics"][key_a]
    assert sum(details["logisticsByCell"][key_b]) == details["logistics"][key_b]
    owners = details["postCombatBoard"]["owners"]
    assert owners[middle_cell] in (1, 2)
    assert owners[setup.spawns["A"]] == 1
    assert owners[setup.spawns["B"]] == 2

    game.ws_a.close()
    game.ws_b.close()
    participant_a.close()
    participant_b.close()
    context.admin.close()


def test_continuous_forced_rounds_record_empty_segments(server):
    context = ContinuousContext(server)
    participant_a, participant_b = context.participants()
    setup = context.make_room(
        selection_limit=3,
        weight_mode="player",
        logistics_mode="dynamic6",
        troop_rows=[
            {"soldiersA": 100, "soldiersB": 1},
            {"soldiersA": 100, "soldiersB": 1},
        ],
        grid=(2, 2),
        spawns={"A": 0, "B": 1},
        practice_cap=2,
        practice_seconds=5,
        formal_cap=1,
        formal_seconds=5,
        rest_seconds=1,
    )
    game = _start_game(server, setup, participant_a, participant_b)
    room_id = setup.room["id"]

    segments_by_role = {
        1: [{"start": 1, "end": 1, "weight": 1}],
        2: [{"start": 1, "end": 1, "weight": 1}],
    }
    _send_continuous(
        game.ws_a, game.turn_a, segments_by_role[game.role_a], "forced-a"
    )
    game.ws_a.recv_until("turn")
    game.ws_b.recv_until("turn")
    _send_continuous(
        game.ws_b, game.turn_b, segments_by_role[game.role_b], "forced-b"
    )
    result_a = game.ws_a.recv_until("turn_result")
    result_b = game.ws_b.recv_until("turn_result")
    assert result_a["trialEnded"] is True
    assert result_a["warLocation"] == [1]
    assert result_a["resultDisplayMs"] == 5800

    trial_row = fetch_one(
        "SELECT * FROM game_trials WHERE room_id = %s AND trial_index = 0",
        (room_id,),
    )
    assert trial_row["forced_rounds"] == 1
    assert trial_row["completed_rounds"] == 2
    assert trial_row["end_reason"] == "annihilation"
    assert trial_row["winner"] == 1
    turns = _turns(room_id, 0)
    assert [turn["round"] for turn in turns] == [1, 2]
    assert [bool(turn["forced"]) for turn in turns] == [False, True]
    forced = turns[1]
    assert forced["selection_sources_json"] == {
        "player1": "forced",
        "player2": "forced",
    }
    assert forced["selections_json"] == {"player1": [1], "player2": [1]}
    details = forced["resolution_details_json"]
    assert details["segments"] == {"player1": [], "player2": []}
    assert details["normalizedWeights"] == {"player1": [], "player2": []}
    assert details["resultDisplayMs"] == 0
    assert "postCombatBoard" in details
    assert set(details["logisticsByCell"]) == {"player1", "player2"}
    submissions = fetch_all(
        "SELECT ts.round FROM turn_submissions ts "
        "JOIN game_trials gt ON gt.id = ts.game_trial_id "
        "JOIN room_participants rp ON rp.id = ts.room_participant_id "
        "WHERE gt.room_id = %s AND gt.trial_index = 0 ORDER BY rp.role",
        (room_id,),
    )
    assert [row["round"] for row in submissions] == [1, 1]

    game.ws_a.close()
    game.ws_b.close()
    participant_a.close()
    participant_b.close()
    context.admin.close()


@pytest.mark.integration
def test_continuous_restart_restores_segments_and_resets_clock():
    reset_database()
    server = ServerHandle()
    server.start()
    try:
        context = ContinuousContext(server)
        participant_a, participant_b = context.participants()
        setup = context.make_room(
            selection_limit=3,
            weight_mode="player",
            logistics_mode="off",
            troop_rows=[
                {"soldiersA": 8, "soldiersB": 8},
                {"soldiersA": 8, "soldiersB": 8},
            ],
            grid=(3, 3),
            spawns={"A": 0, "B": 8},
            practice_cap=2,
            practice_seconds=6,
            formal_cap=1,
            formal_seconds=6,
            rest_seconds=1,
        )
        game = _start_game(server, setup, participant_a, participant_b)
        segments_a = [{"start": 0, "end": 2, "weight": 70}]
        _send_continuous(game.ws_a, game.turn_a, segments_a, "before-restart")
        ack_a = game.ws_a.recv_until("turn")
        ack_b = game.ws_b.recv_until("turn")
        assert ack_a["submittedSegments"] == segments_a
        assert ack_b["partnerSubmitted"] is True
        time.sleep(1.0)
        game.ws_a.close()
        game.ws_b.close()

        server.restart()
        admin = ApiClient(server.base_url).login_admin()
        ws_a, snapshot_a = _connect(server, participant_a)
        assert snapshot_a["status"] == "playing"
        assert snapshot_a["game"]["phase"] == "turn"
        assert snapshot_a["game"]["round"] == 1
        assert snapshot_a["game"]["submitted"] is True
        assert snapshot_a["game"]["submittedCells"] == [0, 1, 2]
        assert snapshot_a["game"]["submittedSegments"] == segments_a
        assert snapshot_a["game"]["turnDeadline"] is None
        ws_b, snapshot_b = _connect(server, participant_b)
        assert snapshot_b["game"]["submitted"] is False
        assert snapshot_b["game"]["submittedSegments"] is None
        assert snapshot_b["game"]["partnerSubmitted"] is True
        assert snapshot_b["game"]["turnDeadline"] is not None

        resumed_a = ws_a.recv_until("turn")
        resumed_b = ws_b.recv_until("turn")
        assert resumed_a["submittedSegments"] == segments_a
        assert resumed_b["submittedSegments"] is None
        assert resumed_a["deadline"] == resumed_b["deadline"]
        remaining = (_parse_iso(resumed_a["deadline"]) - datetime.now(timezone.utc)).total_seconds()
        assert 4.5 <= remaining <= 6.5

        segments_b = [{"start": 8, "end": 8, "weight": 1}]
        _send_continuous(ws_b, resumed_b, segments_b, "after-restart")
        result_a = ws_a.recv_until("turn_result")
        result_b = ws_b.recv_until("turn_result")
        assert result_a["selections"] == {f"player{game.role_a}": [0, 1, 2]}
        assert result_b["selections"] == {f"player{game.role_b}": [8]}
        assert result_a["resultDisplayMs"] == 900
        details = _turns(setup.room["id"], 0)[0]["resolution_details_json"]
        assert details["segments"][f"player{game.role_a}"] == segments_a
        assert details["segments"][f"player{game.role_b}"] == segments_b

        ws_a.close()
        ws_b.close()
        participant_a.close()
        participant_b.close()
        admin.close()
        context.admin.close()
    finally:
        server.stop()
