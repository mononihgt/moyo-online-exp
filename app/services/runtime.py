import asyncio
import copy
import logging
import random
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from functools import partial

import scipy
from fastapi import WebSocket
from sqlalchemy import case, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.websockets import WebSocketDisconnect

from ..config import get_settings
from ..constants import (
    ARCHIVE_ABANDONED,
    ARCHIVE_EARLY_EXIT_REASONS,
    ARCHIVE_TECHNICAL_ABORT,
    BOOKING_ATTENDED,
    BOOKING_BOOKED,
    DEFAULT_PIECE_INK,
    END_REASON_ANNIHILATION,
    END_REASON_TURN_LIMIT,
    ENGINE_MECHANICS,
    ENGINE_VERSION,
    LEGACY_ENGINE_VERSION,
    MAP_MODE_BOTH,
    MAP_SLOT_BOTH,
    MAP_SLOT_BY_ROLE,
    PAYMENT_SOURCE_COMPUTED,
    PHASE_INSTRUCTIONS,
    PHASE_QUESTIONNAIRE,
    PHASE_REST,
    PHASE_TURN,
    PHASE_WAITING,
    QUESTIONNAIRE_COMPLETED,
    QUESTIONNAIRE_IN_PROGRESS,
    QUESTIONNAIRE_NOT_STARTED,
    ROLE_PLAYER_1,
    ROOM_ARCHIVED,
    ROOM_FULL,
    ROOM_INSTRUCTIONS,
    ROOM_OPEN,
    ROOM_PLAYING,
    ROOM_QUESTIONNAIRE,
    ROOM_WAITING,
    SELECTION_FORCED,
    SELECTION_MANUAL,
    SELECTION_TIMEOUT,
)
from ..db import session_scope
from ..game.engine import (
    Board,
    annihilation_result,
    initial_board,
    resolve_forced_turn,
    resolve_turn,
    total_soldiers,
    valid_selection,
    validate_segments,
    validate_selection_limit,
)
from ..game.presentation import (
    LOGISTICS_MODE_OFF,
    SELECTION_MODE_CONTINUOUS,
    SELECTION_MODE_DISCRETE,
    WEIGHT_MODE_PLAYER,
    normalize_presentation,
    result_timing,
)
from ..game.trials import generate_trial_plan, seed_from_hex, seed_to_hex, turn_seed
from ..models import (
    Booking,
    ComprehensionAttempt,
    GameTrial,
    Payment,
    Room,
    RoomEvent,
    RoomParticipant,
    RoomTimer,
    Turn,
    TurnSubmission,
)
from ..timeutil import as_utc, isoformat_utc, parse_datetime, utcnow
from .comprehension import (
    ComprehensionValidationError,
    attempt_state,
    grade_answers,
    participant_ready,
)
from .events import add_event
from .instructions import markdown_image_sources, render_markdown
from .locking import room_lock
from .participants import new_analysis_code
from .questionnaire_flow import questionnaire_link_for_participant
from .rooms import (
    archive_reason_for_wait_expiry,
    archive_room,
    can_rebook_for_participant,
    get_room_payment,
    lock_config,
    mark_attended,
    participant_completed_elsewhere,
    participant_reward_kind,
    transition_to_waiting,
)

logger = logging.getLogger(__name__)


def _isoformat_ms(value: datetime | None) -> str | None:
    if value is None:
        return None
    return as_utc(value).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _deadline_remaining_ms(value: str | None, now: datetime) -> float | None:
    if value is None:
        return None
    deadline = parse_datetime(value)
    if deadline is None:
        return None
    return max(0.0, (deadline - now).total_seconds() * 1000.0)


def _remaining_ms(state: dict, key: str) -> float | None:
    raw = state.get(key)
    if raw is None:
        raw = state.get(f"{key}_ms")
        if raw is None:
            return None
        unit = "ms"
    else:
        unit = state.get("clock_unit")
    try:
        number = float(raw)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    # 旧版本把暂停剩余时间按秒写入 runtime_state，新版本统一保存毫秒。
    if unit != "ms" and abs(number) < 1000:
        number *= 1000.0
    return max(0.0, number)


def _result_display_unfinished(state: dict, now: datetime) -> bool:
    if state.get("result") is not None:
        paused = _remaining_ms(state, "result_paused_remaining")
        if paused is not None:
            return paused > 0
        remaining = _deadline_remaining_ms(state.get("result_ends_at"), now)
        if remaining is not None:
            return remaining > 0
    remaining = _deadline_remaining_ms(state.get("result_ends_at"), now)
    return remaining is not None and remaining > 0


def _default_state() -> dict:
    return {
        "phase": None,
        "start_requests": [],
        "enter_requests": [],
        "instruction": {
            "accumulated": {},
            "connected_since": {},
            "materials_ready": {},
            "saved_at": None,
        },
        "disconnected": {},
        "trial_index": 0,
        "round": 1,
        "submissions": {},
        "turn_deadline": None,
        "turn_paused_remaining": None,
        "result": None,
        "result_started_at": None,
        "result_ends_at": None,
        "result_display_ms": None,
        "result_timing": None,
        "result_paused_remaining": None,
        "clock_unit": None,
        "turn_generation": 1,
        "recovery_count": 0,
        "rest_ready": {},
        "rest_deadline": None,
        "rest_paused_remaining": None,
        "last_real_selections": {},
        "board": None,
        "num_of_war": 0,
        "trial_started_at": None,
    }


def _state(room: Room) -> dict:
    state = _default_state()
    if room.runtime_state:
        for key, value in room.runtime_state.items():
            if key in state and isinstance(state[key], dict) and isinstance(value, dict):
                merged = state[key]
                merged.update(value)
                state[key] = merged
            else:
                state[key] = value
    for key in (
        "turn_paused_remaining",
        "rest_paused_remaining",
        "result_paused_remaining",
    ):
        if state.get(key) is not None:
            converted = _remaining_ms(state, key)
            state[key] = converted
    state["clock_unit"] = "ms"
    return copy.deepcopy(state)


def _save_state(room: Room, state: dict) -> None:
    state["clock_unit"] = "ms"
    room.runtime_state = copy.deepcopy(state)


def _submission_msg_ids(entry: dict | None) -> list[str]:
    if not entry:
        return []
    ids = entry.get("clientMsgIds")
    ordered: list[str] = []
    for item in ids if isinstance(ids, list) else []:
        value = str(item)
        if value and value not in ordered:
            ordered.append(value)
    latest = entry.get("clientMsgId")
    if latest and str(latest) not in ordered:
        ordered.append(str(latest))
    return ordered


def _submitted_cells(state: dict, role_key: str) -> list[int] | None:
    entry = state["submissions"].get(role_key)
    if not entry:
        return None
    return sorted(entry["cells"])


def _submitted_segments(state: dict, role_key: str) -> list[dict] | None:
    entry = state["submissions"].get(role_key)
    if not entry:
        return None
    segments = entry.get("segments")
    if segments is None:
        return None
    return copy.deepcopy(segments)


def _submission_editing(state: dict, role_key: str) -> bool:
    entry = state["submissions"].get(role_key)
    return bool(isinstance(entry, dict) and entry.get("editing"))


def _any_editing(state: dict) -> bool:
    return any(
        isinstance(entry, dict) and bool(entry.get("editing"))
        for entry in state["submissions"].values()
    )


def _turn_deadline_expired(state: dict, now: datetime) -> bool:
    deadline = state.get("turn_deadline")
    if deadline is None:
        return False
    remaining = _deadline_remaining_ms(deadline, now)
    return remaining is not None and remaining <= 0


def _board_payload(board) -> dict:
    return {"rows": board.rows, "cols": board.cols, "owners": list(board.owners), "soldiers": list(board.soldiers)}


def _board_from_payload(payload: dict) -> Board:
    return Board(
        rows=payload["rows"],
        cols=payload["cols"],
        owners=tuple(payload["owners"]),
        soldiers=tuple(payload["soldiers"]),
    )


def _detail_jsonable(value):
    if isinstance(value, Board):
        return _board_payload(value)
    if isinstance(value, dict):
        return {key: _detail_jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_detail_jsonable(item) for item in value]
    return value


def _board_detail_payload(value) -> dict:
    if isinstance(value, Board):
        return _board_payload(value)
    if isinstance(value, dict):
        return {
            "rows": int(value["rows"]),
            "cols": int(value["cols"]),
            "owners": [int(owner) for owner in value["owners"]],
            "soldiers": [int(soldier) for soldier in value["soldiers"]],
        }
    raise RuntimeError("结算明细缺少有效的棋盘")


def _rules_for(map_group: dict) -> dict:
    profile = map_group.get("gameRuleProfile")
    if isinstance(profile, dict):
        return {
            "selectionMode": profile["selectionMode"],
            "selectionLimit": profile["selectionLimit"],
            "weightMode": profile["weightMode"],
            "logisticsMode": profile["logisticsMode"],
            "logisticsConstant": profile.get("logisticsConstant", 6),
        }
    return {
        "selectionMode": SELECTION_MODE_DISCRETE,
        "selectionLimit": map_group.get("maxSelectionCells"),
        "weightMode": None,
        "logisticsMode": LOGISTICS_MODE_OFF,
        "logisticsConstant": 6,
    }


def _rule_profile_bound(map_group: dict) -> bool:
    profile = map_group.get("gameRuleProfile")
    if not isinstance(profile, dict):
        return False
    return "versionId" not in profile or profile["versionId"] is not None


def _rule_payload(map_group: dict, rules: dict) -> dict:
    profile = map_group.get("gameRuleProfile")
    if isinstance(profile, dict):
        return {
            "selectionMode": profile["selectionMode"],
            "selectionLimit": profile["selectionLimit"],
            "weightMode": profile["weightMode"],
            "logisticsMode": profile["logisticsMode"],
            "logisticsConstant": profile.get("logisticsConstant", 6),
        }
    return dict(rules)


def _role_map_definition(map_group: dict, role: int) -> dict:
    if role not in (1, 2):
        raise ValueError("role 必须是 1 或 2")
    slot = MAP_SLOT_BOTH if map_group["mode"] == MAP_MODE_BOTH else MAP_SLOT_BY_ROLE[role]
    selected = next((item for item in map_group["maps"] if item["slot"] == slot), None)
    if selected is None:
        raise RuntimeError("地图组缺少角色对应的地图")
    return selected


def _role_map_display(map_group: dict, role: int) -> dict:
    selected = _role_map_definition(map_group, role)
    surface = copy.deepcopy(selected.get("surface") or {"type": "cells"})
    divider = copy.deepcopy(selected.get("divider") or {"type": "none"})
    if divider.get("type") == "river":
        direction = divider.get("direction") or divider.get("orientation")
        divider["direction"] = direction
        divider["orientation"] = direction
    return {"surface": surface, "divider": divider}


def _role_layer_asset_ids(map_group: dict, role: int) -> list[str]:
    selected = _role_map_definition(map_group, role)
    divider = selected.get("divider") or {}
    asset_id = divider.get("assetId") if isinstance(divider, dict) else None
    if isinstance(asset_id, str) and asset_id:
        return [asset_id]
    return []


def _presentation_for(map_group: dict, rules: dict) -> dict:
    legacy = not isinstance(map_group.get("gameRuleProfile"), dict)
    return normalize_presentation(
        map_group.get("presentation"),
        rules["selectionMode"],
        rules["logisticsMode"],
        legacy=legacy,
    )


def _normalized_weights(segments, weight_mode) -> list[float]:
    if not segments:
        return []
    if weight_mode == WEIGHT_MODE_PLAYER:
        total = sum(int(segment["weight"]) for segment in segments)
        return [int(segment["weight"]) / total for segment in segments]
    return [1 / len(segments) for _ in segments]


def _logistics_by_cell_for_role(details: dict, role: int, post_combat_board: dict) -> list[int]:
    by_cell = details.get("logisticsByCell")
    if isinstance(by_cell, dict):
        for key in (f"player{role}", str(role)):
            if key in by_cell:
                return [int(value) for value in by_cell[key]]
        raise RuntimeError("结算明细缺少该玩家的逐格耗损")
    if isinstance(by_cell, list):
        owners = post_combat_board["owners"]
        return [
            int(value) if owners[index] == role else 0
            for index, value in enumerate(by_cell)
        ]
    raise RuntimeError("结算明细缺少逐格耗损")


def _build_resolution_details(
    resolution,
    *,
    rules: dict,
    segments_a,
    segments_b,
    selections: dict,
    result_started_at: datetime,
    result_ends_at: datetime,
    result_display_ms: int,
    timing: dict,
    forced: bool,
) -> dict:
    raw = resolution.resolution_details
    if not isinstance(raw, dict):
        raise RuntimeError("引擎结果缺少 resolution_details")
    details = _detail_jsonable(raw)
    if forced:
        details["segments"] = {"player1": [], "player2": []}
        details["normalizedWeights"] = {"player1": [], "player2": []}
        details["selections"] = {
            key: list(value) for key, value in selections.items()
        }
    else:
        details.setdefault(
            "segments",
            {
                "player1": copy.deepcopy(segments_a) if segments_a is not None else [],
                "player2": copy.deepcopy(segments_b) if segments_b is not None else [],
            },
        )
        details.setdefault(
            "normalizedWeights",
            {
                "player1": _normalized_weights(segments_a, rules["weightMode"]),
                "player2": _normalized_weights(segments_b, rules["weightMode"]),
            },
        )
        details.setdefault("selections", {key: list(value) for key, value in selections.items()})
    details.setdefault(
        "movements",
        {
            "player1": list(resolution.movements_p1),
            "player2": list(resolution.movements_p2),
        },
    )
    details.setdefault(
        "preCombatPolicies",
        {
            "player1": list(resolution.pre_combat_policy_p1),
            "player2": list(resolution.pre_combat_policy_p2),
        },
    )
    details.setdefault(
        "soldierPolicies",
        {
            "player1": list(resolution.soldier_policy_p1),
            "player2": list(resolution.soldier_policy_p2),
        },
    )
    details.setdefault("warLocation", list(resolution.war_location))
    details.setdefault(
        "warLost",
        {
            "player1": list(resolution.war_lost_p1),
            "player2": list(resolution.war_lost_p2),
        },
    )
    details.setdefault(
        "logistics",
        {"player1": resolution.logistics_p1, "player2": resolution.logistics_p2},
    )
    details.setdefault("board", _board_payload(resolution.board))
    if "postCombatBoard" not in details:
        raise RuntimeError("结算明细缺少 postCombatBoard")
    details["postCombatBoard"] = _board_detail_payload(details["postCombatBoard"])
    if "logisticsByCell" not in details:
        raise RuntimeError("结算明细缺少 logisticsByCell")
    details["resultDisplayMs"] = int(result_display_ms)
    details["resultStartedAt"] = _isoformat_ms(result_started_at)
    details["resultEndsAt"] = _isoformat_ms(result_ends_at)
    details["resultTiming"] = dict(timing)
    return details


def _role_map(rows) -> dict[int, RoomParticipant]:
    return {row.role: row for row in rows}


def _timeout_cell_index(seed: int, total: int) -> int:
    return random.Random(seed).choice(range(total))


def _trial_parameter_payload(params: dict) -> dict:
    return {
        "initialSoldiersA": params["soldiersA"],
        "initialSoldiersB": params["soldiersB"],
        "reinforcementA": params["soldiersA"],
        "reinforcementB": params["soldiersB"],
        "sourceIndex": params["sourceIndex"],
    }


def _role_visuals(map_group: dict, role: int) -> list[dict]:
    selected = _role_map_definition(map_group, role)
    cells = selected["cells"]
    colors = selected.get("colors") or []
    return [
        {
            "color": colors[index] if index < len(colors) and isinstance(colors[index], str) else None,
            "backgroundAssetId": cell,
        }
        for index, cell in enumerate(cells)
    ]


class RuntimeManager:
    def __init__(self) -> None:
        self.connections: dict[str, dict[str, WebSocket]] = {}
        self._questionnaire_presence: dict[tuple[str, str], asyncio.TimerHandle] = {}
        self.last_activity: dict[str, dict[str, float]] = {}
        self.activity_warned: dict[str, set[str]] = {}
        self.visibility: dict[str, dict[str, bool]] = {}
        self._ticker: asyncio.Task | None = None
        self._engine_executor: ThreadPoolExecutor | None = None

    def _engine_pool(self) -> ThreadPoolExecutor:
        if self._engine_executor is None:
            self._engine_executor = ThreadPoolExecutor(
                max_workers=2, thread_name_prefix="moyo-engine"
            )
        return self._engine_executor

    async def _run_engine(self, function, *args, **kwargs):
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            self._engine_pool(), partial(function, *args, **kwargs)
        )

    def _set_result_display(
        self,
        state: dict,
        result: dict,
        *,
        started_at: datetime,
        ends_at: datetime,
        display_ms: int,
        timing: dict,
        paused: bool,
    ) -> None:
        if int(display_ms) <= 0:
            state["result"] = None
            state["result_started_at"] = None
            state["result_ends_at"] = None
            state["result_display_ms"] = 0
            state["result_timing"] = copy.deepcopy(timing)
            state["result_paused_remaining"] = None
            return
        state["result"] = copy.deepcopy(result)
        state["result_started_at"] = _isoformat_ms(started_at)
        state["result_display_ms"] = int(display_ms)
        state["result_timing"] = copy.deepcopy(timing)
        if paused:
            state["result_ends_at"] = None
            state["result_paused_remaining"] = float(round(display_ms))
        else:
            state["result_ends_at"] = _isoformat_ms(ends_at)
            state["result_paused_remaining"] = None

    def _clear_result_display(self, state: dict) -> None:
        state["result"] = None
        state["result_started_at"] = None
        state["result_ends_at"] = None
        state["result_display_ms"] = None
        state["result_timing"] = None
        state["result_paused_remaining"] = None

    def _pause_result_display(self, state: dict, now: datetime) -> None:
        if state.get("result") is None:
            return
        if _remaining_ms(state, "result_paused_remaining") is not None:
            return
        remaining_ms = _deadline_remaining_ms(state.get("result_ends_at"), now)
        if remaining_ms is None:
            return
        state["result_paused_remaining"] = float(round(remaining_ms))
        state["result_ends_at"] = None

    def _resume_result_display(self, state: dict, now: datetime) -> float | None:
        if state.get("result") is None:
            return None
        remaining_ms = _remaining_ms(state, "result_paused_remaining")
        if remaining_ms is None:
            return None
        remaining_ms = float(round(remaining_ms))
        if remaining_ms <= 0:
            self._clear_result_display(state)
            return 0.0
        ends_at = now + timedelta(milliseconds=remaining_ms)
        display_ms = state.get("result_display_ms")
        state["result_ends_at"] = _isoformat_ms(ends_at)
        if display_ms is not None and int(display_ms) > 0:
            state["result_started_at"] = _isoformat_ms(
                ends_at - timedelta(milliseconds=int(display_ms))
            )
        state["result_paused_remaining"] = None
        return remaining_ms

    def _clear_result_if_ended(self, state: dict, now: datetime) -> bool:
        if state.get("result") is None:
            return False
        if _remaining_ms(state, "result_paused_remaining") is not None:
            return False
        remaining_ms = _deadline_remaining_ms(state.get("result_ends_at"), now)
        if remaining_ms is not None and remaining_ms <= 0:
            self._clear_result_display(state)
            return True
        return False

    def questionnaire_heartbeat(self, room_id: str, participant_id: str) -> None:
        key = (room_id, participant_id)
        previous = self._questionnaire_presence.get(key)
        if previous:
            previous.cancel()
        self._questionnaire_presence[key] = asyncio.get_running_loop().call_later(
            35, self._questionnaire_presence.pop, key, None
        )

    def participant_online(self, row: RoomParticipant) -> bool:
        return row.participant_id in self.connections.get(row.room_id, {}) or (
            row.questionnaire_status != QUESTIONNAIRE_COMPLETED
            and (row.room_id, row.participant_id) in self._questionnaire_presence
        )

    def _touch_activity(self, room_id: str, participant_id: str) -> None:
        self.last_activity.setdefault(room_id, {})[participant_id] = time.monotonic()
        self.activity_warned.setdefault(room_id, set()).discard(participant_id)

    def _set_visibility(self, room_id: str, participant_id: str, visible: bool) -> None:
        self.visibility.setdefault(room_id, {})[participant_id] = visible
        if visible:
            self._touch_activity(room_id, participant_id)

    async def start(self) -> None:
        await self._recover_rooms()
        if self._ticker is None or self._ticker.done():
            self._ticker = asyncio.create_task(self._tick_loop())

    async def stop(self) -> None:
        if self._ticker is not None:
            self._ticker.cancel()
            try:
                await self._ticker
            except asyncio.CancelledError:
                pass
            self._ticker = None
        if self._engine_executor is not None:
            self._engine_executor.shutdown(wait=False, cancel_futures=True)
            self._engine_executor = None

    async def connect(self, participant, websocket: WebSocket) -> str | None:
        await websocket.accept()
        async with session_scope() as db:
            bookings = await db.execute(
                select(Booking)
                .join(Room, Room.id == Booking.room_id)
                .where(
                    Booking.participant_id == participant.id,
                    or_(
                        (Room.status != ROOM_ARCHIVED)
                        & Booking.status.in_((BOOKING_BOOKED, BOOKING_ATTENDED)),
                        (Room.status == ROOM_ARCHIVED) & (Booking.status == BOOKING_ATTENDED),
                    ),
                )
                .order_by(case((Room.status == ROOM_ARCHIVED, 1), else_=0), Room.starts_at.desc())
            )
            booking = bookings.scalars().first()
            if booking is None:
                await self._safe_send(
                    websocket,
                    {"type": "error", "code": "no_active_room", "message": "当前没有可进入的实验"},
                )
                await websocket.close(code=4404)
                return None
            room_id = booking.room_id

        async with room_lock(room_id):
            async with session_scope() as db:
                room = await db.get(Room, room_id)
                if room is None:
                    await self._safe_send(
                        websocket,
                        {"type": "error", "code": "no_active_room", "message": "当前没有可进入的实验"},
                    )
                    await websocket.close(code=4404)
                    return None
                if room.status == ROOM_ARCHIVED:
                    self.connections.setdefault(room_id, {})[participant.id] = websocket
                    await self._send_snapshot(db, room, participant.id)
                    await self._send_json(
                        room.id,
                        participant.id,
                        {"type": "room_archived", "roomId": room.id, **await self._archive_payload(db, room, participant.id)},
                    )
                    return room.id
                old = self.connections.get(room_id, {}).get(participant.id)
                self.connections.setdefault(room_id, {})[participant.id] = websocket
                self._touch_activity(room_id, participant.id)
                self.visibility.setdefault(room_id, {})[participant.id] = True
                if old is not None and old is not websocket:
                    await self._safe_close(old, 4000)
                state = _state(room)
                rows = await self._room_participant_rows(db, room.id)
                role_rows = _role_map(rows)
                now = utcnow()
                if room.status in (ROOM_PLAYING, ROOM_QUESTIONNAIRE):
                    await self._hydrate_result_from_turn(db, room, state, now)
                reconnected = participant.id in state["disconnected"]
                resumed = False
                if room.status == ROOM_INSTRUCTIONS:
                    state["disconnected"].pop(participant.id, None)
                    incomplete_ids = [
                        row.participant_id
                        for row in rows
                        if row.instruction_completed_at is None
                    ]
                    materials_ready = state["instruction"].get("materials_ready") or {}
                    resumable_ids = [
                        pid for pid in incomplete_ids if materials_ready.get(pid)
                    ]
                    if all(
                        pid in self.connections.get(room_id, {}) for pid in incomplete_ids
                    ):
                        self._resume_instruction_clocks(state, resumable_ids, now)
                    await self._persist_instruction_seconds(db, room, role_rows, state)
                elif room.status == ROOM_PLAYING:
                    state["disconnected"].pop(participant.id, None)
                    if self._all_connected(room.id, role_rows):
                        self._resume_game_clock(state, now, room)
                        resumed = True
                if reconnected:
                    add_event(db, room, "reconnect", participant.id, {"phase": state["phase"]})
                _save_state(room, state)
                await db.commit()
                await self._send_snapshot(db, room, participant.id)
                await self._broadcast_partner_state(db, room)
                if (
                    resumed
                    and state.get("result") is not None
                    and state.get("result_ends_at") is not None
                ):
                    for row in rows:
                        if row.participant_id == participant.id:
                            continue
                        if row.participant_id in self.connections.get(room.id, {}):
                            await self._send_snapshot(db, room, row.participant_id)
                if resumed and state["phase"] == PHASE_TURN:
                    await self._broadcast_turn(db, room, state)
                elif resumed and state["phase"] == PHASE_REST:
                    await self._broadcast_rest(db, room, state)
                return room.id

    async def disconnect(self, participant, websocket: WebSocket) -> None:
        for room_id, connections in list(self.connections.items()):
            if connections.get(participant.id) is not websocket:
                continue
            async with room_lock(room_id):
                async with session_scope() as db:
                    room = await db.get(Room, room_id)
                    if room is None or room.status == ROOM_ARCHIVED:
                        connections.pop(participant.id, None)
                        return
                    connections.pop(participant.id, None)
                    if not connections:
                        self.connections.pop(room_id, None)
                    state = _state(room)
                    now = utcnow()
                    rows = await self._room_participant_rows(db, room.id)
                    participant_row = next(
                        (row for row in rows if row.participant_id == participant.id), None
                    )
                    payload = {"phase": state["phase"]}
                    if room.status in (ROOM_INSTRUCTIONS, ROOM_PLAYING):
                        if participant_row is not None:
                            payload["role"] = participant_row.role
                        if room.status == ROOM_PLAYING:
                            payload["trialIndex"] = state["trial_index"]
                            payload["round"] = state["round"]
                        due = now + timedelta(seconds=room.reconnect_window_seconds)
                        state["disconnected"][participant.id] = isoformat_utc(due)
                        if room.status == ROOM_INSTRUCTIONS:
                            self._pause_instruction_clocks(state, now)
                        else:
                            self._pause_game_clock(state)
                        add_event(db, room, "disconnect", participant.id, payload)
                    _save_state(room, state)
                    await db.commit()
                    await self._broadcast_partner_state(db, room)
            return
        return

    async def handle(
        self, participant, message: dict, websocket: WebSocket | None = None
    ) -> None:
        message_type = message.get("type")
        if message_type in ("activity", "visibility"):
            room_id = message.get("roomId")
            if not room_id:
                return
            if self.connections.get(room_id, {}).get(participant.id) is not websocket:
                return
            if message_type == "activity":
                self._touch_activity(room_id, participant.id)
            else:
                self._set_visibility(room_id, participant.id, message.get("visible") is True)
            return
        if message_type == "ping":
            room_id = message.get("roomId")
            websocket = None
            if room_id:
                websocket = self.connections.get(room_id, {}).get(participant.id)
            if websocket is None:
                for connections in self.connections.values():
                    websocket = connections.get(participant.id)
                    if websocket is not None:
                        break
            if websocket is not None:
                await self._safe_send(websocket, {"type": "pong", "serverNow": _isoformat_ms(utcnow())})
            return
        if message_type not in (
            "enter_room",
            "start_matching",
            "exit_room",
            "instruction_ready",
            "instruction_complete",
            "comprehension_submit",
            "enter_game",
            "submit_selection",
            "begin_selection_edit",
            "rest_ready",
        ):
            await self._send_error(participant.id, None, "unknown_message", "未知消息类型")
            return
        async with session_scope() as db:
            bookings = await db.execute(
                select(Booking)
                .join(Room, Room.id == Booking.room_id)
                .where(
                    Booking.participant_id == participant.id,
                    Booking.status.in_((BOOKING_BOOKED, BOOKING_ATTENDED)),
                    Room.status != ROOM_ARCHIVED,
                )
                .order_by(Room.starts_at.desc())
            )
            booking = bookings.scalars().first()
            if booking is None:
                await self._send_error(participant.id, None, "no_active_room", "当前没有可进入的实验")
                return
            room_id = booking.room_id
        if websocket is not None and self.connections.get(room_id, {}).get(participant.id) is not websocket:
            return
        async with room_lock(room_id):
            async with session_scope() as db:
                room = await db.get(Room, room_id)
                booking = await db.get(Booking, booking.id)
                if room is None or room.status == ROOM_ARCHIVED:
                    await self._send_error(
                        participant.id, room_id, "room_archived", "本次实验已结束"
                    )
                    return
                requested_room = message.get("roomId")
                if requested_room is not None and requested_room != room.id:
                    await self._send_error(participant.id, room_id, "room_mismatch", "实验信息不匹配，请返回首页重新进入")
                    return
                self._touch_activity(room_id, participant.id)
                if message_type == "enter_room":
                    await self._handle_enter_room(db, room, booking, participant)
                elif message_type == "start_matching":
                    await self._handle_start_matching(db, room, participant)
                elif message_type == "exit_room":
                    await self._handle_exit(db, room, participant)
                elif message_type == "instruction_ready":
                    await self._handle_instruction_ready(db, room, participant)
                elif message_type == "instruction_complete":
                    await self._handle_instruction_complete(db, room, participant)
                elif message_type == "comprehension_submit":
                    await self._handle_comprehension_submit(db, room, participant, message)
                elif message_type == "enter_game":
                    await self._handle_enter_game(db, room, participant)
                elif message_type == "submit_selection":
                    await self._handle_submit(db, room, participant, message)
                elif message_type == "begin_selection_edit":
                    await self._handle_begin_selection_edit(db, room, participant, message)
                elif message_type == "rest_ready":
                    await self._handle_rest_ready(db, room, participant)

    async def _handle_enter_room(self, db: AsyncSession, room: Room, booking: Booking, participant) -> None:
        if room.status in (ROOM_OPEN, ROOM_FULL):
            if utcnow() < room.starts_at:
                await self._send_error(participant.id, room.id, "not_started", "实验尚未开始")
                return
            await transition_to_waiting(db, room)
        if room.status in (ROOM_WAITING, ROOM_INSTRUCTIONS, ROOM_PLAYING, ROOM_QUESTIONNAIRE):
            await mark_attended(db, room, booking)
        state = _state(room)
        if room.status == ROOM_WAITING:
            state["phase"] = PHASE_WAITING
            self._ensure_wait_timer(db, room)
        elif room.status == ROOM_INSTRUCTIONS:
            state["phase"] = PHASE_INSTRUCTIONS
        elif room.status == ROOM_PLAYING and state["phase"] is None:
            state["phase"] = PHASE_TURN
        _save_state(room, state)
        await db.commit()
        await self._send_snapshot(db, room, participant.id)
        await self._broadcast_partner_state(db, room)

    async def _handle_start_matching(self, db: AsyncSession, room: Room, participant) -> None:
        await transition_to_waiting(db, room)
        if room.status != ROOM_WAITING:
            await self._send_error(participant.id, room.id, "invalid_state", "当前状态不能开始匹配")
            return
        bookings = await self._active_bookings(db, room.id)
        if len(bookings) != 2:
            add_event(db, room, "partner_absent", participant.id, {"reason": "partner_missing"})
            await db.commit()
            await self._send_error(participant.id, room.id, "partner_missing", "另一名参与者尚未进入实验。")
            return
        if any(booking.status != BOOKING_ATTENDED for booking in bookings):
            add_event(db, room, "partner_absent", participant.id, {"reason": "not_entered"})
            await db.commit()
            await self._send_error(participant.id, room.id, "partner_absent", "另一名参与者尚未进入实验。")
            await self._broadcast_partner_state(db, room)
            return
        participants = [booking.participant_id for booking in bookings]
        if any(pid not in self.connections.get(room.id, {}) for pid in participants):
            add_event(db, room, "partner_absent", participant.id, {"reason": "offline"})
            await db.commit()
            await self._send_error(
                participant.id,
                room.id,
                "partner_absent",
                "另一名参与者当前不在线，请等待其重新连接。",
            )
            await self._broadcast_partner_state(db, room)
            return
        state = _state(room)
        if participant.id not in state["start_requests"]:
            state["start_requests"].append(participant.id)
        add_event(db, room, "start_matching", participant.id)
        if set(state["start_requests"]) >= set(participants):
            await self._assign_roles_and_start_instructions(db, room, state, bookings)
        else:
            _save_state(room, state)
            await db.commit()
            await self._broadcast_partner_state(db, room)

    async def _assign_roles_and_start_instructions(
        self, db: AsyncSession, room: Room, state: dict, bookings: list[Booking]
    ) -> None:
        existing_query = await db.execute(select(RoomParticipant).where(RoomParticipant.room_id == room.id))
        existing = list(existing_query.scalars().all())
        if not existing:
            ordered = sorted(bookings, key=lambda item: item.created_at)
            if secrets.randbelow(2) == 0:
                role_assignment = [(1, ordered[0]), (2, ordered[1])]
            else:
                role_assignment = [(2, ordered[0]), (1, ordered[1])]
            used_codes: set[str] = set()
            for role, booking in role_assignment:
                code = new_analysis_code()
                while code in used_codes:
                    code = new_analysis_code()
                used_codes.add(code)
                row = RoomParticipant(
                    room_id=room.id,
                    participant_id=booking.participant_id,
                    role=role,
                    analysis_code=code,
                    questionnaire_status=QUESTIONNAIRE_NOT_STARTED,
                )
                db.add(row)
                add_event(db, room, "role_assigned", booking.participant_id, {"role": role})
            await db.flush()
        await lock_config(db, room)
        state["phase"] = PHASE_INSTRUCTIONS
        state["start_requests"] = []
        state["instruction"] = {
            "accumulated": {},
            "connected_since": {},
            "materials_ready": {},
            "saved_at": isoformat_utc(utcnow()),
        }
        state["disconnected"] = {}
        rows = await self._room_participant_rows(db, room.id)
        # 无操作计时只从进入指导语开始，不继承等待阶段的时间。
        # 阅读计时在参与者报告材料加载完成后启动。
        for row in rows:
            self._touch_activity(room.id, row.participant_id)
        now = utcnow()
        for row in rows:
            row.instruction_started_at = row.instruction_started_at or now
            state["instruction"]["accumulated"][row.participant_id] = row.instruction_connected_seconds
            add_event(db, room, "instruction_started", row.participant_id)
        _save_state(room, state)
        await db.commit()
        for row in rows:
            await self._send_snapshot(db, room, row.participant_id)
            await self._send_json(
                room.id,
                row.participant_id,
                {
                    "type": "instruction_state",
                    "roomId": room.id,
                    "instruction": await self._instruction_payload(db, room, state, row, rows),
                },
            )
        await self._broadcast_partner_state(db, room)

    async def _handle_instruction_ready(self, db: AsyncSession, room: Room, participant) -> None:
        if room.status != ROOM_INSTRUCTIONS:
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            return
        state = _state(room)
        materials_ready = state["instruction"].setdefault("materials_ready", {})
        if not materials_ready.get(participant.id):
            materials_ready[participant.id] = True
            if (
                row.instruction_completed_at is None
                and not state["disconnected"]
                and participant.id in self.connections.get(room.id, {})
            ):
                state["instruction"]["connected_since"][participant.id] = isoformat_utc(utcnow())
            add_event(db, room, "instruction_materials_ready", participant.id)
            _save_state(room, state)
            await db.commit()
        await self._send_json(
            room.id,
            participant.id,
            {
                "type": "instruction_state",
                "roomId": room.id,
                "instruction": await self._instruction_payload(db, room, state, row, rows),
            },
        )

    async def _handle_instruction_complete(self, db: AsyncSession, room: Room, participant) -> None:
        if room.status != ROOM_INSTRUCTIONS:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不在指导语阶段")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            await self._send_error(participant.id, room.id, "not_in_room", "你不属于本次实验")
            return
        state = _state(room)
        if row.instruction_completed_at is not None:
            _save_state(room, state)
            await db.commit()
            await self._send_snapshot(db, room, participant.id)
            return
        elapsed = self._instruction_elapsed(state, participant.id, utcnow())
        min_seconds = room.config_snapshot["instructions"][f"player{row.role}"]["minReadingSeconds"]
        if elapsed < min_seconds:
            await self._send_error(
                participant.id,
                room.id,
                "reading_incomplete",
                f"请继续阅读，剩余 {max(0, min_seconds - int(elapsed))} 秒",
            )
            return
        row.instruction_completed_at = utcnow()
        row.instruction_connected_seconds = int(elapsed)
        self._accumulate_instruction_seconds(state, participant.id, utcnow())
        state["instruction"]["connected_since"].pop(participant.id, None)
        add_event(db, room, "instruction_completed", participant.id)
        _save_state(room, state)
        await db.commit()
        await self._send_snapshot(db, room, participant.id)
        await self._broadcast_partner_state(db, room)
        for role_row in rows:
            await self._send_json(
                room.id,
                role_row.participant_id,
                {
                    "type": "instruction_state",
                    "roomId": room.id,
                    "instruction": await self._instruction_payload(db, room, state, role_row, rows),
                },
            )

    def _comprehension_questions(self, room: Room, role: int) -> list[dict]:
        snapshot = room.config_snapshot or {}
        instruction = (snapshot.get("instructions") or {}).get(f"player{role}") or {}
        return instruction.get("comprehensionQuestions") or []

    def _participant_ready(self, room: Room, row: RoomParticipant) -> bool:
        return participant_ready(
            self._comprehension_questions(room, row.role),
            row.instruction_completed_at,
            row.comprehension_passed_at,
        )

    async def _comprehension_attempts(
        self, db: AsyncSession, room_participant_id: str
    ) -> list[ComprehensionAttempt]:
        rows = await db.execute(
            select(ComprehensionAttempt)
            .where(ComprehensionAttempt.room_participant_id == room_participant_id)
            .order_by(ComprehensionAttempt.attempt_number)
        )
        return list(rows.scalars().all())

    async def _handle_comprehension_submit(
        self, db: AsyncSession, room: Room, participant, message: dict
    ) -> None:
        if room.status != ROOM_INSTRUCTIONS:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不在指导语阶段")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            await self._send_error(participant.id, room.id, "not_in_room", "你不属于本次实验")
            return
        if row.instruction_completed_at is None:
            await self._send_error(
                participant.id, room.id, "reading_incomplete", "请先完成阅读指导语"
            )
            return
        questions = self._comprehension_questions(room, row.role)
        if not questions:
            await self._send_error(
                participant.id, room.id, "no_comprehension", "本次实验没有理解测验"
            )
            return
        state = _state(room)
        if row.comprehension_passed_at is not None:
            _save_state(room, state)
            await db.commit()
            await self._send_snapshot(db, room, participant.id)
            await self._send_json(
                room.id,
                participant.id,
                {
                    "type": "instruction_state",
                    "roomId": room.id,
                    "instruction": await self._instruction_payload(db, room, state, row, rows),
                },
            )
            return
        client_msg_id = message.get("clientMsgId")
        if not isinstance(client_msg_id, str) or not client_msg_id.strip():
            await self._send_error(
                participant.id, room.id, "invalid_message", "提交标识缺失，请重试"
            )
            return
        existing = await db.execute(
            select(ComprehensionAttempt).where(
                ComprehensionAttempt.room_participant_id == row.id,
                ComprehensionAttempt.client_msg_id == client_msg_id,
            )
        )
        if existing.scalars().first() is not None:
            _save_state(room, state)
            await db.commit()
            await self._send_snapshot(db, room, participant.id)
            return
        try:
            graded, passed = grade_answers(questions, message.get("answers"))
        except ComprehensionValidationError as exc:
            await self._send_error(
                participant.id, room.id, "invalid_answers", str(exc)
            )
            return
        attempts = await self._comprehension_attempts(db, row.id)
        attempt = ComprehensionAttempt(
            room_id=room.id,
            room_participant_id=row.id,
            attempt_number=len(attempts) + 1,
            client_msg_id=client_msg_id.strip(),
            answers_json=graded["answers"],
            results_json=graded["results"],
            passed=passed,
            submitted_at=utcnow(),
        )
        db.add(attempt)
        if passed:
            row.comprehension_passed_at = attempt.submitted_at
        add_event(
            db,
            room,
            "comprehension_submitted",
            participant.id,
            {
                "attempt": attempt.attempt_number,
                "correctCount": sum(
                    1 for result in graded["results"].values() if result["correct"]
                ),
                "total": len(questions),
                "passed": passed,
            },
        )
        _save_state(room, state)
        await db.commit()
        await self._send_snapshot(db, room, participant.id)
        await self._broadcast_partner_state(db, room)
        for role_row in rows:
            await self._send_json(
                room.id,
                role_row.participant_id,
                {
                    "type": "instruction_state",
                    "roomId": room.id,
                    "instruction": await self._instruction_payload(db, room, state, role_row, rows),
                },
            )

    async def _handle_enter_game(self, db: AsyncSession, room: Room, participant) -> None:
        if room.status != ROOM_INSTRUCTIONS:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不能进入实验")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None or not self._participant_ready(room, row):
            await self._send_error(
                participant.id,
                room.id,
                "instruction_incomplete",
                "请先完成阅读指导语和理解测验",
            )
            return
        if any(not self._participant_ready(room, item) for item in rows):
            await self._send_error(
                participant.id,
                room.id,
                "partner_instruction",
                "另一名参与者尚未完成指导语",
            )
            return
        state = _state(room)
        if participant.id not in state["enter_requests"]:
            state["enter_requests"].append(participant.id)
        if set(state["enter_requests"]) >= {item.participant_id for item in rows}:
            await self._begin_game(db, room, state)
        else:
            _save_state(room, state)
            await db.commit()
            await self._broadcast_partner_state(db, room)

    async def _handle_exit(self, db: AsyncSession, room: Room, participant) -> None:
        if room.status == ROOM_WAITING:
            bookings = await self._active_bookings(db, room.id)
            if sum(1 for booking in bookings if booking.status == BOOKING_ATTENDED) >= 2:
                await self._send_error(
                    participant.id, room.id, "partner_present", "另一名参与者已到场，不能退出实验"
                )
                return
        elif room.status not in (ROOM_INSTRUCTIONS, ROOM_PLAYING):
            await self._send_error(participant.id, room.id, "invalid_state", "当前状态不能退出")
            return
        add_event(db, room, "participant_exited", participant.id, {"reason": "manual"})
        await archive_room(db, room, ARCHIVE_ABANDONED)
        await db.commit()
        await self._notify_archived(db, room)

    async def _upsert_turn_submission(
        self,
        db: AsyncSession,
        trial: GameTrial,
        row: RoomParticipant,
        round_number: int,
        cells: list[int],
        segments,
        client_msg_id: str,
        submitted_at: datetime,
    ) -> None:
        existing = (
            await db.execute(
                select(TurnSubmission).where(
                    TurnSubmission.game_trial_id == trial.id,
                    TurnSubmission.room_participant_id == row.id,
                    TurnSubmission.round == round_number,
                    TurnSubmission.accepted.is_(True),
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            db.add(
                TurnSubmission(
                    game_trial_id=trial.id,
                    room_participant_id=row.id,
                    client_msg_id=client_msg_id,
                    round=round_number,
                    cells_json=cells,
                    segments_json=segments,
                    source=SELECTION_MANUAL,
                    submitted_at=submitted_at,
                    accepted=True,
                )
            )
            return
        existing.client_msg_id = client_msg_id
        existing.cells_json = cells
        existing.segments_json = segments
        existing.source = SELECTION_MANUAL
        existing.submitted_at = submitted_at

    async def _handle_submit(self, db: AsyncSession, room: Room, participant, message: dict) -> None:
        if room.status != ROOM_PLAYING:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不在对局中")
            return
        state = _state(room)
        if state["phase"] != PHASE_TURN:
            await self._send_error(participant.id, room.id, "invalid_phase", "当前不在回合阶段")
            return
        if message.get("trialIndex") != state["trial_index"] or message.get("round") != state["round"]:
            await self._send_error(participant.id, room.id, "stale_round", "回合已过期")
            return
        if _result_display_unfinished(state, utcnow()):
            await self._send_error(participant.id, room.id, "invalid_phase", "结算展示尚未结束")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            await self._send_error(participant.id, room.id, "not_in_room", "你不属于本次实验")
            return
        role_key = str(row.role)
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        client_msg_id = str(message.get("clientMsgId") or secrets.token_hex(8))
        existing = state["submissions"].get(role_key)
        applied_ids = _submission_msg_ids(existing)
        if client_msg_id in applied_ids:
            await self._send_snapshot(db, room, participant.id)
            return
        if _turn_deadline_expired(state, utcnow()):
            await self._send_error(participant.id, room.id, "stale_round", "回合已过期")
            return
        rows_count = state["board"]["rows"]
        cols_count = state["board"]["cols"]
        if rules["selectionMode"] == SELECTION_MODE_CONTINUOUS:
            if "cells" in message:
                await self._send_error(
                    participant.id, room.id, "invalid_selection", "连续模式只接受 segments"
                )
                return
            segments = message.get("segments")
            if not isinstance(segments, list):
                await self._send_error(
                    participant.id, room.id, "invalid_selection", "segments 必须是数组"
                )
                return
            validation_rules = {**rules, "selectionLimit": None}
            try:
                expanded = validate_segments(segments, rows_count, cols_count, validation_rules)
            except ValueError as exc:
                await self._send_error(participant.id, room.id, "invalid_selection", str(exc))
                return
            limit = rules["selectionLimit"]
            if limit is not None and len(segments) > limit:
                await self._send_error(
                    participant.id,
                    room.id,
                    "selection_limit_exceeded",
                    f"每回合最多选择 {limit} 条集合区",
                )
                return
            valid_cells = sorted(int(cell) for cell in expanded)
            stored_segments = copy.deepcopy(segments)
        else:
            if "segments" in message:
                await self._send_error(
                    participant.id, room.id, "invalid_selection", "离散模式只接受 cells"
                )
                return
            cells = message.get("cells")
            if not isinstance(cells, list):
                await self._send_error(participant.id, room.id, "invalid_selection", "至少选择一个格子")
                return
            try:
                valid_cells = valid_selection(cells, rows_count, cols_count)
            except ValueError as exc:
                await self._send_error(participant.id, room.id, "invalid_selection", str(exc))
                return
            try:
                validate_selection_limit(valid_cells, rules["selectionLimit"])
            except ValueError as exc:
                await self._send_error(
                    participant.id, room.id, "selection_limit_exceeded", str(exc)
                )
                return
            stored_segments = None
        trial = await self._current_trial(db, room.id, state["trial_index"])
        if trial is None:
            await self._send_error(participant.id, room.id, "invalid_state", "实验数据异常，请返回首页重新进入")
            return
        normalized_weights = (
            _normalized_weights(stored_segments, rules["weightMode"])
            if rules["selectionMode"] == SELECTION_MODE_CONTINUOUS
            else []
        )
        now = utcnow()
        await self._upsert_turn_submission(
            db,
            trial=trial,
            row=row,
            round_number=state["round"],
            cells=valid_cells,
            segments=stored_segments,
            client_msg_id=client_msg_id,
            submitted_at=now,
        )
        state["submissions"][role_key] = {
            "cells": valid_cells,
            "segments": stored_segments,
            "normalizedWeights": normalized_weights,
            "source": SELECTION_MANUAL,
            "clientMsgId": client_msg_id,
            "clientMsgIds": [*applied_ids, client_msg_id],
            "editing": False,
            "at": isoformat_utc(now),
        }
        _save_state(room, state)
        if len(state["submissions"]) == 2 and not _any_editing(state):
            outcome = await self._resolve_current_round(db, room, state)
            _save_state(room, state)
            await db.commit()
            await self._broadcast_resolution(db, room, state, outcome)
        else:
            await db.flush()
            await db.commit()
            await self._broadcast_turn(db, room, state)

    async def _handle_begin_selection_edit(
        self, db: AsyncSession, room: Room, participant, message: dict
    ) -> None:
        if room.status != ROOM_PLAYING:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不在对局中")
            return
        state = _state(room)
        if state["phase"] != PHASE_TURN:
            await self._send_error(participant.id, room.id, "invalid_phase", "当前不在回合阶段")
            return
        if message.get("trialIndex") != state["trial_index"] or message.get("round") != state["round"]:
            await self._send_error(participant.id, room.id, "stale_round", "回合已过期")
            return
        now = utcnow()
        if _result_display_unfinished(state, now):
            await self._send_error(participant.id, room.id, "invalid_phase", "结算展示尚未结束")
            return
        if _turn_deadline_expired(state, now):
            await self._send_error(participant.id, room.id, "stale_round", "回合已过期")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            await self._send_error(participant.id, room.id, "not_in_room", "你不属于本次实验")
            return
        client_msg_id = message.get("clientMsgId")
        if not isinstance(client_msg_id, str) or not client_msg_id.strip():
            await self._send_error(participant.id, room.id, "invalid_message", "编辑标识缺失，请重试")
            return
        client_msg_id = client_msg_id.strip()
        role_key = str(row.role)
        entry = state["submissions"].get(role_key)
        if not isinstance(entry, dict):
            await self._send_error(participant.id, room.id, "invalid_state", "请先提交选择后再修改")
            return
        applied_ids = _submission_msg_ids(entry)
        if client_msg_id not in applied_ids:
            entry["editing"] = True
            entry["clientMsgIds"] = [*applied_ids, client_msg_id]
            _save_state(room, state)
            await db.commit()
        await self._send_json(
            room.id,
            participant.id,
            {
                "type": "selection_edit_started",
                "roomId": room.id,
                "trialIndex": state["trial_index"],
                "round": state["round"],
                "clientMsgId": client_msg_id,
                "selectionEditing": _submission_editing(state, role_key),
            },
        )

    async def _handle_rest_ready(self, db: AsyncSession, room: Room, participant) -> None:
        if room.status != ROOM_PLAYING or _state(room)["phase"] != PHASE_REST:
            await self._send_error(participant.id, room.id, "invalid_state", "当前不在休息阶段")
            return
        rows = await self._room_participant_rows(db, room.id)
        row = next((item for item in rows if item.participant_id == participant.id), None)
        if row is None:
            return
        state = _state(room)
        if _result_display_unfinished(state, utcnow()):
            await self._send_error(participant.id, room.id, "invalid_phase", "结算展示尚未结束")
            return
        state["rest_ready"][str(row.role)] = True
        if len(state["rest_ready"]) == 2 and all(state["rest_ready"].values()):
            await self._start_next_trial(db, room, state)
            await db.commit()
            await self._broadcast_trial_start(db, room, state)
        else:
            _save_state(room, state)
            await db.commit()
            await self._broadcast_partner_state(db, room)
            await self._broadcast_rest(db, room, state)

    async def _begin_game(self, db: AsyncSession, room: Room, state: dict) -> None:
        map_group = self._map_group(room)
        seed = secrets.randbits(63)
        plan = generate_trial_plan(
            map_group["profile"]["rows"],
            map_group["practiceTrials"],
            map_group["formalTrials"],
            map_group["randomizeFormal"],
            seed,
        )
        room.trial_plan_json = {
            "seed": seed_to_hex(seed),
            "order": [entry.source_index for entry in plan],
            "generatedAt": isoformat_utc(utcnow()),
        }
        room.status = ROOM_PLAYING
        state["phase"] = PHASE_TURN
        state["trial_index"] = 0
        state["enter_requests"] = []
        # 进入正式对局时重新开始无操作计时。
        for participant_id in self.connections.get(room.id, {}):
            self._touch_activity(room.id, participant_id)
        now = utcnow()
        connected = set(self.connections.get(room.id, {}))
        state["disconnected"] = {
            participant_id: due
            for participant_id, due in state["disconnected"].items()
            if participant_id not in connected
        }
        for row in await self._room_participant_rows(db, room.id):
            if row.participant_id not in connected and row.participant_id not in state["disconnected"]:
                state["disconnected"][row.participant_id] = isoformat_utc(
                    now + timedelta(seconds=room.reconnect_window_seconds)
                )
        add_event(db, room, "game_started")
        await self._start_next_trial(db, room, state)
        await db.commit()
        await self._broadcast_trial_start(db, room, state, announce_game_start=True)

    async def _start_next_trial(self, db: AsyncSession, room: Room, state: dict) -> None:
        map_group = self._map_group(room)
        order = room.trial_plan_json["order"]
        if state["phase"] == PHASE_REST:
            rows = await self._room_participant_rows(db, room.id)
            for row in rows:
                await self._send_json(
                    room.id,
                    row.participant_id,
                    {
                        "type": "rest_complete",
                        "roomId": room.id,
                        "trialIndex": state["trial_index"],
                        "round": state["round"],
                    },
                )
        trial_index = 0 if state["phase"] != PHASE_REST else state["trial_index"] + 1
        if trial_index >= len(order):
            self._clear_result_display(state)
            await self._enter_questionnaire(db, room, state)
            return
        source_index = order[trial_index]
        params = self._trial_params(room, trial_index)
        rules = _rules_for(map_group)
        board = initial_board(
            map_group["rows"],
            map_group["cols"],
            map_group["spawns"]["A"],
            map_group["spawns"]["B"],
            params["soldiersA"],
            params["soldiersB"],
        )
        seed_hex = room.trial_plan_json["seed"]
        mechanics = dict(ENGINE_MECHANICS)
        mechanics["rules"] = copy.deepcopy(rules)
        mechanics.update(copy.deepcopy(rules))
        if rules["selectionMode"] == SELECTION_MODE_CONTINUOUS:
            mechanics["movement"] = "continuous"
            mechanics["frontAllocation"] = rules["weightMode"]
            mechanics["solver"] = "scipy.optimize.linprog/simplex"
            mechanics["solverMethod"] = "simplex"
            mechanics["scipyVersion"] = scipy.__version__
        if rules["logisticsMode"] != LOGISTICS_MODE_OFF:
            mechanics["logistics"] = rules["logisticsMode"]
        engine_version = (
            ENGINE_VERSION if _rule_profile_bound(map_group) else LEGACY_ENGINE_VERSION
        )
        if engine_version >= 3:
            mechanics["retreat"] = "adjacent_simultaneous"
        trial = GameTrial(
            room_id=room.id,
            trial_index=trial_index,
            game_number=trial_index + 1,
            source_index=source_index,
            is_practice=params["isPractice"],
            formal_trial=params["formalTrial"],
            params_json={
                "soldiersA": params["soldiersA"],
                "soldiersB": params["soldiersB"],
                "sourceIndex": source_index,
            },
            seed=seed_hex,
            engine_version=str(engine_version),
            mechanics_json=mechanics,
            initial_state_json=_board_payload(board),
            started_at=utcnow(),
        )
        db.add(trial)
        await db.flush()
        db.add(
            Turn(
                game_trial_id=trial.id,
                round=0,
                turn_seed=None,
                selections_json={"player1": [], "player2": []},
                pre_combat_policy_json={"player1": [], "player2": []},
                movements_json={"player1": [], "player2": []},
                policy_json={"player1": [], "player2": []},
                board_json=_board_payload(board),
                war_json={"location": []},
                losses_json={"player1": [], "player2": []},
                logistics_json={"player1": 0, "player2": 0},
                num_of_war=0,
                selection_sources_json={"player1": None, "player2": None},
                auto_selected_json={"player1": False, "player2": False},
                forced=False,
            )
        )
        _, turn_seconds = self._trial_settings(room, trial_index)
        state["phase"] = PHASE_TURN
        state["trial_index"] = trial_index
        state["round"] = 1
        state["submissions"] = {}
        self._clear_result_display(state)
        turn_deadline = utcnow() + timedelta(milliseconds=turn_seconds * 1000)
        self._set_turn_deadline(state, turn_deadline, paused_ms=turn_seconds * 1000)
        state["turn_generation"] = state.get("turn_generation", 0) + 1
        state["recovery_count"] = 0
        state["rest_deadline"] = None
        state["rest_paused_remaining"] = None
        state["rest_ready"] = {}
        state["last_real_selections"] = {}
        state["board"] = _board_payload(board)
        state["num_of_war"] = 0
        state["trial_started_at"] = isoformat_utc(utcnow())
        add_event(
            db,
            room,
            "trial_started",
            payload={
                "trialIndex": trial_index,
                "sourceIndex": source_index,
                "isPractice": params["isPractice"],
            },
        )
        if state["turn_deadline"] is not None:
            self._record_timer(db, room, "turn", turn_deadline)
        _save_state(room, state)
        await db.flush()

    async def _resolve_current_round(
        self, db: AsyncSession, room: Room, state: dict, *, allow_editing: bool = False
    ) -> dict:
        if not allow_editing and _any_editing(state):
            raise RuntimeError("回合仍在编辑中，拒绝结算")
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        presentation = _presentation_for(map_group, rules)
        board = _board_from_payload(state["board"])
        trial_index = state["trial_index"]
        params = self._trial_params(room, trial_index)
        if params is None:
            raise RuntimeError("当前对局计划不存在")
        turn_cap, turn_seconds = self._trial_settings(room, trial_index)
        grids = self._reinforcement_grids(map_group, params)
        submission_a = state["submissions"].get("1")
        submission_b = state["submissions"].get("2")
        if submission_a is None or submission_b is None:
            raise RuntimeError("resolve_current_round 需要双方提交")
        round_number = state["round"]
        generation = state["turn_generation"]
        trial = await self._current_trial(db, room.id, trial_index)
        if trial is None:
            raise RuntimeError("当前对局记录不存在")
        seed = turn_seed(
            seed_from_hex(room.trial_plan_json["seed"]),
            trial_index,
            round_number,
            state["recovery_count"],
        )
        segments_a = copy.deepcopy(submission_a.get("segments"))
        segments_b = copy.deepcopy(submission_b.get("segments"))
        engine_rules = copy.deepcopy(rules)
        engine_cells_a = tuple(int(cell) for cell in submission_a["cells"])
        engine_cells_b = tuple(int(cell) for cell in submission_b["cells"])
        engine_segments_a = (
            tuple(copy.deepcopy(item) for item in segments_a)
            if segments_a is not None
            else None
        )
        engine_segments_b = (
            tuple(copy.deepcopy(item) for item in segments_b)
            if segments_b is not None
            else None
        )
        max_selection_cells = (
            engine_rules["selectionLimit"]
            if engine_rules["selectionMode"] == SELECTION_MODE_DISCRETE
            else None
        )
        try:
            resolution = await self._run_engine(
                resolve_turn,
                board,
                engine_cells_a,
                engine_cells_b,
                seed=int(seed),
                base_a_index=int(map_group["spawns"]["A"]),
                base_b_index=int(map_group["spawns"]["B"]),
                reinforcement_a=tuple(int(value) for value in grids[0]),
                reinforcement_b=tuple(int(value) for value in grids[1]),
                max_selection_cells=max_selection_cells,
                rules=engine_rules,
                segments_a=engine_segments_a,
                segments_b=engine_segments_b,
                engine_version=int(trial.engine_version or LEGACY_ENGINE_VERSION),
            )
        except Exception:
            logger.exception(
                "turn resolution failed room=%s trial=%s round=%s",
                room.id,
                trial_index,
                round_number,
            )
            raise
        if (
            room.status != ROOM_PLAYING
            or state.get("phase") != PHASE_TURN
            or state.get("trial_index") != trial_index
            or state.get("round") != round_number
            or state.get("turn_generation") != generation
            or "1" not in state["submissions"]
            or "2" not in state["submissions"]
            or (not allow_editing and _any_editing(state))
        ):
            raise RuntimeError("回合状态已变化，拒绝提交结算结果")
        existing_turn = await db.execute(
            select(Turn.id).where(
                Turn.game_trial_id == trial.id,
                Turn.round == round_number,
            )
        )
        if existing_turn.scalars().first() is not None:
            raise RuntimeError("该回合已结算，拒绝重复入库")
        result_started_at = utcnow()
        result_display_ms, timing = result_timing(
            presentation,
            has_combat=bool(resolution.war_location),
            has_loss=resolution.logistics_p1 > 0 or resolution.logistics_p2 > 0,
        )
        result_ends_at = result_started_at + timedelta(milliseconds=result_display_ms)
        selections = {
            "player1": submission_a["cells"],
            "player2": submission_b["cells"],
        }
        details = _build_resolution_details(
            resolution,
            rules=rules,
            segments_a=segments_a,
            segments_b=segments_b,
            selections=selections,
            result_started_at=result_started_at,
            result_ends_at=result_ends_at,
            result_display_ms=result_display_ms,
            timing=timing,
            forced=False,
        )
        post_combat_board = details["postCombatBoard"]
        logistics_by_cell = {
            "player1": _logistics_by_cell_for_role(details, 1, post_combat_board),
            "player2": _logistics_by_cell_for_role(details, 2, post_combat_board),
        }
        state["num_of_war"] += len(resolution.war_location)
        db.add(
            Turn(
                game_trial_id=trial.id,
                round=round_number,
                turn_seed=seed_to_hex(seed),
                selections_json=selections,
                pre_combat_policy_json={
                    "player1": list(resolution.pre_combat_policy_p1),
                    "player2": list(resolution.pre_combat_policy_p2),
                },
                movements_json={
                    "player1": list(resolution.movements_p1),
                    "player2": list(resolution.movements_p2),
                },
                policy_json={
                    "player1": list(resolution.soldier_policy_p1),
                    "player2": list(resolution.soldier_policy_p2),
                },
                board_json=_board_payload(resolution.board),
                war_json={"location": list(resolution.war_location)},
                losses_json={
                    "player1": list(resolution.war_lost_p1),
                    "player2": list(resolution.war_lost_p2),
                },
                logistics_json={"player1": resolution.logistics_p1, "player2": resolution.logistics_p2},
                num_of_war=state["num_of_war"],
                selection_sources_json={
                    "player1": submission_a["source"],
                    "player2": submission_b["source"],
                },
                auto_selected_json={
                    "player1": submission_a["source"] == SELECTION_TIMEOUT,
                    "player2": submission_b["source"] == SELECTION_TIMEOUT,
                },
                forced=False,
                resolution_details_json=details,
            )
        )
        add_event(
            db,
            room,
            "turn_resolved",
            payload={"trialIndex": state["trial_index"], "round": round_number},
        )
        state["last_real_selections"] = selections
        state["board"] = _board_payload(resolution.board)
        state["submissions"] = {}
        result = {
            "round": round_number,
            "selections": selections,
            "selectionSources": {
                "player1": submission_a["source"],
                "player2": submission_b["source"],
            },
            "autoSelected": {
                "player1": submission_a["source"] == SELECTION_TIMEOUT,
                "player2": submission_b["source"] == SELECTION_TIMEOUT,
            },
            "warLocation": list(resolution.war_location),
            "warLost": {
                "player1": list(resolution.war_lost_p1),
                "player2": list(resolution.war_lost_p2),
            },
            "logistics": {"player1": resolution.logistics_p1, "player2": resolution.logistics_p2},
            "postCombatBoard": post_combat_board,
            "logisticsByCell": logistics_by_cell,
            "board": _board_payload(resolution.board),
            "trialEnded": False,
            "resultDisplayMs": result_display_ms,
            "resultStartedAt": _isoformat_ms(result_started_at),
            "resultEndsAt": _isoformat_ms(result_ends_at),
            "resultTiming": timing,
            **_trial_parameter_payload(params),
        }
        annihilated, annihilation_winner = annihilation_result(resolution.board)
        if annihilated:
            result["trialEnded"] = True
            await self._finalize_trial(
                db,
                room,
                state,
                final_board=resolution.board,
                winner=annihilation_winner,
                end_reason=END_REASON_ANNIHILATION,
                end_turn=round_number,
                result_started_at=result_started_at,
                result_ends_at=result_ends_at,
                result_display_ms=result_display_ms,
                result_timing=timing,
                result=result,
            )
        elif round_number >= turn_cap:
            result["trialEnded"] = True
            await self._finalize_trial(
                db,
                room,
                state,
                final_board=resolution.board,
                winner=None,
                end_reason=END_REASON_TURN_LIMIT,
                end_turn=round_number,
                result_started_at=result_started_at,
                result_ends_at=result_ends_at,
                result_display_ms=result_display_ms,
                result_timing=timing,
                result=result,
            )
        else:
            paused = bool(state["disconnected"])
            state["round"] = round_number + 1
            deadline_at = result_ends_at + timedelta(milliseconds=turn_seconds * 1000)
            paused_turn_ms = (
                result_display_ms + turn_seconds * 1000
                if paused
                else turn_seconds * 1000
            )
            self._set_turn_deadline(state, deadline_at, paused_ms=paused_turn_ms)
            state["turn_generation"] += 1
            if state["turn_deadline"] is not None:
                self._record_timer(db, room, "turn", deadline_at)
            result["nextRound"] = state["round"]
            result["deadline"] = state["turn_deadline"]
            self._set_result_display(
                state,
                result,
                started_at=result_started_at,
                ends_at=result_ends_at,
                display_ms=result_display_ms,
                timing=timing,
                paused=paused,
            )
        _save_state(room, state)
        return result

    async def _finalize_trial(
        self,
        db: AsyncSession,
        room: Room,
        state: dict,
        *,
        final_board,
        winner,
        end_reason: str,
        end_turn: int,
        result_started_at: datetime,
        result_ends_at: datetime,
        result_display_ms: int,
        result_timing: dict,
        result: dict,
    ) -> None:
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        params = self._trial_params(room, state["trial_index"])
        if params is None:
            raise RuntimeError("当前对局计划不存在")
        turn_cap, _ = self._trial_settings(room, state["trial_index"])
        grids = self._reinforcement_grids(map_group, params)
        board = final_board
        forced_rounds = 0
        if end_reason == END_REASON_ANNIHILATION:
            for round_number in range(end_turn + 1, turn_cap + 1):
                seed = turn_seed(
                    seed_from_hex(room.trial_plan_json["seed"]),
                    state["trial_index"],
                    round_number,
                    state["recovery_count"],
                )
                engine_rules = copy.deepcopy(rules)
                try:
                    resolution = await self._run_engine(
                        resolve_forced_turn,
                        board,
                        seed=int(seed),
                        base_a_index=int(map_group["spawns"]["A"]),
                        base_b_index=int(map_group["spawns"]["B"]),
                        reinforcement_a=tuple(int(value) for value in grids[0]),
                        reinforcement_b=tuple(int(value) for value in grids[1]),
                        rules=engine_rules,
                    )
                except Exception:
                    logger.exception(
                        "forced turn resolution failed room=%s trial=%s round=%s",
                        room.id,
                        state["trial_index"],
                        round_number,
                    )
                    raise
                forced_at = utcnow()
                forced_details = _build_resolution_details(
                    resolution,
                    rules=rules,
                    segments_a=None,
                    segments_b=None,
                    selections=state["last_real_selections"],
                    result_started_at=forced_at,
                    result_ends_at=forced_at,
                    result_display_ms=0,
                    timing={"combatMs": 0, "holdMs": 0, "lossMs": 0},
                    forced=True,
                )
                board = resolution.board
                forced_rounds += 1
                state["num_of_war"] += len(resolution.war_location)
                trial = await self._current_trial(db, room.id, state["trial_index"])
                if trial is None:
                    raise RuntimeError("当前对局记录不存在")
                existing_forced = await db.execute(
                    select(Turn.id).where(
                        Turn.game_trial_id == trial.id,
                        Turn.round == round_number,
                    )
                )
                if existing_forced.scalars().first() is not None:
                    raise RuntimeError("补算回合已结算，拒绝重复入库")
                db.add(
                    Turn(
                        game_trial_id=trial.id,
                        round=round_number,
                        turn_seed=seed_to_hex(seed),
                        selections_json=state["last_real_selections"],
                        pre_combat_policy_json={
                            "player1": list(resolution.pre_combat_policy_p1),
                            "player2": list(resolution.pre_combat_policy_p2),
                        },
                        movements_json={
                            "player1": list(resolution.movements_p1),
                            "player2": list(resolution.movements_p2),
                        },
                        policy_json={
                            "player1": list(resolution.soldier_policy_p1),
                            "player2": list(resolution.soldier_policy_p2),
                        },
                        board_json=_board_payload(board),
                        war_json={"location": list(resolution.war_location)},
                        losses_json={
                            "player1": list(resolution.war_lost_p1),
                            "player2": list(resolution.war_lost_p2),
                        },
                        logistics_json={
                            "player1": resolution.logistics_p1,
                            "player2": resolution.logistics_p2,
                        },
                        num_of_war=state["num_of_war"],
                        selection_sources_json={"player1": SELECTION_FORCED, "player2": SELECTION_FORCED},
                        auto_selected_json={"player1": False, "player2": False},
                        forced=True,
                        resolution_details_json=forced_details,
                    )
                )
        trial = await self._current_trial(db, room.id, state["trial_index"])
        if trial is None:
            raise RuntimeError("当前对局记录不存在")
        final_soldiers = {
            "player1": total_soldiers(board, 1),
            "player2": total_soldiers(board, 2),
        }
        summary = {
            "winner": winner,
            "endReason": end_reason,
            "endTurn": end_turn,
            "completedRounds": turn_cap,
            "forcedRounds": forced_rounds,
            "finalSoldiers": final_soldiers,
        }
        trial.ended_at = utcnow()
        trial.winner = winner
        trial.end_reason = end_reason
        trial.end_turn = end_turn
        trial.completed_rounds = turn_cap
        trial.forced_rounds = forced_rounds
        trial.summary_json = summary
        state["board"] = _board_payload(board)
        state["phase"] = PHASE_REST
        state["turn_deadline"] = None
        total_trials = len(room.trial_plan_json["order"])
        if state["trial_index"] + 1 >= total_trials:
            await self._enter_questionnaire(db, room, state)
            self._set_result_display(
                state,
                result,
                started_at=result_started_at,
                ends_at=result_ends_at,
                display_ms=result_display_ms,
                timing=result_timing,
                paused=False,
            )
        else:
            paused = bool(state["disconnected"]) and room.status == ROOM_PLAYING
            self._set_result_display(
                state,
                result,
                started_at=result_started_at,
                ends_at=result_ends_at,
                display_ms=result_display_ms,
                timing=result_timing,
                paused=paused,
            )
            rest_ms = map_group["restSeconds"] * 1000
            rest_deadline = result_ends_at + timedelta(milliseconds=rest_ms)
            paused_rest_ms = (
                result_display_ms + rest_ms if paused else rest_ms
            )
            self._set_rest_deadline(
                state, rest_deadline, paused_ms=paused_rest_ms
            )
            state["rest_ready"] = {}
            if state["rest_deadline"] is not None:
                self._record_timer(db, room, "rest", rest_deadline)
        _save_state(room, state)

    async def _enter_questionnaire(self, db: AsyncSession, room: Room, state: dict) -> None:
        room.status = ROOM_QUESTIONNAIRE
        state["phase"] = PHASE_QUESTIONNAIRE
        state["turn_deadline"] = None
        state["rest_deadline"] = None
        state["rest_paused_remaining"] = None
        rows = await self._room_participant_rows(db, room.id)
        for row in rows:
            if row.questionnaire_status == QUESTIONNAIRE_NOT_STARTED:
                row.questionnaire_status = QUESTIONNAIRE_IN_PROGRESS
                row.questionnaire_started_at = utcnow()
        add_event(db, room, "game_completed")
        _save_state(room, state)
        await db.flush()

    async def _tick_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(0.5)
                async with session_scope() as db:
                    room_ids = list(
                        (
                            await db.execute(
                                select(Room.id).where(
                                    Room.status.in_((ROOM_OPEN, ROOM_FULL, ROOM_WAITING, ROOM_INSTRUCTIONS, ROOM_PLAYING, ROOM_QUESTIONNAIRE))
                                )
                            )
                        )
                        .scalars()
                        .all()
                    )
                for room_id in room_ids:
                    try:
                        await self._tick_room(room_id)
                    except Exception:
                        logger.exception("room tick failed: %s", room_id)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("runtime ticker failed")

    async def _tick_room(self, room_id: str) -> None:
        async with room_lock(room_id):
            async with session_scope() as db:
                room = await db.get(Room, room_id)
                if room is None or room.status not in (
                    ROOM_OPEN,
                    ROOM_FULL,
                    ROOM_WAITING,
                    ROOM_INSTRUCTIONS,
                    ROOM_PLAYING,
                    ROOM_QUESTIONNAIRE,
                ):
                    return
                now = utcnow()
                state = _state(room)
                if room.status in (ROOM_OPEN, ROOM_FULL):
                    if now >= room.starts_at:
                        room.status = ROOM_WAITING
                        state["phase"] = PHASE_WAITING
                        self._ensure_wait_timer(db, room)
                        _save_state(room, state)
                        await db.commit()
                        await self._broadcast_snapshots(db, room)
                        await self._broadcast_partner_state(db, room)
                    return
                if room.status == ROOM_WAITING:
                    wait_deadline = room.starts_at + timedelta(seconds=room.wait_window_seconds)
                    if now >= wait_deadline:
                        bookings = await self._room_bookings(db, room.id)
                        reason = archive_reason_for_wait_expiry(bookings)
                        await archive_room(db, room, reason)
                        await db.commit()
                        await self._notify_archived(db, room)
                        return
                    return
                if room.status == ROOM_INSTRUCTIONS:
                    expired = self._expired_disconnections(state, room, now)
                    if expired:
                        await archive_room(db, room, ARCHIVE_TECHNICAL_ABORT)
                        await db.commit()
                        await self._notify_archived(db, room)
                        return
                    rows = await self._room_participant_rows(db, room.id)
                    if await self._check_inactivity(db, room, state, rows):
                        return
                    saved_at = state["instruction"].get("saved_at")
                    if saved_at is None or (
                        now - datetime.fromisoformat(saved_at.replace("Z", "+00:00")).replace(tzinfo=None)
                    ).total_seconds() >= 5:
                        await self._persist_instruction_seconds(db, room, _role_map(rows), state)
                        state["instruction"]["saved_at"] = isoformat_utc(now)
                        _save_state(room, state)
                        await db.commit()
                    return
                if room.status == ROOM_PLAYING:
                    if self._clear_result_if_ended(state, now):
                        _save_state(room, state)
                        await db.commit()
                    expired = self._expired_disconnections(state, room, now)
                    if expired:
                        await archive_room(db, room, ARCHIVE_TECHNICAL_ABORT)
                        await db.commit()
                        await self._notify_archived(db, room)
                        return
                    if await self._check_inactivity(db, room, state):
                        return
                    if (
                        state["phase"] == PHASE_TURN
                        and len(state["submissions"]) == 2
                        and not _any_editing(state)
                        and not _result_display_unfinished(state, now)
                    ):
                        outcome = await self._resolve_current_round(db, room, state)
                        _save_state(room, state)
                        await db.commit()
                        await self._broadcast_resolution(db, room, state, outcome)
                        return
                    if state["phase"] == PHASE_TURN and state["turn_deadline"] is not None:
                        deadline = datetime.fromisoformat(state["turn_deadline"].replace("Z", "+00:00")).replace(tzinfo=None)
                        if now >= deadline:
                            await self._auto_select_missing(db, room, state)
                            outcome = await self._resolve_current_round(
                                db, room, state, allow_editing=True
                            )
                            _save_state(room, state)
                            await db.commit()
                            await self._broadcast_resolution(db, room, state, outcome)
                        return
                    if state["phase"] == PHASE_REST and state["rest_deadline"] is not None:
                        deadline = datetime.fromisoformat(state["rest_deadline"].replace("Z", "+00:00")).replace(tzinfo=None)
                        if now >= deadline:
                            await self._start_next_trial(db, room, state)
                            await db.commit()
                            if room.status == ROOM_QUESTIONNAIRE:
                                await self._broadcast_questionnaire(db, room, state)
                            else:
                                await self._broadcast_trial_start(db, room, state)
                    return
                if room.status == ROOM_QUESTIONNAIRE:
                    if self._clear_result_if_ended(state, now):
                        _save_state(room, state)
                        await db.commit()
                    return
                return

    async def _auto_select_missing(self, db: AsyncSession, room: Room, state: dict) -> None:
        trial = await self._current_trial(db, room.id, state["trial_index"])
        rows = await self._room_participant_rows(db, room.id)
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        board = _board_from_payload(state["board"])
        total = len(board.owners)
        for row in rows:
            role_key = str(row.role)
            if role_key in state["submissions"]:
                continue
            seed = turn_seed(
                seed_from_hex(room.trial_plan_json["seed"]),
                state["trial_index"],
                state["round"],
                state["recovery_count"],
            ) + row.role * 7919
            cell = _timeout_cell_index(seed, total)
            cells = [cell]
            segments = None
            normalized_weights = []
            if rules["selectionMode"] == SELECTION_MODE_CONTINUOUS:
                segment = {"start": cell, "end": cell}
                if rules["weightMode"] == WEIGHT_MODE_PLAYER:
                    segment["weight"] = 1
                segments = [segment]
                normalized_weights = [1.0]
            client_msg_id = f"timeout-{row.role}-{state['round']}-{state['turn_generation']}"
            db.add(
                TurnSubmission(
                    game_trial_id=trial.id,
                    room_participant_id=row.id,
                    client_msg_id=client_msg_id,
                    round=state["round"],
                    cells_json=cells,
                    segments_json=segments,
                    source=SELECTION_TIMEOUT,
                    accepted=True,
                )
            )
            state["submissions"][role_key] = {
                "cells": cells,
                "segments": segments,
                "normalizedWeights": normalized_weights,
                "source": SELECTION_TIMEOUT,
                "clientMsgId": client_msg_id,
                "clientMsgIds": [client_msg_id],
                "editing": False,
                "at": isoformat_utc(utcnow()),
            }
        _save_state(room, state)
        await db.flush()

    async def _persist_instruction_seconds(
        self, db: AsyncSession, room: Room, role_rows: dict[int, RoomParticipant], state: dict
    ) -> None:
        now = utcnow()
        for row in role_rows.values():
            elapsed = self._instruction_elapsed(state, row.participant_id, now)
            row.instruction_connected_seconds = int(elapsed)

    def _instruction_elapsed(self, state: dict, participant_id: str, now: datetime) -> float:
        accumulated = float(state["instruction"]["accumulated"].get(participant_id, 0))
        since = state["instruction"]["connected_since"].get(participant_id)
        if since:
            started = datetime.fromisoformat(since.replace("Z", "+00:00")).replace(tzinfo=None)
            accumulated += max(0.0, (now - started).total_seconds())
        return accumulated

    def _resume_instruction_clocks(
        self, state: dict, participant_ids: list[str], now: datetime
    ) -> None:
        for participant_id in participant_ids:
            state["instruction"]["connected_since"][participant_id] = isoformat_utc(now)

    def _pause_instruction_clocks(self, state: dict, now: datetime) -> None:
        for participant_id in list(state["instruction"]["connected_since"]):
            self._accumulate_instruction_seconds(state, participant_id, now)

    def _accumulate_instruction_seconds(self, state: dict, participant_id: str, now: datetime) -> None:
        since = state["instruction"]["connected_since"].get(participant_id)
        if since:
            started = datetime.fromisoformat(since.replace("Z", "+00:00")).replace(tzinfo=None)
            accumulated = float(state["instruction"]["accumulated"].get(participant_id, 0))
            state["instruction"]["accumulated"][participant_id] = accumulated + max(
                0.0, (now - started).total_seconds()
            )
        state["instruction"]["connected_since"].pop(participant_id, None)

    def _set_turn_deadline(
        self, state: dict, deadline_at: datetime, paused_ms: float
    ) -> None:
        if state["disconnected"]:
            state["turn_deadline"] = None
            state["turn_paused_remaining"] = float(round(paused_ms))
            return
        state["turn_deadline"] = _isoformat_ms(deadline_at)
        state["turn_paused_remaining"] = None

    def _set_rest_deadline(
        self, state: dict, deadline_at: datetime, paused_ms: float
    ) -> None:
        if state["disconnected"]:
            state["rest_deadline"] = None
            state["rest_paused_remaining"] = float(round(paused_ms))
            return
        state["rest_deadline"] = _isoformat_ms(deadline_at)
        state["rest_paused_remaining"] = None

    def _pause_game_clock(self, state: dict) -> None:
        now = utcnow()
        if state["phase"] == PHASE_TURN and state.get("turn_deadline") is not None:
            remaining_ms = _deadline_remaining_ms(state["turn_deadline"], now)
            if remaining_ms is not None:
                state["turn_paused_remaining"] = float(round(remaining_ms))
            state["turn_deadline"] = None
        elif state["phase"] == PHASE_REST and state.get("rest_deadline") is not None:
            remaining_ms = _deadline_remaining_ms(state["rest_deadline"], now)
            if remaining_ms is not None:
                state["rest_paused_remaining"] = float(round(remaining_ms))
            state["rest_deadline"] = None
        if state["phase"] in (PHASE_TURN, PHASE_REST):
            self._pause_result_display(state, now)

    def _resume_game_clock(self, state: dict, now: datetime, room: Room) -> None:
        map_group = room.config_snapshot.get("mapGroup") if room.config_snapshot else None
        result_remaining = None
        if state["phase"] in (PHASE_TURN, PHASE_REST):
            result_remaining = self._resume_result_display(state, now)
        if state["phase"] == PHASE_TURN and state.get("turn_deadline") is None:
            remaining_ms = _remaining_ms(state, "turn_paused_remaining")
            if remaining_ms is None:
                if map_group is not None:
                    _, turn_seconds = self._trial_settings(room, state["trial_index"])
                    remaining_ms = turn_seconds * 1000
                else:
                    remaining_ms = 30_000
                if result_remaining is not None and result_remaining > 0:
                    remaining_ms += result_remaining
            remaining_ms = float(round(remaining_ms))
            state["turn_deadline"] = _isoformat_ms(now + timedelta(milliseconds=remaining_ms))
            state["turn_paused_remaining"] = None
        elif state["phase"] == PHASE_REST and state.get("rest_deadline") is None:
            remaining_ms = _remaining_ms(state, "rest_paused_remaining")
            if remaining_ms is None:
                remaining_ms = map_group["restSeconds"] * 1000 if map_group else 60_000
                if result_remaining is not None and result_remaining > 0:
                    remaining_ms += result_remaining
            remaining_ms = float(round(remaining_ms))
            state["rest_deadline"] = _isoformat_ms(now + timedelta(milliseconds=remaining_ms))
            state["rest_paused_remaining"] = None

    async def _hydrate_result_from_turn(
        self, db: AsyncSession, room: Room, state: dict, now: datetime
    ) -> None:
        if state.get("result") is not None:
            return
        phase = state.get("phase")
        trial_index = int(state.get("trial_index") or 0)
        if phase == PHASE_TURN:
            round_number = int(state.get("round") or 1) - 1
            if round_number <= 0:
                return
            trial_ended = False
        elif phase in (PHASE_REST, PHASE_QUESTIONNAIRE):
            round_number = int(state.get("round") or 0)
            if round_number <= 0:
                return
            trial_ended = True
        else:
            return
        rows = await db.execute(
            select(Turn)
            .join(GameTrial, GameTrial.id == Turn.game_trial_id)
            .where(
                GameTrial.room_id == room.id,
                GameTrial.trial_index == trial_index,
                Turn.round == round_number,
            )
        )
        turn = rows.scalars().first()
        if turn is None:
            return
        details = (
            turn.resolution_details_json
            if isinstance(turn.resolution_details_json, dict)
            else None
        )
        if details is None:
            return
        display_ms = details.get("resultDisplayMs")
        started_at = details.get("resultStartedAt")
        ends_at = details.get("resultEndsAt")
        if (
            not isinstance(display_ms, (int, float))
            or isinstance(display_ms, bool)
            or int(display_ms) <= 0
            or not isinstance(started_at, str)
            or not isinstance(ends_at, str)
        ):
            return
        active_end = state.get("result_ends_at") or ends_at
        remaining_ms = _deadline_remaining_ms(active_end, now)
        if remaining_ms is None or remaining_ms <= 0:
            return
        outcome = {
            "round": int(turn.round),
            "selections": turn.selections_json or {},
            "selectionSources": turn.selection_sources_json or {},
            "autoSelected": turn.auto_selected_json or {},
            "warLocation": details.get("warLocation")
            or (turn.war_json or {}).get("location", []),
            "warLost": details.get("warLost") or turn.losses_json or {},
            "logistics": details.get("logistics") or turn.logistics_json or {},
            "postCombatBoard": details.get("postCombatBoard"),
            "logisticsByCell": details.get("logisticsByCell") or {},
            "board": details.get("board") or turn.board_json,
            "trialEnded": trial_ended,
            "resultDisplayMs": int(display_ms),
            "resultStartedAt": started_at,
            "resultEndsAt": ends_at,
            "resultTiming": details.get("resultTiming")
            or {"combatMs": 0, "holdMs": 0, "lossMs": 0},
        }
        state["result"] = _detail_jsonable(outcome)
        state["result_display_ms"] = int(display_ms)
        state["result_timing"] = copy.deepcopy(outcome["resultTiming"])
        state["result_started_at"] = state.get("result_started_at") or started_at
        state["result_ends_at"] = _isoformat_ms(parse_datetime(active_end))
        state["result_paused_remaining"] = None

    async def _recover_rooms(self) -> None:
        async with session_scope() as db:
            rooms = list(
                (
                    await db.execute(
                        select(Room).where(
                            Room.status.in_((ROOM_OPEN, ROOM_FULL, ROOM_WAITING, ROOM_INSTRUCTIONS, ROOM_PLAYING, ROOM_QUESTIONNAIRE))
                        )
                    )
                )
                .scalars()
                .all()
            )
            for room in rooms:
                previous_status = room.status
                add_event(db, room, "server_restart", payload={"previousStatus": previous_status})
                state = _state(room)
                now = utcnow()
                if room.status in (ROOM_OPEN, ROOM_FULL) and now >= room.starts_at:
                    room.status = ROOM_WAITING
                    state["phase"] = PHASE_WAITING
                if room.status == ROOM_WAITING:
                    state["phase"] = PHASE_WAITING
                elif room.status == ROOM_INSTRUCTIONS:
                    state["phase"] = PHASE_INSTRUCTIONS
                    await self._mark_all_disconnected(db, room, state, now)
                elif room.status == ROOM_PLAYING:
                    map_group = room.config_snapshot.get("mapGroup") if room.config_snapshot else None
                    await self._hydrate_result_from_turn(db, room, state, now)
                    display_remaining_ms = 0.0
                    if state.get("result") is not None:
                        paused_remaining = _remaining_ms(
                            state, "result_paused_remaining"
                        )
                        if paused_remaining is not None:
                            display_remaining_ms = paused_remaining
                        else:
                            display_remaining_ms = (
                                _deadline_remaining_ms(
                                    state.get("result_ends_at"), now
                                )
                                or 0.0
                            )
                        if display_remaining_ms <= 0:
                            self._clear_result_display(state)
                            display_remaining_ms = 0.0
                        else:
                            display_remaining_ms = float(round(display_remaining_ms))
                            state["result_ends_at"] = None
                            state["result_paused_remaining"] = float(
                                display_remaining_ms
                            )
                    else:
                        self._clear_result_display(state)
                    if state["phase"] == PHASE_TURN:
                        turn_seconds = map_group["formalTurnSeconds"] if map_group else 25
                        if map_group is not None:
                            params = self._trial_params(room, state["trial_index"])
                            if params is not None and params["isPractice"]:
                                turn_seconds = map_group["practiceTurnSeconds"]
                        state["turn_paused_remaining"] = float(
                            display_remaining_ms + turn_seconds * 1000
                        )
                        state["turn_deadline"] = None
                    elif state["phase"] == PHASE_REST:
                        rest_ms = (
                            map_group["restSeconds"] * 1000 if map_group else 60_000
                        )
                        state["rest_paused_remaining"] = float(
                            display_remaining_ms + rest_ms
                        )
                        state["rest_deadline"] = None
                    state["turn_generation"] += 1
                    state["recovery_count"] += 1
                    await self._mark_all_disconnected(db, room, state, now)
                elif room.status == ROOM_QUESTIONNAIRE:
                    state["phase"] = PHASE_QUESTIONNAIRE
                    await self._hydrate_result_from_turn(db, room, state, now)
                    if state.get("result") is not None:
                        if _remaining_ms(state, "result_paused_remaining") is None:
                            remaining_ms = _deadline_remaining_ms(
                                state.get("result_ends_at"), now
                            )
                            if remaining_ms is None or remaining_ms <= 0:
                                self._clear_result_display(state)
                    else:
                        self._clear_result_display(state)
                _save_state(room, state)
            await db.commit()

    async def _mark_all_disconnected(
        self, db: AsyncSession, room: Room, state: dict, now: datetime
    ) -> None:
        rows = await self._room_participant_rows(db, room.id)
        if room.status == ROOM_INSTRUCTIONS:
            for row in rows:
                accumulated = float(state["instruction"]["accumulated"].get(row.participant_id, 0))
                state["instruction"]["accumulated"][row.participant_id] = max(
                    accumulated, float(row.instruction_connected_seconds)
                )
        state["instruction"]["connected_since"] = {}
        due = isoformat_utc(now + timedelta(seconds=room.reconnect_window_seconds))
        for row in rows:
            state["disconnected"].setdefault(row.participant_id, due)

    async def _room_participant_rows(self, db: AsyncSession, room_id: str) -> list[RoomParticipant]:
        rows = await db.execute(select(RoomParticipant).where(RoomParticipant.room_id == room_id))
        return list(rows.scalars().all())

    async def _active_bookings(self, db: AsyncSession, room_id: str) -> list[Booking]:
        rows = await db.execute(
            select(Booking)
            .where(Booking.room_id == room_id, Booking.status.in_((BOOKING_BOOKED, BOOKING_ATTENDED)))
            .order_by(Booking.created_at)
        )
        return list(rows.scalars().all())

    async def _room_bookings(self, db: AsyncSession, room_id: str) -> list[Booking]:
        rows = await db.execute(select(Booking).where(Booking.room_id == room_id))
        return list(rows.scalars().all())

    async def _current_trial(self, db: AsyncSession, room_id: str, trial_index: int) -> GameTrial | None:
        rows = await db.execute(
            select(GameTrial).where(GameTrial.room_id == room_id, GameTrial.trial_index == trial_index)
        )
        return rows.scalars().first()

    def _map_group(self, room: Room) -> dict:
        snapshot = room.config_snapshot or {}
        map_group = snapshot.get("mapGroup")
        if map_group is None:
            raise RuntimeError("房间缺少地图组配置快照")
        return map_group

    def _trial_params(self, room: Room, trial_index: int) -> dict | None:
        order = room.trial_plan_json["order"] if room.trial_plan_json else []
        if trial_index < 0 or trial_index >= len(order):
            return None
        map_group = self._map_group(room)
        source_index = order[trial_index]
        rows = map_group["profile"]["rows"]
        if source_index < 0 or source_index >= len(rows):
            raise RuntimeError("对局计划的 sourceIndex 超出配置方案范围")
        is_practice = trial_index < map_group["practiceTrials"]
        row = rows[source_index]
        return {
            "sourceIndex": source_index,
            "isPractice": is_practice,
            "formalTrial": 0 if is_practice else trial_index - map_group["practiceTrials"] + 1,
            "soldiersA": int(row["soldiersA"]),
            "soldiersB": int(row["soldiersB"]),
        }

    def _trial_settings(self, room: Room, trial_index: int) -> tuple[int, int]:
        map_group = self._map_group(room)
        params = self._trial_params(room, trial_index)
        if params is not None and params["isPractice"]:
            return map_group["practiceTurnCap"], map_group["practiceTurnSeconds"]
        return map_group["formalTurnCap"], map_group["formalTurnSeconds"]

    def _reinforcement_grids(self, map_group: dict, params: dict) -> tuple[list[int], list[int]]:
        total = map_group["rows"] * map_group["cols"]
        # 当前配置按“每个己方格 + 当前行兵力”结算，双方各自使用统一的增援值。
        return [params["soldiersA"]] * total, [params["soldiersB"]] * total

    def _all_connected(self, room_id: str, role_rows: dict[int, RoomParticipant]) -> bool:
        connections = self.connections.get(room_id, {})
        return all(row.participant_id in connections for row in role_rows.values()) and len(role_rows) == 2

    def _expired_disconnections(self, state: dict, room: Room, now: datetime) -> bool:
        for due in state["disconnected"].values():
            due_at = datetime.fromisoformat(due.replace("Z", "+00:00")).replace(tzinfo=None)
            if due_at <= now:
                return True
        return False

    async def _check_inactivity(
        self,
        db: AsyncSession,
        room: Room,
        state: dict,
        rows: list[RoomParticipant] | None = None,
    ) -> bool:
        if room.status not in (ROOM_INSTRUCTIONS, ROOM_PLAYING):
            return False
        if state["disconnected"]:
            return False
        connections = self.connections.get(room.id, {})
        if len(connections) < 2:
            return False
        waiting_after_reading: set[str] = set()
        if room.status == ROOM_INSTRUCTIONS:
            if rows is None:
                rows = await self._room_participant_rows(db, room.id)
            ready_ids = {
                row.participant_id for row in rows if self._participant_ready(room, row)
            }
            if len(ready_ids) < len(rows):
                # 已完成阅读和理解测验、正在等待搭档的参与者不属于无操作。
                waiting_after_reading = ready_ids
        settings = get_settings()
        timeout = settings.inactivity_timeout_seconds
        warning_lead = settings.inactivity_warning_seconds
        now = time.monotonic()
        expired: list[tuple[float, str]] = []
        for participant_id in connections:
            if participant_id in waiting_after_reading:
                continue
            if not self.visibility.get(room.id, {}).get(participant_id, True):
                continue
            last = self.last_activity.get(room.id, {}).get(participant_id)
            if last is None:
                self._touch_activity(room.id, participant_id)
                continue
            elapsed = now - last
            if elapsed >= timeout:
                expired.append((elapsed, participant_id))
                continue
            if elapsed >= timeout - warning_lead:
                warned = self.activity_warned.setdefault(room.id, set())
                if participant_id not in warned:
                    warned.add(participant_id)
                    await self._send_json(
                        room.id,
                        participant_id,
                        {
                            "type": "inactivity_warning",
                            "roomId": room.id,
                            "remainingSeconds": max(0, int(timeout - elapsed)),
                        },
                    )
        if not expired:
            return False
        _, participant_id = max(expired)
        add_event(db, room, "participant_exited", participant_id, {"reason": "inactivity"})
        await archive_room(db, room, ARCHIVE_ABANDONED)
        await db.commit()
        await self._notify_archived(db, room)
        return True

    def _ensure_wait_timer(self, db: AsyncSession, room: Room) -> None:
        due = room.starts_at + timedelta(seconds=room.wait_window_seconds)
        self._record_timer(db, room, "wait_window", due)

    def _record_timer(self, db: AsyncSession, room: Room, kind: str, due_at: datetime) -> None:
        db.add(RoomTimer(room_id=room.id, kind=kind, generation=1, due_at=due_at, status="scheduled"))

    async def _instruction_payload(
        self, db: AsyncSession, room: Room, state: dict, row: RoomParticipant, rows: list[RoomParticipant]
    ) -> dict:
        snapshot = room.config_snapshot["instructions"][f"player{row.role}"]
        elapsed = self._instruction_elapsed(state, row.participant_id, utcnow())
        partner_row = next((item for item in rows if item.participant_id != row.participant_id), None)
        all_completed = all(item.instruction_completed_at is not None for item in rows)
        questions = self._comprehension_questions(room, row.role)
        attempts = await self._comprehension_attempts(db, row.id)
        comprehension = attempt_state(questions, attempts)
        partner_ready = bool(partner_row and self._participant_ready(room, partner_row))
        both_ready = all(self._participant_ready(room, item) for item in rows)
        preload_images = markdown_image_sources(snapshot["contentMarkdown"])
        for question in questions:
            asset_id = question.get("imageAssetId")
            if not asset_id:
                continue
            url = f"/media/{asset_id}"
            if url not in preload_images:
                preload_images.append(url)
        board_asset_ids: list[str] = []
        for visual in _role_visuals(self._map_group(room), row.role):
            asset_id = visual["backgroundAssetId"]
            if asset_id and asset_id not in board_asset_ids:
                board_asset_ids.append(asset_id)
        for asset_id in _role_layer_asset_ids(self._map_group(room), row.role):
            if asset_id not in board_asset_ids:
                board_asset_ids.append(asset_id)
        materials_ready = state["instruction"].get("materials_ready") or {}
        return {
            "role": row.role,
            "contentMarkdown": snapshot["contentMarkdown"],
            "contentHtml": render_markdown(snapshot["contentMarkdown"]),
            "minReadingSeconds": snapshot["minReadingSeconds"],
            "connectedSeconds": int(elapsed),
            "completed": row.instruction_completed_at is not None,
            "materialsReady": bool(materials_ready.get(row.participant_id)),
            "preload": {
                "images": preload_images,
                "boardAssetIds": board_asset_ids,
            },
            "ready": self._participant_ready(room, row),
            "comprehension": comprehension,
            "partnerCompleted": bool(partner_row and partner_row.instruction_completed_at is not None),
            "partnerComprehensionRequired": bool(
                partner_row and self._comprehension_questions(room, partner_row.role)
            ),
            "partnerReady": partner_ready,
            "bothCompleted": all_completed,
            "bothReady": both_ready,
            "canEnterGame": both_ready,
            "enterRequested": row.participant_id in state["enter_requests"],
            "bothEnterRequested": set(state["enter_requests"]) >= {item.participant_id for item in rows},
        }

    async def _send_snapshot(self, db: AsyncSession, room: Room, participant_id: str) -> None:
        if participant_id not in self.connections.get(room.id, {}):
            return
        state = _state(room)
        rows = await self._room_participant_rows(db, room.id)
        role_row = next((row for row in rows if row.participant_id == participant_id), None)
        bookings = await self._active_bookings(db, room.id)
        partner_id = None
        if role_row is not None:
            for row in rows:
                if row.participant_id != participant_id:
                    partner_id = row.participant_id
        else:
            for booking in bookings:
                if booking.participant_id != participant_id:
                    partner_id = booking.participant_id
        partner_row = next((row for row in rows if row.participant_id == partner_id), None)
        attended_count = sum(1 for booking in bookings if booking.status == BOOKING_ATTENDED)
        can_exit = (
            room.status == ROOM_WAITING and attended_count < 2
        ) or room.status in (ROOM_INSTRUCTIONS, ROOM_PLAYING)
        partner = {
            "online": bool(partner_id and partner_id in self.connections.get(room.id, {})),
            "entered": bool(
                partner_id
                and any(
                    booking.participant_id == partner_id and booking.status == BOOKING_ATTENDED
                    for booking in bookings
                )
            ),
            "startRequested": bool(partner_id and partner_id in state["start_requests"]),
            "instructionCompleted": bool(partner_row and partner_row.instruction_completed_at is not None),
            "comprehensionRequired": bool(
                partner_row and self._comprehension_questions(room, partner_row.role)
            ),
            "comprehensionPassed": bool(partner_row and partner_row.comprehension_passed_at is not None),
            "disconnectedUntil": state["disconnected"].get(partner_id) if partner_id else None,
            "submitted": bool(
                partner_row and str(partner_row.role) in state["submissions"]
            ),
            "ready": bool(partner_row and state["rest_ready"].get(str(partner_row.role))),
        }
        payload = {
            "type": "room_state",
            "roomId": room.id,
            "status": room.status,
            "archiveReason": room.archive_reason,
            "serverNow": _isoformat_ms(utcnow()),
            "startsAt": isoformat_utc(room.starts_at),
            "waitDeadline": isoformat_utc(room.starts_at + timedelta(seconds=room.wait_window_seconds)),
            "bookedCount": len(bookings),
            "capacity": 2,
            "phase": state["phase"],
            "role": role_row.role if role_row is not None else None,
            "self": {
                "startRequested": participant_id in state["start_requests"],
                "instructionCompleted": bool(role_row and role_row.instruction_completed_at is not None),
                "comprehensionPassed": bool(role_row and role_row.comprehension_passed_at is not None),
                "questionnaireStatus": role_row.questionnaire_status if role_row else None,
                "completedAt": isoformat_utc(role_row.completed_at) if role_row else None,
                "canExit": can_exit,
            },
            "partner": partner,
        }
        if room.status == ROOM_INSTRUCTIONS and role_row is not None:
            payload["instruction"] = await self._instruction_payload(db, room, state, role_row, rows)
        if room.status in (ROOM_PLAYING, ROOM_QUESTIONNAIRE) and room.config_snapshot and role_row is not None:
            payload["game"] = self._game_payload(room, state, role_row)
        if room.status == ROOM_QUESTIONNAIRE and role_row is not None:
            url = await questionnaire_link_for_participant(db, room, role_row)
            payload["questionnaire"] = {
                "url": url,
                "status": role_row.questionnaire_status,
                "submitted": role_row.questionnaire_status == QUESTIONNAIRE_COMPLETED,
            }
        if room.status == ROOM_ARCHIVED:
            archive_payload = await self._archive_payload(db, room, participant_id)
            payload["archive"] = {
                "reason": archive_payload["reason"],
                "canRebook": archive_payload["canRebook"],
                "selfExited": archive_payload["selfExited"],
                "selfExitReason": archive_payload["selfExitReason"],
                "partnerExitReason": archive_payload["partnerExitReason"],
                "selfAttended": archive_payload["selfAttended"],
                "earlyExit": archive_payload["earlyExit"],
                "selfQuestionnaireStatus": archive_payload["selfQuestionnaireStatus"],
                "selfCompleted": archive_payload["selfCompleted"],
                "questionnaireRequired": archive_payload["questionnaireRequired"],
                "showupPayCents": archive_payload["showupPayCents"],
                "externalPaid": archive_payload["externalPaid"],
                "hasManualPayment": archive_payload["hasManualPayment"],
                "rewardKind": archive_payload["rewardKind"],
            }
        await self._send_json(room.id, participant_id, payload)

    def _result_message_payload(
        self,
        room: Room,
        state: dict,
        outcome: dict,
        *,
        role: int,
        now: datetime,
        server_now: str | None = None,
    ) -> dict:
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        rule_payload = _rule_payload(map_group, rules)
        presentation = _presentation_for(map_group, rules)
        params = self._trial_params(room, state["trial_index"])
        role_key = f"player{role}"
        continuous = rules["selectionMode"] == SELECTION_MODE_CONTINUOUS
        raw_selections = outcome.get("selections")
        if not isinstance(raw_selections, dict):
            raw_selections = {}
        if continuous:
            own = raw_selections.get(role_key)
            selections = {role_key: list(own)} if isinstance(own, list) else {}
        else:
            selections = {
                key: list(value)
                for key, value in raw_selections.items()
                if isinstance(value, list)
            }
        raw_logistics = outcome.get("logisticsByCell")
        if isinstance(raw_logistics, dict):
            own_logistics = [int(value) for value in raw_logistics.get(role_key, [])]
        elif isinstance(raw_logistics, list):
            post_combat = outcome.get("postCombatBoard") or {}
            owners = post_combat.get("owners") or []
            own_logistics = [
                int(value) if index < len(owners) and owners[index] == role else 0
                for index, value in enumerate(raw_logistics)
            ]
        else:
            own_logistics = []
        display_ms = outcome.get("resultDisplayMs")
        timing = outcome.get("resultTiming")
        started_at = outcome.get("resultStartedAt")
        ends_at = outcome.get("resultEndsAt")
        paused_remaining = None
        if state.get("result") is not None:
            if state.get("result_display_ms") is not None:
                display_ms = state.get("result_display_ms")
            if state.get("result_timing") is not None:
                timing = state.get("result_timing")
            started_at = state.get("result_started_at") or started_at
            ends_at = state.get("result_ends_at")
            paused_remaining = _remaining_ms(state, "result_paused_remaining")
            if paused_remaining is not None:
                if display_ms is not None and int(display_ms) > 0:
                    projected_end = now + timedelta(milliseconds=paused_remaining)
                    ends_at = _isoformat_ms(projected_end)
                    started_at = _isoformat_ms(
                        projected_end - timedelta(milliseconds=int(display_ms))
                    )
                else:
                    ends_at = None
        trial_ended = bool(outcome.get("trialEnded"))
        payload = {
            "type": "turn_result",
            "roomId": room.id,
            "trialIndex": state["trial_index"],
            "round": outcome.get("round", state["round"]),
            "serverNow": server_now or _isoformat_ms(now),
            "selections": selections,
            "selectionSources": outcome.get("selectionSources") or {},
            "autoSelected": outcome.get("autoSelected") or {},
            "warLocation": list(outcome.get("warLocation") or []),
            "warLost": outcome.get("warLost") or {},
            "logistics": outcome.get("logistics") or {},
            "postCombatBoard": outcome.get("postCombatBoard"),
            "logisticsByCell": own_logistics,
            "board": outcome.get("board"),
            "trialEnded": trial_ended,
            "resultDisplayMs": display_ms,
            "resultStartedAt": started_at,
            "resultEndsAt": ends_at,
            "resultTiming": timing,
            "selectionMode": rules["selectionMode"],
            "selectionLimit": rules["selectionLimit"],
            "weightMode": rules["weightMode"],
            "logisticsMode": rules["logisticsMode"],
            "logisticsConstant": rules["logisticsConstant"],
            "gameRuleProfile": rule_payload,
            "presentation": presentation,
        }
        if paused_remaining is not None:
            payload["resultPaused"] = True
            payload["resultPausedRemainingMs"] = paused_remaining
        if params is not None:
            payload.update(_trial_parameter_payload(params))
        if not trial_ended:
            payload["nextRound"] = outcome.get("nextRound", state.get("round"))
            payload["deadline"] = state.get("turn_deadline")
        return payload

    def _snapshot_result_payload(
        self, room: Room, state: dict, role: int, now: datetime
    ) -> dict | None:
        if state.get("result") is None:
            return None
        paused_remaining = _remaining_ms(state, "result_paused_remaining")
        if paused_remaining is not None:
            if paused_remaining <= 0:
                return None
        else:
            remaining = _deadline_remaining_ms(state.get("result_ends_at"), now)
            if remaining is None or remaining <= 0:
                return None
        return self._result_message_payload(
            room, state, state["result"], role=role, now=now
        )

    def _game_payload(self, room: Room, state: dict, role_row: RoomParticipant) -> dict:
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        rule_payload = _rule_payload(map_group, rules)
        presentation = _presentation_for(map_group, rules)
        map_display = _role_map_display(map_group, role_row.role)
        order = room.trial_plan_json["order"] if room.trial_plan_json else []
        trial_index = state["trial_index"]
        params = self._trial_params(room, trial_index)
        turn_cap, turn_seconds = self._trial_settings(room, trial_index)
        now = utcnow()
        active_result = self._snapshot_result_payload(
            room, state, role_row.role, now
        )
        payload = {
            "phase": state["phase"],
            "trialIndex": trial_index,
            "gameNumber": trial_index + 1,
            "totalTrials": len(order),
            "practiceTrials": map_group["practiceTrials"],
            "formalTrials": map_group["formalTrials"],
            "isPractice": params["isPractice"] if params else None,
            "formalTrial": params["formalTrial"] if params else None,
            "round": state["round"],
            "turnCount": turn_cap,
            "turnSeconds": turn_seconds,
            "restSeconds": map_group["restSeconds"],
            "board": state["board"],
            "visuals": _role_visuals(map_group, role_row.role),
            "pieceInk": map_group.get("pieceInk", DEFAULT_PIECE_INK),
            "maxSelectionCells": map_group.get("maxSelectionCells"),
            "selectionMode": rules["selectionMode"],
            "selectionLimit": rules["selectionLimit"],
            "weightMode": rules["weightMode"],
            "logisticsMode": rules["logisticsMode"],
            "logisticsConstant": rules["logisticsConstant"],
            "gameRuleProfile": rule_payload,
            "presentation": presentation,
            "surface": map_display["surface"],
            "divider": map_display["divider"],
            "map": map_display,
            "turnDeadline": state["turn_deadline"],
            "restDeadline": state["rest_deadline"],
            "result": active_result,
            "resultStartedAt": (
                active_result.get("resultStartedAt") if active_result else None
            ),
            "resultEndsAt": (
                active_result.get("resultEndsAt") if active_result else None
            ),
            "resultDisplayMs": (
                active_result.get("resultDisplayMs") if active_result else None
            ),
            "resultTiming": (
                active_result.get("resultTiming") if active_result else None
            ),
            "resultPaused": bool(
                active_result.get("resultPaused") if active_result else False
            ),
            "resultPausedRemainingMs": (
                active_result.get("resultPausedRemainingMs")
                if active_result
                else None
            ),
            "submitted": str(role_row.role) in state["submissions"],
            "submittedCells": _submitted_cells(state, str(role_row.role)),
            "submittedSegments": _submitted_segments(state, str(role_row.role)),
            "selectionEditing": _submission_editing(state, str(role_row.role)),
            "restReady": state["rest_ready"],
            "finalSoldiers": self._final_soldiers(state) if state["phase"] == PHASE_REST else None,
        }
        if params is not None:
            payload.update(_trial_parameter_payload(params))
        else:
            payload.update(
                {
                    "initialSoldiersA": None,
                    "initialSoldiersB": None,
                    "reinforcementA": None,
                    "reinforcementB": None,
                    "sourceIndex": None,
                }
            )
        if active_result is not None:
            payload["warLocation"] = active_result["warLocation"]
            payload["warLost"] = active_result["warLost"]
            payload["logistics"] = active_result["logistics"]
            payload["postCombatBoard"] = active_result["postCombatBoard"]
            payload["logisticsByCell"] = active_result["logisticsByCell"]
            payload["turnResult"] = active_result
        if role_row.role == ROLE_PLAYER_1:
            payload["partnerSubmitted"] = "2" in state["submissions"]
        else:
            payload["partnerSubmitted"] = "1" in state["submissions"]
        return payload

    async def _broadcast_turn(self, db: AsyncSession, room: Room, state: dict) -> None:
        rows = await self._room_participant_rows(db, room.id)
        has_map_group = bool(room.config_snapshot and room.config_snapshot.get("mapGroup"))
        params = self._trial_params(room, state["trial_index"]) if has_map_group else None
        turn_cap = turn_seconds = None
        rules = presentation = rule_payload = None
        if has_map_group:
            turn_cap, turn_seconds = self._trial_settings(room, state["trial_index"])
            map_group = self._map_group(room)
            rules = _rules_for(map_group)
            rule_payload = _rule_payload(map_group, rules)
            presentation = _presentation_for(map_group, rules)
        for row in rows:
            if row.participant_id not in self.connections.get(room.id, {}):
                continue
            role_key = str(row.role)
            other_role = "2" if row.role == 1 else "1"
            payload = {
                "type": "turn",
                "roomId": room.id,
                "trialIndex": state["trial_index"],
                "round": state["round"],
                "turnCount": turn_cap,
                "turnSeconds": turn_seconds,
                "deadline": state["turn_deadline"],
                "board": state["board"],
                "submitted": role_key in state["submissions"],
                "submittedCells": _submitted_cells(state, role_key),
                "submittedSegments": _submitted_segments(state, role_key),
                "partnerSubmitted": other_role in state["submissions"],
                "selectionEditing": _submission_editing(state, role_key),
            }
            if rules is not None:
                payload.update(
                    {
                        "selectionMode": rules["selectionMode"],
                        "selectionLimit": rules["selectionLimit"],
                        "weightMode": rules["weightMode"],
                        "logisticsMode": rules["logisticsMode"],
                        "logisticsConstant": rules["logisticsConstant"],
                        "gameRuleProfile": rule_payload,
                        "presentation": presentation,
                    }
                )
            if params is not None:
                payload.update(_trial_parameter_payload(params))
            await self._send_json(room.id, row.participant_id, payload)

    async def _broadcast_resolution(self, db: AsyncSession, room: Room, state: dict, outcome: dict) -> None:
        rows = await self._room_participant_rows(db, room.id)
        params = self._trial_params(room, state["trial_index"])
        turn_cap, turn_seconds = self._trial_settings(room, state["trial_index"])
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        rule_payload = _rule_payload(map_group, rules)
        presentation = _presentation_for(map_group, rules)
        trial_ended = bool(outcome.get("trialEnded"))
        now = utcnow()
        for row in rows:
            if row.participant_id not in self.connections.get(room.id, {}):
                continue
            payload = self._result_message_payload(
                room, state, outcome, role=row.role, now=now
            )
            await self._send_json(room.id, row.participant_id, payload)
            if trial_ended:
                await self._send_snapshot(db, room, row.participant_id)
                if room.status == ROOM_QUESTIONNAIRE:
                    await self._send_game_over(db, room, state, row)
                else:
                    payload_rest = {"type": "rest", "roomId": room.id, **self._rest_payload(state, room)}
                    await self._send_json(room.id, row.participant_id, payload_rest)
            else:
                turn_payload = {
                    "type": "turn",
                    "roomId": room.id,
                    "trialIndex": state["trial_index"],
                    "round": state["round"],
                    "turnCount": turn_cap,
                    "turnSeconds": turn_seconds,
                    "deadline": state["turn_deadline"],
                    "board": state["board"],
                    "submitted": False,
                    "submittedCells": None,
                    "submittedSegments": None,
                    "partnerSubmitted": False,
                    "selectionEditing": False,
                    "selectionMode": rules["selectionMode"],
                    "selectionLimit": rules["selectionLimit"],
                    "weightMode": rules["weightMode"],
                    "logisticsMode": rules["logisticsMode"],
                    "logisticsConstant": rules["logisticsConstant"],
                    "gameRuleProfile": rule_payload,
                    "presentation": presentation,
                }
                if params is not None:
                    turn_payload.update(_trial_parameter_payload(params))
                await self._send_json(room.id, row.participant_id, turn_payload)

    def _final_soldiers(self, state: dict) -> dict[str, int]:
        board = _board_from_payload(state["board"])
        return {
            "player1": total_soldiers(board, 1),
            "player2": total_soldiers(board, 2),
        }

    def _rest_payload(self, state: dict, room: Room) -> dict:
        map_group = self._map_group(room)
        order = room.trial_plan_json["order"]
        next_index = state["trial_index"] + 1
        next_params = self._trial_params(room, next_index) if next_index < len(order) else None
        completed_params = self._trial_params(room, state["trial_index"])
        if completed_params is None:
            raise RuntimeError("当前对局计划不存在")
        return {
            "trialIndex": state["trial_index"],
            "round": state["round"],
            "completedTrialIndex": state["trial_index"],
            "completedIsPractice": completed_params["isPractice"],
            "completedFormalTrial": completed_params["formalTrial"],
            "nextTrialIndex": next_index if next_params else None,
            "nextIsPractice": next_params["isPractice"] if next_params else None,
            "nextFormalTrial": next_params["formalTrial"] if next_params else None,
            "nextSourceIndex": next_params["sourceIndex"] if next_params else None,
            "restSeconds": map_group["restSeconds"],
            "formalTrials": map_group["formalTrials"],
            "finalSoldiers": self._final_soldiers(state),
            "deadline": state["rest_deadline"],
            "ready": state["rest_ready"],
        }

    async def _broadcast_rest(self, db: AsyncSession, room: Room, state: dict) -> None:
        rows = await self._room_participant_rows(db, room.id)
        payload = {"type": "rest", "roomId": room.id, **self._rest_payload(state, room)}
        for row in rows:
            await self._send_json(room.id, row.participant_id, payload)

    async def _broadcast_trial_start(
        self, db: AsyncSession, room: Room, state: dict, *, announce_game_start: bool = False
    ) -> None:
        rows = await self._room_participant_rows(db, room.id)
        await self._broadcast_snapshots(db, room)
        map_group = self._map_group(room)
        rules = _rules_for(map_group)
        rule_payload = _rule_payload(map_group, rules)
        presentation = _presentation_for(map_group, rules)
        order = room.trial_plan_json["order"]
        trial_index = state["trial_index"]
        params = self._trial_params(room, trial_index)
        if params is None:
            raise RuntimeError("当前对局计划不存在")
        turn_cap, turn_seconds = self._trial_settings(room, trial_index)
        for row in rows:
            if row.participant_id not in self.connections.get(room.id, {}):
                continue
            row_map_display = _role_map_display(map_group, row.role)
            if announce_game_start:
                await self._send_json(
                    room.id,
                    row.participant_id,
                    {
                        "type": "game_start",
                        "roomId": room.id,
                        "totalTrials": len(order),
                    },
                )
            await self._send_json(
                room.id,
                row.participant_id,
                {
                    "type": "trial_start",
                    "roomId": room.id,
                    "trialIndex": trial_index,
                    "gameNumber": trial_index + 1,
                    "totalTrials": len(order),
                    "practiceTrials": map_group["practiceTrials"],
                    "formalTrials": map_group["formalTrials"],
                    "isPractice": params["isPractice"],
                    "formalTrial": params["formalTrial"],
                    "round": 1,
                    "turnCount": turn_cap,
                    "turnSeconds": turn_seconds,
                    "board": state["board"],
                    "visuals": _role_visuals(map_group, row.role),
                    "pieceInk": map_group.get("pieceInk", DEFAULT_PIECE_INK),
                    "maxSelectionCells": map_group.get("maxSelectionCells"),
                    "selectionMode": rules["selectionMode"],
                    "selectionLimit": rules["selectionLimit"],
                    "weightMode": rules["weightMode"],
                    "logisticsMode": rules["logisticsMode"],
                    "logisticsConstant": rules["logisticsConstant"],
                    "gameRuleProfile": rule_payload,
                    "presentation": presentation,
                    "surface": row_map_display["surface"],
                    "divider": row_map_display["divider"],
                    "map": row_map_display,
                    "submittedSegments": None,
                    **_trial_parameter_payload(params),
                },
            )
        await self._broadcast_turn(db, room, state)

    async def _broadcast_questionnaire(self, db: AsyncSession, room: Room, state: dict) -> None:
        rows = await self._room_participant_rows(db, room.id)
        for row in rows:
            await self._send_game_over(db, room, state, row)

    async def _send_game_over(self, db: AsyncSession, room: Room, state: dict, row: RoomParticipant) -> None:
        if row.participant_id not in self.connections.get(room.id, {}):
            return
        url = await questionnaire_link_for_participant(db, room, row)
        payload = {
            "type": "game_over",
            "roomId": room.id,
            "trialsCompleted": len(room.trial_plan_json["order"]) if room.trial_plan_json else 0,
            "questionnaireUrl": url,
        }
        await self._send_json(room.id, row.participant_id, payload)
        await self._send_json(
            room.id,
            row.participant_id,
            {
                "type": "questionnaire_required",
                "roomId": room.id,
                "url": url,
                "status": row.questionnaire_status,
            },
        )

    async def _broadcast_partner_state(self, db: AsyncSession, room: Room) -> None:
        state = _state(room)
        rows = await self._room_participant_rows(db, room.id)
        bookings = await self._active_bookings(db, room.id)
        role_by_pid = {row.participant_id: row for row in rows}
        participant_ids = list(dict.fromkeys([row.participant_id for row in rows] + [b.participant_id for b in bookings]))
        attended_ids = {
            booking.participant_id for booking in bookings if booking.status == BOOKING_ATTENDED
        }
        for participant_id in participant_ids:
            partner_id = next((pid for pid in participant_ids if pid != participant_id), None)
            partner_row = role_by_pid.get(partner_id) if partner_id else None
            await self._send_json(
                room.id,
                participant_id,
                {
                    "type": "partner_state",
                    "roomId": room.id,
                    "partner": {
                        "online": bool(partner_id and partner_id in self.connections.get(room.id, {})),
                        "entered": bool(partner_id in attended_ids),
                        "startRequested": bool(partner_id and partner_id in state["start_requests"]),
                        "instructionCompleted": bool(partner_row and partner_row.instruction_completed_at is not None),
                        "submitted": bool(partner_row and str(partner_row.role) in state["submissions"]),
                        "ready": bool(partner_row and state["rest_ready"].get(str(partner_row.role))),
                        "disconnectedUntil": state["disconnected"].get(partner_id) if partner_id else None,
                    },
                },
            )

    async def _archive_payload(self, db: AsyncSession, room: Room, participant_id: str) -> dict:
        rows = await db.execute(
            select(RoomParticipant).where(
                RoomParticipant.room_id == room.id, RoomParticipant.participant_id == participant_id
            )
        )
        role_row = rows.scalars().first()
        exited_query = await db.execute(
            select(RoomEvent.participant_id, RoomEvent.payload_json).where(
                RoomEvent.room_id == room.id,
                RoomEvent.type == "participant_exited",
            )
        )
        exit_reasons: dict[str, str] = {}
        for exited_participant_id, payload in exited_query.all():
            if exited_participant_id is None:
                continue
            reason = (payload or {}).get("reason")
            exit_reasons[exited_participant_id] = (
                "inactivity" if reason == "inactivity" else "manual"
            )
        self_exited = participant_id in exit_reasons
        self_exit_reason = exit_reasons.get(participant_id)
        partner_exit_reason = next(
            (
                reason
                for exited_participant_id, reason in exit_reasons.items()
                if exited_participant_id != participant_id
            ),
            None,
        )
        booking_query = await db.execute(
            select(Booking).where(
                Booking.room_id == room.id,
                Booking.participant_id == participant_id,
                Booking.status == BOOKING_ATTENDED,
            )
        )
        booking = booking_query.scalars().first()
        if booking is None:
            booking_query = await db.execute(
                select(Booking).where(Booking.room_id == room.id, Booking.participant_id == participant_id)
            )
            booking = booking_query.scalars().first()
        payment_query = await db.execute(
            select(Payment).where(Payment.room_id == room.id, Payment.participant_id == participant_id)
        )
        payment = payment_query.scalars().first()
        self_attended = booking is not None and booking.status == BOOKING_ATTENDED
        instruction_started = bool(
            role_row is not None and role_row.instruction_started_at is not None
        )
        early_exit = (
            room.archive_reason in ARCHIVE_EARLY_EXIT_REASONS and instruction_started
        )
        showup_pay_cents = get_room_payment(room)["showupPayCents"] if early_exit else 0
        completed_elsewhere = (
            await participant_completed_elsewhere(db, participant_id, room.id)
            if early_exit
            else False
        )
        return {
            "reason": room.archive_reason,
            "selfExited": self_exited,
            "selfExitReason": self_exit_reason,
            "partnerExitReason": partner_exit_reason,
            "selfAttended": self_attended,
            "earlyExit": early_exit,
            "selfQuestionnaireStatus": role_row.questionnaire_status if role_row else None,
            "selfCompleted": bool(
                role_row is not None and role_row.questionnaire_status == QUESTIONNAIRE_COMPLETED
            ),
            "questionnaireRequired": (
                early_exit
                and (booking is None or booking.allow_rebook is None)
                and payment is None
                and (role_row is None or role_row.questionnaire_status != QUESTIONNAIRE_COMPLETED)
                and not completed_elsewhere
            ),
            "showupPayCents": showup_pay_cents,
            "externalPaid": booking.external_paid if booking else None,
            "hasManualPayment": (
                payment is not None and payment.source != PAYMENT_SOURCE_COMPUTED
            ),
            "canRebook": await can_rebook_for_participant(db, room, participant_id),
            "rewardKind": participant_reward_kind(payment),
        }

    async def notify_room(self, room_id: str) -> None:
        async with room_lock(room_id):
            async with session_scope() as db:
                room = await db.get(Room, room_id)
                if room is None:
                    return
                if room.status == ROOM_ARCHIVED:
                    for participant_id in list(self.connections.get(room.id, {}).keys()):
                        await self._send_json(
                            room.id,
                            participant_id,
                            {
                                "type": "room_archived",
                                "roomId": room.id,
                                **await self._archive_payload(db, room, participant_id),
                            },
                        )
                for participant_id in list(self.connections.get(room.id, {}).keys()):
                    await self._send_snapshot(db, room, participant_id)

    async def _notify_archived(self, db: AsyncSession, room: Room) -> None:
        await db.refresh(room)
        for participant_id in list(self.connections.get(room.id, {}).keys()):
            await self._send_json(
                room.id,
                participant_id,
                {
                    "type": "room_archived",
                    "roomId": room.id,
                    **await self._archive_payload(db, room, participant_id),
                },
            )
            await self._send_snapshot(db, room, participant_id)

    async def _broadcast_snapshots(self, db: AsyncSession, room: Room) -> None:
        for participant_id in list(self.connections.get(room.id, {}).keys()):
            await self._send_snapshot(db, room, participant_id)

    async def _send_json(self, room_id: str, participant_id: str, payload: dict) -> None:
        websocket = self.connections.get(room_id, {}).get(participant_id)
        if websocket is None:
            return
        await self._safe_send(websocket, payload)

    async def _safe_send(self, websocket: WebSocket, payload: dict) -> None:
        try:
            await websocket.send_json(payload)
        except (RuntimeError, OSError, WebSocketDisconnect):
            pass

    async def _safe_close(self, websocket: WebSocket, code: int) -> None:
        try:
            await websocket.close(code=code)
        except (RuntimeError, OSError, WebSocketDisconnect):
            pass

    async def _send_error(self, participant_id: str | None, room_id: str | None, code: str, message: str) -> None:
        payload = {"type": "error", "code": code, "message": message}
        if room_id is not None and participant_id is not None:
            await self._send_json(room_id, participant_id, payload)
            return
        if participant_id is None:
            return
        for rid, connections in self.connections.items():
            websocket = connections.get(participant_id)
            if websocket is not None:
                await self._safe_send(websocket, payload)
                return


runtime_manager = RuntimeManager()
