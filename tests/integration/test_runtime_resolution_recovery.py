import json
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from conftest import (
    ApiClient,
    WsClient,
    create_consent,
    create_instruction,
    create_map_group,
    create_questionnaire,
    create_room,
    create_troop_profile,
    execute_sql,
    fetch_all,
    fetch_one,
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
PLAYERS = (("恢复甲", "13700003001"), ("恢复乙", "13700003002"))


@dataclass
class Game:
    room_id: str
    ws_a: WsClient
    ws_b: WsClient
    participant_a: ApiClient
    participant_b: ApiClient
    role_a: int
    role_b: int
    turn_a: dict
    turn_b: dict


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _json_value(value):
    if isinstance(value, str):
        return json.loads(value)
    return value


def _remaining_seconds(value: str) -> float:
    return (_parse_iso(value) - datetime.now(timezone.utc)).total_seconds()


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


def _book_setup(room_id: str, participant_a: ApiClient, participant_b: ApiClient) -> None:
    for client in (participant_a, participant_b):
        client.json("POST", f"/api/rooms/{room_id}/book")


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
    ws_b.recv_until("instruction_state")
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
    return info_a


def _start_game(server, room_id: str, participant_a: ApiClient, participant_b: ApiClient) -> Game:
    _book_setup(room_id, participant_a, participant_b)
    ws_a, ws_b = _open_room(server, participant_a, participant_b)
    info_a = _start_instructions(ws_a, ws_b)
    ws_a.send("enter_game")
    ws_b.send("enter_game")
    state_a = ws_a.recv_until("room_state")
    state_b = ws_b.recv_until("room_state")
    while state_a.get("status") != "playing":
        state_a = ws_a.recv_until("room_state")
    while state_b.get("status") != "playing":
        state_b = ws_b.recv_until("room_state")
    ws_a.recv_until("trial_start")
    ws_b.recv_until("trial_start")
    turn_a = ws_a.recv_until("turn")
    turn_b = ws_b.recv_until("turn")
    role_b = 2 if info_a["role"] == 1 else 1
    return Game(
        room_id=room_id,
        ws_a=ws_a,
        ws_b=ws_b,
        participant_a=participant_a,
        participant_b=participant_b,
        role_a=info_a["role"],
        role_b=role_b,
        turn_a=turn_a,
        turn_b=turn_b,
    )


def _context(server):
    admin = ApiClient(server.base_url).login_admin()
    consent = create_consent(admin)
    questionnaire = create_questionnaire(admin)
    participants = []
    for name, phone in PLAYERS:
        client = ApiClient(server.base_url).login_participant(name, phone)
        client.consent()
        participants.append(client)
    return admin, consent, questionnaire, participants


def _create_continuous_room(
    admin: ApiClient,
    questionnaire: dict,
    *,
    presentation: dict | None = None,
    practice_seconds: int = 5,
    reconnect_window: int = 20,
) -> str:
    rule = admin.json(
        "POST",
        "/admin/api/game-rule-profiles",
        json={
            "name": f"恢复规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": 3,
            "weightMode": "player",
            "logisticsMode": "dynamic6",
        },
    )["gameRuleProfile"]
    rule = admin.json(
        "POST", f"/admin/api/game-rule-profiles/{rule['versionId']}/publish"
    )["gameRuleProfile"]
    profile = create_troop_profile(
        admin,
        [
            {"soldiersA": 100, "soldiersB": 100},
            {"soldiersA": 100, "soldiersB": 100},
        ],
    )
    payload = {
        "mode": "both",
        "factors": {"river": "none"},
        "rows": 3,
        "cols": 3,
        "spawns": {"A": 0, "B": 2},
        "troopProfileVersionId": profile["id"],
        "gameRuleProfileVersionId": rule["versionId"],
        "practiceTrials": 1,
        "formalTrials": 1,
        "practiceTurnCap": 2,
        "practiceTurnSeconds": practice_seconds,
        "formalTurnCap": 1,
        "formalTurnSeconds": practice_seconds,
        "restSeconds": 1,
        "randomizeFormal": False,
        "payment": PAYMENT,
        "maps": [
            {
                "slot": "Both",
                "description": f"恢复地图{uuid.uuid4().hex[:6]}",
                "factorLevel": "标准",
                "cells": [None] * 9,
            }
        ],
    }
    if presentation is not None:
        payload["presentation"] = presentation
    map_group = admin.json("POST", "/admin/api/map-groups", json=payload)["mapGroup"]
    map_group = admin.json(
        "POST", f"/admin/api/map-groups/{map_group['id']}/publish"
    )["mapGroup"]
    instruction_1 = create_instruction(
        admin, map_group["id"], 1, "玩家1指导语", min_seconds=0
    )
    instruction_2 = create_instruction(
        admin, map_group["id"], 2, "玩家2指导语", min_seconds=0
    )
    room = create_room(
        admin,
        map_group["id"],
        instruction_1["id"],
        instruction_2["id"],
        questionnaire["id"],
        starts_in_seconds=2,
        wait_window_seconds=30,
        reconnect_window_seconds=reconnect_window,
        label=f"恢复房间-{uuid.uuid4().hex[:6]}",
    )
    return room["id"]


def _create_discrete_room(
    admin: ApiClient, questionnaire: dict, *, turn_seconds: int = 5
) -> str:
    profile = create_troop_profile(
        admin,
        [
            {"soldiersA": 10, "soldiersB": 10},
            {"soldiersA": 10, "soldiersB": 10},
        ],
    )
    map_group = create_map_group(
        admin,
        profile["id"],
        rows=2,
        cols=2,
        formal_trials=1,
        spawns={"A": 0, "B": 1},
        practice_turn_cap=2,
        practice_turn_seconds=turn_seconds,
        formal_turn_cap=1,
        formal_turn_seconds=turn_seconds,
        rest_seconds=1,
        randomize_formal=False,
    )
    instruction_1 = create_instruction(
        admin, map_group["id"], 1, "玩家1指导语", min_seconds=0
    )
    instruction_2 = create_instruction(
        admin, map_group["id"], 2, "玩家2指导语", min_seconds=0
    )
    room = create_room(
        admin,
        map_group["id"],
        instruction_1["id"],
        instruction_2["id"],
        questionnaire["id"],
        starts_in_seconds=2,
        wait_window_seconds=30,
        reconnect_window_seconds=20,
        label=f"恢复房间-{uuid.uuid4().hex[:6]}",
    )
    return room["id"]


def _send_segments(ws: WsClient, turn: dict, segments: list[dict], tag: str) -> None:
    ws.send(
        "submit_selection",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"],
        round=turn["round"],
        segments=segments,
        clientMsgId=f"{tag}-{uuid.uuid4().hex}",
    )


def _send_cells(ws: WsClient, turn: dict, cells: list[int], tag: str) -> None:
    ws.send(
        "submit_selection",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"],
        round=turn["round"],
        cells=cells,
        clientMsgId=f"{tag}-{uuid.uuid4().hex}",
    )


def _round_submissions(room_id: str, trial_index: int, round_number: int) -> list[dict]:
    return fetch_all(
        "SELECT ts.id FROM turn_submissions ts "
        "JOIN game_trials gt ON gt.id = ts.game_trial_id "
        "WHERE gt.room_id = %s AND gt.trial_index = %s AND ts.round = %s",
        (room_id, trial_index, round_number),
    )


def test_resolution_display_pause_snapshot_privacy_and_early_submit(server):
    admin, _consent, questionnaire, (participant_a, participant_b) = _context(server)
    room_id = _create_continuous_room(
        admin, questionnaire, practice_seconds=5, reconnect_window=30
    )
    game = _start_game(server, room_id, participant_a, participant_b)
    try:
        segments = [
            {"start": 0, "end": 0, "weight": 1},
            {"start": 1, "end": 1, "weight": 1},
            {"start": 2, "end": 2, "weight": 1},
        ]
        _send_segments(game.ws_a, game.turn_a, segments, "round1-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        _send_segments(game.ws_b, game.turn_b, segments, "round1-b")
        result_a = game.ws_a.recv_until("turn_result")
        result_b = game.ws_b.recv_until("turn_result")
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"

        assert result_a["round"] == 1
        assert result_a["warLocation"] == [1]
        assert {1, 2} <= set(result_a["postCombatBoard"]["owners"])
        assert {1, 2} <= set(result_a["board"]["owners"])
        assert result_a["resultDisplayMs"] == 5800
        assert result_b["resultDisplayMs"] == 5800
        started = _parse_iso(result_a["resultStartedAt"])
        ends = _parse_iso(result_a["resultEndsAt"])
        deadline = _parse_iso(result_a["deadline"])
        assert (ends - started).total_seconds() * 1000 == 5800
        assert (deadline - ends).total_seconds() * 1000 == 5000
        assert result_a["resultStartedAt"] == result_b["resultStartedAt"]
        assert result_a["resultEndsAt"] == result_b["resultEndsAt"]
        assert result_a["deadline"] == result_b["deadline"]

        assert set(result_a["selections"]) == {key_a}
        assert set(result_b["selections"]) == {key_b}
        assert "segments" not in result_a
        assert "normalizedWeights" not in result_a
        assert "segments" not in result_b
        assert "normalizedWeights" not in result_b
        assert sum(result_a["logisticsByCell"]) == result_a["logistics"][key_a]
        assert sum(result_b["logisticsByCell"]) == result_b["logistics"][key_b]
        for index, owner in enumerate(result_a["postCombatBoard"]["owners"]):
            if owner != game.role_a:
                assert result_a["logisticsByCell"][index] == 0
        for index, owner in enumerate(result_b["postCombatBoard"]["owners"]):
            if owner != game.role_b:
                assert result_b["logisticsByCell"][index] == 0

        next_turn = game.ws_a.recv_until("turn")
        assert next_turn["round"] == 2
        _send_segments(game.ws_a, next_turn, segments, "early-submit")
        error = game.ws_a.recv_until("error")
        assert error["code"] == "invalid_phase"
        assert _round_submissions(room_id, 0, 2) == []

        time.sleep(0.4)
        game.ws_b.close()
        time.sleep(6.0)
        ws_b2, snapshot_b = _connect(server, participant_b)
        game.ws_b = ws_b2
        assert snapshot_b["status"] == "playing"
        snapshot_game = snapshot_b["game"]
        snapshot_result = snapshot_game["result"]
        assert snapshot_result is not None
        assert snapshot_result["round"] == 1
        assert set(snapshot_result["selections"]) == {key_b}
        assert "segments" not in snapshot_result
        assert "normalizedWeights" not in snapshot_result
        assert snapshot_result["warLocation"] == result_a["warLocation"]
        assert snapshot_result["postCombatBoard"] == result_a["postCombatBoard"]
        assert snapshot_result["board"] == result_a["board"]
        assert snapshot_game["resultStartedAt"] == snapshot_result["resultStartedAt"]
        assert snapshot_game["resultEndsAt"] == snapshot_result["resultEndsAt"]
        shifted_start = _parse_iso(snapshot_result["resultStartedAt"])
        shifted_end = _parse_iso(snapshot_result["resultEndsAt"])
        assert (shifted_end - shifted_start).total_seconds() * 1000 == 5800
        assert shifted_end > ends + timedelta(seconds=4.0)
        assert _remaining_seconds(snapshot_result["resultEndsAt"]) > 3.0
        shifted_deadline = _parse_iso(snapshot_game["turnDeadline"])
        assert (shifted_deadline - shifted_end).total_seconds() * 1000 == 5000
        for index, owner in enumerate(snapshot_result["postCombatBoard"]["owners"]):
            if owner != game.role_b:
                assert snapshot_result["logisticsByCell"][index] == 0
    finally:
        game.ws_a.close()
        game.ws_b.close()
        participant_a.close()
        participant_b.close()
        admin.close()


def test_restart_during_resolution_display_restores_result(server):
    admin, _consent, questionnaire, (participant_a, participant_b) = _context(server)
    room_id = _create_continuous_room(
        admin,
        questionnaire,
        presentation={
            "selection": "continuous",
            "combat": "fire",
            "loss": "grain",
            "speed": "normal",
        },
        practice_seconds=5,
        reconnect_window=30,
    )
    game = _start_game(server, room_id, participant_a, participant_b)
    segments = [
        {"start": 0, "end": 0, "weight": 1},
        {"start": 1, "end": 1, "weight": 1},
        {"start": 2, "end": 2, "weight": 1},
    ]
    _send_segments(game.ws_a, game.turn_a, segments, "restart-a")
    game.ws_a.recv_until("turn")
    game.ws_b.recv_until("turn")
    _send_segments(game.ws_b, game.turn_b, segments, "restart-b")
    result_a = game.ws_a.recv_until("turn_result")
    assert result_a["warLocation"] == [1]
    assert {1, 2} <= set(result_a["postCombatBoard"]["owners"])
    assert {1, 2} <= set(result_a["board"]["owners"])
    assert result_a["resultDisplayMs"] == 4100
    game.ws_a.close()
    game.ws_b.close()
    time.sleep(0.3)
    server.restart()
    try:
        ws_a, snapshot_a = _connect(server, participant_a)
        assert snapshot_a["status"] == "playing"
        assert snapshot_a["game"]["result"] is not None
        assert snapshot_a["game"]["result"]["round"] == 1
        assert snapshot_a["game"]["turnDeadline"] is None
        assert _parse_iso(snapshot_a["game"]["result"]["resultEndsAt"]) > _parse_iso(
            snapshot_a["game"]["result"]["resultStartedAt"]
        )
        assert (
            _parse_iso(snapshot_a["game"]["result"]["resultEndsAt"])
            - _parse_iso(snapshot_a["game"]["result"]["resultStartedAt"])
        ).total_seconds() * 1000 == 4100
        ws_b, snapshot_b = _connect(server, participant_b)
        state_b = snapshot_b["game"]
        assert state_b["result"] is not None
        assert state_b["round"] == 2
        assert state_b["result"]["round"] == 1
        assert set(state_b["result"]["selections"]) == {f"player{game.role_b}"}
        assert "segments" not in state_b["result"]
        assert (
            _parse_iso(state_b["result"]["resultEndsAt"])
            - _parse_iso(state_b["result"]["resultStartedAt"])
        ).total_seconds() * 1000 == 4100
        assert state_b["turnDeadline"] is not None
        assert (
            _parse_iso(state_b["turnDeadline"])
            - _parse_iso(state_b["result"]["resultEndsAt"])
        ).total_seconds() * 1000 == 5000
        assert _remaining_seconds(state_b["result"]["resultEndsAt"]) > 2.5
        ws_a.close()
        ws_b.close()
    finally:
        participant_a.close()
        participant_b.close()
        admin.close()


def test_restart_after_display_ended_shows_final_board_and_resets_turn_clock():
    from conftest import ServerHandle, reset_database

    reset_database()
    server = ServerHandle()
    server.start()
    try:
        admin, _consent, questionnaire, (participant_a, participant_b) = _context(server)
        room_id = _create_discrete_room(admin, questionnaire, turn_seconds=5)
        game = _start_game(server, room_id, participant_a, participant_b)
        _send_cells(game.ws_a, game.turn_a, [0], "ended-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        _send_cells(game.ws_b, game.turn_b, [1], "ended-b")
        result_a = game.ws_a.recv_until("turn_result")
        assert result_a["round"] == 1
        game.ws_a.close()
        game.ws_b.close()
        time.sleep(0.5)
        server.restart()
        ws_a, snapshot_a = _connect(server, participant_a)
        snapshot_game = snapshot_a["game"]
        assert snapshot_game["result"] is None
        assert snapshot_game["round"] == 2
        assert snapshot_game["board"] == result_a["board"]
        assert snapshot_game["turnDeadline"] is None
        ws_b, snapshot_b = _connect(server, participant_b)
        assert snapshot_b["game"]["result"] is None
        assert snapshot_b["game"]["round"] == 2
        assert snapshot_b["game"]["turnDeadline"] is not None
        assert 4.0 <= _remaining_seconds(snapshot_b["game"]["turnDeadline"]) <= 5.8
        ws_a.close()
        ws_b.close()
        participant_a.close()
        participant_b.close()
        admin.close()
    finally:
        server.stop()


def test_legacy_seconds_pause_state_is_resumed_in_milliseconds(server):
    admin, _consent, questionnaire, (participant_a, participant_b) = _context(server)
    room_id = _create_discrete_room(admin, questionnaire, turn_seconds=8)
    game = _start_game(server, room_id, participant_a, participant_b)
    try:
        game.ws_b.close()
        wait_until(
            lambda: _json_value(
                fetch_one(
                    "SELECT runtime_state FROM rooms WHERE id = %s", (room_id,)
                )["runtime_state"]
            )["turn_deadline"]
            is None,
            timeout=10,
        )
        state = _json_value(
            fetch_one(
                "SELECT runtime_state FROM rooms WHERE id = %s", (room_id,)
            )["runtime_state"]
        )
        state["turn_paused_remaining"] = 3.0
        state.pop("clock_unit", None)
        execute_sql(
            "UPDATE rooms SET runtime_state = %s WHERE id = %s",
            (json.dumps(state), room_id),
        )
        ws_b, snapshot_b = _connect(server, participant_b)
        game.ws_b = ws_b
        assert snapshot_b["game"]["turnDeadline"] is not None
        remaining = _remaining_seconds(snapshot_b["game"]["turnDeadline"])
        assert 2.3 <= remaining <= 3.8
        resumed_a = game.ws_a.recv_until("turn")
        resumed_b = ws_b.recv_until("turn")
        assert resumed_a["deadline"] == resumed_b["deadline"]
    finally:
        game.ws_a.close()
        game.ws_b.close()
        participant_a.close()
        participant_b.close()
        admin.close()
