import json
import uuid
from dataclasses import dataclass

import pytest

from conftest import (
    ApiClient,
    WsClient,
    create_consent,
    create_instruction,
    create_questionnaire,
    create_room,
    create_troop_profile,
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
PLAYERS = (("编辑甲", "13700004001"), ("编辑乙", "13700004002"))


@dataclass
class EditingGame:
    room_id: str
    ws_a: WsClient
    ws_b: WsClient
    participant_a: ApiClient
    participant_b: ApiClient
    admin: ApiClient
    role_a: int
    role_b: int
    turn_a: dict
    turn_b: dict


def _json_value(value):
    if isinstance(value, str):
        return json.loads(value)
    return value


def _runtime_state(room_id: str) -> dict:
    row = fetch_one("SELECT runtime_state FROM rooms WHERE id = %s", (room_id,))
    return _json_value(row["runtime_state"])


def _turn_rows(room_id: str, trial_index: int = 0) -> list[dict]:
    return fetch_all(
        "SELECT t.id FROM turns t "
        "JOIN game_trials gt ON gt.id = t.game_trial_id "
        "WHERE gt.room_id = %s AND gt.trial_index = %s AND t.round > 0",
        (room_id, trial_index),
    )


def _round_submissions(room_id: str, trial_index: int, round_number: int) -> list[dict]:
    rows = fetch_all(
        "SELECT ts.id, ts.client_msg_id, ts.cells_json, ts.segments_json, "
        "ts.source, rp.role "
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


def _context(server, players=PLAYERS):
    admin = ApiClient(server.base_url).login_admin()
    create_consent(admin)
    questionnaire = create_questionnaire(admin)
    participants = []
    for name, phone in players:
        client = ApiClient(server.base_url).login_participant(name, phone)
        client.consent()
        participants.append(client)
    return admin, questionnaire, participants


def _create_rule(
    admin: ApiClient,
    *,
    selection_limit: int | None = 3,
    weight_mode: str | None = "player",
    logistics_mode: str = "off",
) -> dict:
    created = admin.json(
        "POST",
        "/admin/api/game-rule-profiles",
        json={
            "name": f"编辑规则-{uuid.uuid4().hex[:8]}",
            "selectionMode": "continuous",
            "selectionLimit": selection_limit,
            "weightMode": weight_mode,
            "logisticsMode": logistics_mode,
        },
    )["gameRuleProfile"]
    return admin.json(
        "POST", f"/admin/api/game-rule-profiles/{created['versionId']}/publish"
    )["gameRuleProfile"]


def _create_map_group(
    admin: ApiClient,
    troop_version_id: str,
    *,
    rule_version_id: str | None,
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
                "description": f"编辑地图{uuid.uuid4().hex[:6]}",
                "factorLevel": "标准",
                "cells": [None] * total,
            }
        ],
    }
    if rule_version_id is not None:
        payload["gameRuleProfileVersionId"] = rule_version_id
    else:
        payload["maxSelectionCells"] = 4
    created = admin.json("POST", "/admin/api/map-groups", json=payload)["mapGroup"]
    return admin.json(
        "POST", f"/admin/api/map-groups/{created['id']}/publish"
    )["mapGroup"]


def _create_room(
    admin: ApiClient,
    questionnaire: dict,
    *,
    continuous: bool,
    turn_seconds: int = 8,
    grid: tuple[int, int] = (3, 3),
    spawns: dict | None = None,
    reconnect_window: int = 30,
) -> str:
    rows, cols = grid
    rule = (
        _create_rule(admin, selection_limit=3, weight_mode="player", logistics_mode="off")
        if continuous
        else None
    )
    profile = create_troop_profile(
        admin,
        [
            {"soldiersA": 10, "soldiersB": 10},
            {"soldiersA": 10, "soldiersB": 10},
        ],
    )
    map_group = _create_map_group(
        admin,
        profile["id"],
        rule_version_id=rule["versionId"] if rule is not None else None,
        rows=rows,
        cols=cols,
        spawns=spawns or {"A": 0, "B": rows * cols - 1},
        formal_trials=1,
        practice_turn_cap=2,
        practice_turn_seconds=turn_seconds,
        formal_turn_cap=1,
        formal_turn_seconds=turn_seconds,
        rest_seconds=1,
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
        starts_in_seconds=3,
        wait_window_seconds=30,
        reconnect_window_seconds=reconnect_window,
        label=f"编辑房间-{uuid.uuid4().hex[:6]}",
    )
    return room["id"]


def _connect(server, participant: ApiClient):
    socket = WsClient(server, participant.cookie_value("moyo_participant"))
    state = socket.recv_until("room_state")
    return socket, state


def _open_room(server, participant_a: ApiClient, participant_b: ApiClient):
    wait_until(
        lambda: all(
            (client.json("GET", "/api/my-room")["room"] or {}).get("canEnter")
            for client in (participant_a, participant_b)
        ),
        timeout=20,
    )
    ws_a, _ = _connect(server, participant_a)
    ws_b, _ = _connect(server, participant_b)
    ws_a.send("enter_room")
    ws_b.send("enter_room")
    ws_a.recv_until("room_state")
    ws_b.recv_until("room_state")
    return ws_a, ws_b


def _game(server, *, continuous: bool, turn_seconds: int = 8, **room_kwargs) -> EditingGame:
    admin, questionnaire, participants = _context(server)
    room_id = _create_room(
        admin,
        questionnaire,
        continuous=continuous,
        turn_seconds=turn_seconds,
        **room_kwargs,
    )
    participant_a, participant_b = participants
    for client in participants:
        client.json("POST", f"/api/rooms/{room_id}/book")
    ws_a, ws_b = _open_room(server, participant_a, participant_b)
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
    role_a = info_a["role"]
    return EditingGame(
        room_id=room_id,
        ws_a=ws_a,
        ws_b=ws_b,
        participant_a=participant_a,
        participant_b=participant_b,
        admin=admin,
        role_a=role_a,
        role_b=2 if role_a == 1 else 1,
        turn_a=turn_a,
        turn_b=turn_b,
    )


def _submit_segments(
    ws: WsClient, turn: dict, segments: list[dict], tag: str
) -> str:
    message_id = f"{tag}-{uuid.uuid4().hex}"
    ws.send(
        "submit_selection",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"],
        round=turn["round"],
        segments=segments,
        clientMsgId=message_id,
    )
    return message_id


def _submit_cells(ws: WsClient, turn: dict, cells: list[int], tag: str) -> str:
    message_id = f"{tag}-{uuid.uuid4().hex}"
    ws.send(
        "submit_selection",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"],
        round=turn["round"],
        cells=cells,
        clientMsgId=message_id,
    )
    return message_id


def _begin_edit(
    ws: WsClient,
    turn: dict,
    *,
    client_msg_id: str | None = None,
    round_number: int | None = None,
    trial_index: int | None = None,
) -> str:
    message_id = client_msg_id or f"edit-{uuid.uuid4().hex}"
    ws.send(
        "begin_selection_edit",
        roomId=turn["roomId"],
        trialIndex=turn["trialIndex"] if trial_index is None else trial_index,
        round=turn["round"] if round_number is None else round_number,
        clientMsgId=message_id,
    )
    return message_id


def _expect_error(ws: WsClient, code: str) -> dict:
    error = ws.recv_until("error")
    assert error["code"] == code
    return error


def _expect_no_message(ws: WsClient, timeout: float = 0.4) -> None:
    try:
        message = ws.recv(timeout=timeout)
    except TimeoutError:
        return
    raise AssertionError(f"unexpected message: {message}")


def _close_game(game: EditingGame) -> None:
    game.ws_a.close()
    game.ws_b.close()
    game.participant_a.close()
    game.participant_b.close()
    game.admin.close()


def test_continuous_edit_blocks_partner_submit_until_reconfirmed(server):
    game = _game(server, continuous=True, turn_seconds=10, grid=(3, 3))
    room_id = game.room_id
    try:
        segments_a = [{"start": 0, "end": 2, "weight": 70}]
        _submit_segments(game.ws_a, game.turn_a, segments_a, "initial-a")
        ack_a = game.ws_a.recv_until("turn")
        ack_b = game.ws_b.recv_until("turn")
        assert ack_a["submitted"] is True
        assert ack_a["submittedSegments"] == segments_a
        assert ack_a["selectionEditing"] is False
        assert ack_b["submitted"] is False
        assert ack_b["partnerSubmitted"] is True
        assert ack_b["selectionEditing"] is False

        edit_a = _begin_edit(game.ws_a, game.turn_a)
        edit_ack_a = game.ws_a.recv_until("selection_edit_started")
        assert edit_ack_a["roomId"] == room_id
        assert edit_ack_a["trialIndex"] == game.turn_a["trialIndex"]
        assert edit_ack_a["round"] == game.turn_a["round"]
        assert edit_ack_a["clientMsgId"] == edit_a
        assert edit_ack_a["selectionEditing"] is True
        _expect_no_message(game.ws_b)

        runtime = _runtime_state(room_id)
        entry_a = runtime["submissions"][str(game.role_a)]
        assert entry_a["editing"] is True
        assert entry_a["cells"] == [0, 1, 2]
        assert entry_a["segments"] == segments_a

        segments_b = [{"start": 8, "end": 8, "weight": 1}]
        _submit_segments(game.ws_b, game.turn_b, segments_b, "partner-b")
        turn_b = game.ws_b.recv_until("turn")
        turn_a = game.ws_a.recv_until("turn")
        assert turn_b["submitted"] is True
        assert turn_b["selectionEditing"] is False
        assert turn_b["partnerSubmitted"] is True
        assert turn_a["submitted"] is True
        assert turn_a["selectionEditing"] is True
        assert turn_a["partnerSubmitted"] is True
        assert turn_a["submittedSegments"] == segments_a
        assert "partnerSelectionEditing" not in turn_a
        assert "partnerSelectionEditing" not in turn_b
        assert _turn_rows(room_id) == []

        edit_b = _begin_edit(game.ws_b, game.turn_b)
        edit_ack_b = game.ws_b.recv_until("selection_edit_started")
        assert edit_ack_b["clientMsgId"] == edit_b
        assert edit_ack_b["selectionEditing"] is True
        _expect_no_message(game.ws_a)

        resubmit_a = _submit_segments(game.ws_a, game.turn_a, segments_a, "reconfirm-a")
        ack_a_again = game.ws_a.recv_until("turn")
        ack_b_again = game.ws_b.recv_until("turn")
        assert ack_a_again["submitted"] is True
        assert ack_a_again["selectionEditing"] is False
        assert ack_a_again["submittedSegments"] == segments_a
        assert ack_a_again["partnerSubmitted"] is True
        assert ack_b_again["selectionEditing"] is True
        assert ack_b_again["partnerSubmitted"] is True
        assert _turn_rows(room_id) == []
        rows = _round_submissions(room_id, 0, 1)
        assert len(rows) == 2
        row_a = next(row for row in rows if row["role"] == game.role_a)
        assert row_a["client_msg_id"] == resubmit_a
        assert row_a["cells_json"] == [0, 1, 2]
        assert row_a["segments_json"] == segments_a

        changed_b = [{"start": 8, "end": 8, "weight": 5}]
        _submit_segments(game.ws_b, game.turn_b, changed_b, "reconfirm-b")
        result_a = game.ws_a.recv_until("turn_result")
        result_b = game.ws_b.recv_until("turn_result")
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"
        assert result_a["selections"] == {key_a: [0, 1, 2]}
        assert result_b["selections"] == {key_b: [8]}
        assert result_a["selectionSources"] == {key_a: "manual", key_b: "manual"}
        rows = _round_submissions(room_id, 0, 1)
        assert len(rows) == 2
        final_b = next(row for row in rows if row["role"] == game.role_b)
        assert final_b["segments_json"] == changed_b
    finally:
        _close_game(game)


def test_discrete_edit_blocks_submit_and_timeout_resolves_confirmed_selection(server):
    game = _game(
        server,
        continuous=False,
        turn_seconds=3,
        grid=(2, 2),
        spawns={"A": 0, "B": 1},
    )
    room_id = game.room_id
    try:
        _submit_cells(game.ws_a, game.turn_a, [0], "initial-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        edit_a = _begin_edit(game.ws_a, game.turn_a)
        ack = game.ws_a.recv_until("selection_edit_started")
        assert ack["clientMsgId"] == edit_a
        assert ack["selectionEditing"] is True
        runtime = _runtime_state(room_id)
        entry_a = runtime["submissions"][str(game.role_a)]
        assert entry_a["editing"] is True
        assert entry_a["cells"] == [0]

        _submit_cells(game.ws_b, game.turn_b, [1], "partner-b")
        turn_a = game.ws_a.recv_until("turn")
        turn_b = game.ws_b.recv_until("turn")
        assert turn_a["selectionEditing"] is True
        assert turn_b["selectionEditing"] is False
        assert turn_b["partnerSubmitted"] is True
        assert _turn_rows(room_id) == []

        result_a = game.ws_a.recv_until("turn_result", timeout=10)
        result_b = game.ws_b.recv_until("turn_result", timeout=10)
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"
        assert result_a["selections"][key_a] == [0]
        assert result_a["selections"][key_b] == [1]
        assert result_b["selections"][key_a] == [0]
        assert result_b["selections"][key_b] == [1]
        assert result_a["selectionSources"] == {key_a: "manual", key_b: "manual"}
        assert result_a["autoSelected"] == {key_a: False, key_b: False}
        assert len(_turn_rows(room_id)) == 1
        rows = _round_submissions(room_id, 0, 1)
        assert len(rows) == 2
        row_a = next(row for row in rows if row["role"] == game.role_a)
        assert row_a["cells_json"] == [0]
        assert row_a["segments_json"] is None
        assert row_a["source"] == "manual"
    finally:
        _close_game(game)


def test_timeout_while_editing_keeps_confirmed_and_auto_selects_missing(server):
    game = _game(
        server,
        continuous=False,
        turn_seconds=3,
        grid=(2, 2),
        spawns={"A": 0, "B": 1},
    )
    room_id = game.room_id
    try:
        _submit_cells(game.ws_a, game.turn_a, [0], "initial-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        _begin_edit(game.ws_a, game.turn_a)
        ack = game.ws_a.recv_until("selection_edit_started")
        assert ack["selectionEditing"] is True

        result_a = game.ws_a.recv_until("turn_result", timeout=10)
        result_b = game.ws_b.recv_until("turn_result", timeout=10)
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"
        assert result_a["selections"][key_a] == [0]
        assert len(result_a["selections"][key_b]) == 1
        assert result_a["selectionSources"] == {key_a: "manual", key_b: "timeout"}
        assert result_a["autoSelected"] == {key_a: False, key_b: True}
        assert result_b["selectionSources"] == {key_a: "manual", key_b: "timeout"}
        rows = _round_submissions(room_id, 0, 1)
        assert len(rows) == 2
        row_a = next(row for row in rows if row["role"] == game.role_a)
        row_b = next(row for row in rows if row["role"] == game.role_b)
        assert row_a["source"] == "manual"
        assert row_a["cells_json"] == [0]
        assert row_b["source"] == "timeout"
        assert row_b["cells_json"] == result_a["selections"][key_b]
    finally:
        _close_game(game)


def test_edit_validation_duplicates_stale_and_replay(server):
    game = _game(server, continuous=True, turn_seconds=10, grid=(3, 3))
    room_id = game.room_id
    try:
        _begin_edit(game.ws_a, game.turn_a)
        _expect_error(game.ws_a, "invalid_state")
        assert _runtime_state(room_id)["submissions"] == {}

        segments_a = [{"start": 0, "end": 2, "weight": 1}]
        _submit_segments(game.ws_a, game.turn_a, segments_a, "initial-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")

        _begin_edit(
            game.ws_a,
            game.turn_a,
            round_number=game.turn_a["round"] + 1,
        )
        _expect_error(game.ws_a, "stale_round")
        assert _runtime_state(room_id)["submissions"][str(game.role_a)]["editing"] is False

        game.ws_a.send(
            "begin_selection_edit",
            roomId=room_id,
            trialIndex=game.turn_a["trialIndex"],
            round=game.turn_a["round"],
            clientMsgId="   ",
        )
        _expect_error(game.ws_a, "invalid_message")
        assert _runtime_state(room_id)["submissions"][str(game.role_a)]["editing"] is False

        edit_id = _begin_edit(game.ws_a, game.turn_a)
        ack = game.ws_a.recv_until("selection_edit_started")
        assert ack["selectionEditing"] is True
        _begin_edit(game.ws_a, game.turn_a, client_msg_id=edit_id)
        duplicate_ack = game.ws_a.recv_until("selection_edit_started")
        assert duplicate_ack["clientMsgId"] == edit_id
        assert duplicate_ack["selectionEditing"] is True
        entry = _runtime_state(room_id)["submissions"][str(game.role_a)]
        assert entry["editing"] is True
        assert entry["clientMsgIds"].count(edit_id) == 1

        resubmit_id = _submit_segments(game.ws_a, game.turn_a, segments_a, "same-value")
        turn_a = game.ws_a.recv_until("turn")
        turn_b = game.ws_b.recv_until("turn")
        assert turn_a["selectionEditing"] is False
        assert turn_a["submitted"] is True
        assert turn_a["submittedSegments"] == segments_a
        assert turn_b["selectionEditing"] is False
        assert turn_b["partnerSubmitted"] is True
        entry = _runtime_state(room_id)["submissions"][str(game.role_a)]
        assert entry["editing"] is False
        assert entry["clientMsgIds"].count(edit_id) == 1

        _begin_edit(game.ws_a, game.turn_a, client_msg_id=edit_id)
        replay_ack = game.ws_a.recv_until("selection_edit_started")
        assert replay_ack["selectionEditing"] is False
        entry = _runtime_state(room_id)["submissions"][str(game.role_a)]
        assert entry["editing"] is False
        rows = _round_submissions(room_id, 0, 1)
        assert len(rows) == 1
        assert rows[0]["role"] == game.role_a
        assert rows[0]["client_msg_id"] == resubmit_id
        assert rows[0]["cells_json"] == [0, 1, 2]
        assert rows[0]["segments_json"] == segments_a
    finally:
        _close_game(game)


def test_edit_persists_across_reconnect_without_leaking_to_partner(server):
    game = _game(
        server,
        continuous=True,
        turn_seconds=10,
        grid=(3, 3),
        reconnect_window=30,
    )
    room_id = game.room_id
    try:
        segments_a = [{"start": 0, "end": 2, "weight": 60}]
        _submit_segments(game.ws_a, game.turn_a, segments_a, "initial-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        _begin_edit(game.ws_a, game.turn_a)
        ack = game.ws_a.recv_until("selection_edit_started")
        assert ack["selectionEditing"] is True
        _expect_no_message(game.ws_b)

        game.ws_a.close()
        assert game.ws_b.recv_until("partner_state")["partner"]["online"] is False
        ws_a2, snapshot_a = _connect(server, game.participant_a)
        game.ws_a = ws_a2
        assert snapshot_a["status"] == "playing"
        snapshot_game_a = snapshot_a["game"]
        assert snapshot_game_a["selectionEditing"] is True
        assert snapshot_game_a["submitted"] is True
        assert snapshot_game_a["submittedCells"] == [0, 1, 2]
        assert snapshot_game_a["submittedSegments"] == segments_a
        assert snapshot_game_a["partnerSubmitted"] is False
        assert "partnerSelectionEditing" not in snapshot_game_a
        assert "partnerSelectionEditing" not in snapshot_a["partner"]

        resumed_a = ws_a2.recv_until("turn")
        resumed_b = game.ws_b.recv_until("turn")
        assert resumed_a["selectionEditing"] is True
        assert resumed_a["submittedSegments"] == segments_a
        assert resumed_b["selectionEditing"] is False
        assert resumed_b["partnerSubmitted"] is True

        game.ws_b.close()
        assert ws_a2.recv_until("partner_state")["partner"]["online"] is False
        ws_b2, snapshot_b = _connect(server, game.participant_b)
        game.ws_b = ws_b2
        snapshot_game_b = snapshot_b["game"]
        assert snapshot_game_b["selectionEditing"] is False
        assert snapshot_game_b["submitted"] is False
        assert snapshot_game_b["partnerSubmitted"] is True
        assert snapshot_game_b["submittedSegments"] is None
        assert "partnerSelectionEditing" not in snapshot_game_b
        assert "partnerSelectionEditing" not in snapshot_b["partner"]
        ws_a2.recv_until("turn")
        resumed_b2 = ws_b2.recv_until("turn")
        assert resumed_b2["selectionEditing"] is False
        assert resumed_b2["partnerSubmitted"] is True

        _submit_segments(game.ws_a, game.turn_a, segments_a, "reconfirm-a")
        turn_a = game.ws_a.recv_until("turn")
        turn_b = game.ws_b.recv_until("turn")
        assert turn_a["selectionEditing"] is False
        assert turn_b["selectionEditing"] is False
        assert turn_b["partnerSubmitted"] is True
        entry = _runtime_state(room_id)["submissions"][str(game.role_a)]
        assert entry["editing"] is False

        segments_b = [{"start": 8, "end": 8, "weight": 1}]
        _submit_segments(game.ws_b, game.turn_b, segments_b, "resolve-b")
        result_a = game.ws_a.recv_until("turn_result")
        result_b = game.ws_b.recv_until("turn_result")
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"
        assert result_a["selections"] == {key_a: [0, 1, 2]}
        assert result_b["selections"] == {key_b: [8]}
    finally:
        _close_game(game)


@pytest.mark.integration
def test_edit_persists_across_server_restart(server):
    game = _game(
        server,
        continuous=True,
        turn_seconds=6,
        grid=(3, 3),
        reconnect_window=30,
    )
    try:
        room_id = game.room_id
        segments_a = [{"start": 0, "end": 2, "weight": 70}]
        _submit_segments(game.ws_a, game.turn_a, segments_a, "initial-a")
        game.ws_a.recv_until("turn")
        game.ws_b.recv_until("turn")
        edit_id = _begin_edit(game.ws_a, game.turn_a)
        ack = game.ws_a.recv_until("selection_edit_started")
        assert ack["clientMsgId"] == edit_id
        assert ack["selectionEditing"] is True
        runtime = _runtime_state(room_id)
        assert runtime["submissions"][str(game.role_a)]["editing"] is True

        game.ws_a.close()
        assert game.ws_b.recv_until("partner_state")["partner"]["online"] is False
        game.ws_b.close()
        server.restart()

        ws_a, snapshot_a = _connect(server, game.participant_a)
        game.ws_a = ws_a
        assert snapshot_a["status"] == "playing"
        snapshot_game_a = snapshot_a["game"]
        assert snapshot_game_a["selectionEditing"] is True
        assert snapshot_game_a["submitted"] is True
        assert snapshot_game_a["submittedCells"] == [0, 1, 2]
        assert snapshot_game_a["submittedSegments"] == segments_a
        assert snapshot_game_a["partnerSubmitted"] is False
        assert snapshot_game_a["turnDeadline"] is None

        ws_b, snapshot_b = _connect(server, game.participant_b)
        game.ws_b = ws_b
        snapshot_game_b = snapshot_b["game"]
        assert snapshot_game_b["selectionEditing"] is False
        assert snapshot_game_b["submitted"] is False
        assert snapshot_game_b["partnerSubmitted"] is True
        assert snapshot_game_b["submittedSegments"] is None
        assert "partnerSelectionEditing" not in snapshot_game_b
        resumed_a = ws_a.recv_until("turn")
        resumed_b = ws_b.recv_until("turn")
        assert resumed_a["selectionEditing"] is True
        assert resumed_a["deadline"] is not None
        assert resumed_a["deadline"] == resumed_b["deadline"]
        assert resumed_b["selectionEditing"] is False
        assert resumed_b["partnerSubmitted"] is True
        runtime = _runtime_state(room_id)
        assert runtime["submissions"][str(game.role_a)]["editing"] is True

        segments_b = [{"start": 8, "end": 8, "weight": 1}]
        _submit_segments(ws_b, resumed_b, segments_b, "partner-b")
        turn_a = ws_a.recv_until("turn")
        turn_b = ws_b.recv_until("turn")
        assert turn_a["selectionEditing"] is True
        assert turn_b["selectionEditing"] is False
        assert _turn_rows(room_id) == []

        _submit_segments(ws_a, resumed_a, segments_a, "reconfirm-a")
        result_a = ws_a.recv_until("turn_result")
        result_b = ws_b.recv_until("turn_result")
        key_a = f"player{game.role_a}"
        key_b = f"player{game.role_b}"
        assert result_a["selections"] == {key_a: [0, 1, 2]}
        assert result_b["selections"] == {key_b: [8]}
        assert len(_turn_rows(room_id)) == 1
    finally:
        _close_game(game)
