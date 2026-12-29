import math
import random
from dataclasses import dataclass
from numbers import Integral

import numpy as np
from scipy.optimize import linprog

STILL = 0
UP = 1
DOWN = 2
LEFT = 3
RIGHT = 4

_MAX_WAR_PART_SIZE = 6
_WEIGHT_TOLERANCE = 0.05
_MAX_SAFE_INTEGER = 2 ** 53 - 1
_DEFAULT_LOGISTICS_CONSTANT = 6
_LOGISTICS_MIN_DIVISOR = 2

SELECTION_MODE_DISCRETE = "discrete"
SELECTION_MODE_CONTINUOUS = "continuous"
WEIGHT_MODE_PLAYER = "player"
WEIGHT_MODE_EQUAL = "equal"
LOGISTICS_MODE_OFF = "off"
LOGISTICS_MODE_DYNAMIC6 = "dynamic6"
_SOLVER_METHOD = "simplex"


@dataclass(frozen=True)
class Board:
    rows: int
    cols: int
    owners: tuple[int, ...]
    soldiers: tuple[int, ...]


@dataclass(frozen=True)
class TurnResolution:
    board: Board
    pre_combat_policy_p1: tuple[int, ...]
    pre_combat_policy_p2: tuple[int, ...]
    movements_p1: tuple[dict, ...]
    movements_p2: tuple[dict, ...]
    soldier_policy_p1: tuple[int, ...]
    soldier_policy_p2: tuple[int, ...]
    war_location: tuple[int, ...]
    war_lost_p1: tuple[int, ...]
    war_lost_p2: tuple[int, ...]
    logistics_p1: int
    logistics_p2: int
    resolution_details: dict


def valid_selection(cells, rows, cols):
    rows, cols = _validate_size(rows, cols)
    if cells is None:
        raise ValueError("selection 不能为空")
    try:
        items = list(cells)
    except TypeError:
        raise ValueError("selection 必须是索引或 (row, col) 的可迭代对象") from None
    if not items:
        raise ValueError("selection 不能为空")
    result = set()
    for item in items:
        result.add(_selection_to_index(item, rows, cols))
    return sorted(result)


def validate_selection_limit(selected, max_selection_cells):
    if max_selection_cells is None:
        return
    limit = _require_int(max_selection_cells, "max_selection_cells")
    if limit < 1:
        raise ValueError("max_selection_cells 必须是正整数")
    if len(selected) > limit:
        raise ValueError(f"每回合最多选择 {limit} 个格子")


def validate_segments(segments, rows, cols, rules):
    rows, cols = _validate_size(rows, cols)
    normalized_rules = _normalize_rules(rules)
    if normalized_rules["selectionMode"] != SELECTION_MODE_CONTINUOUS:
        raise ValueError("离散模式不能使用 segments")
    parsed = _parse_segments(segments, rows, cols, normalized_rules)
    cells = set()
    for item in parsed:
        cells.update(item["cells"])
    return sorted(cells)


def _normalize_rules(rules, max_selection_cells=None):
    if rules is None:
        selection_limit = None
        if max_selection_cells is not None:
            selection_limit = _require_positive_int(max_selection_cells, "max_selection_cells")
        return {
            "selectionMode": SELECTION_MODE_DISCRETE,
            "selectionLimit": selection_limit,
            "weightMode": None,
            "logisticsMode": LOGISTICS_MODE_OFF,
            "logisticsConstant": _DEFAULT_LOGISTICS_CONSTANT,
        }
    if not isinstance(rules, dict):
        raise ValueError("rules 必须是对象")
    for key in ("selectionMode", "selectionLimit", "weightMode", "logisticsMode"):
        if key not in rules:
            raise ValueError("rules 缺少字段: %s" % key)
    selection_mode = rules["selectionMode"]
    if selection_mode not in (SELECTION_MODE_DISCRETE, SELECTION_MODE_CONTINUOUS):
        raise ValueError("selectionMode 只能是 discrete 或 continuous")
    selection_limit = rules["selectionLimit"]
    if selection_limit is not None:
        selection_limit = _require_positive_int(selection_limit, "selectionLimit")
    weight_mode = rules["weightMode"]
    if selection_mode == SELECTION_MODE_DISCRETE:
        if weight_mode is not None:
            raise ValueError("离散模式 weightMode 必须为 null")
    elif weight_mode not in (WEIGHT_MODE_PLAYER, WEIGHT_MODE_EQUAL):
        raise ValueError("连续模式 weightMode 只能是 player 或 equal")
    logistics_mode = rules["logisticsMode"]
    constant = rules.get("logisticsConstant", _DEFAULT_LOGISTICS_CONSTANT)
    if type(constant) is not int or not 2 <= constant <= 2147483647:
        raise ValueError("logisticsConstant 必须为 2 至 2147483647 的整数")
    if logistics_mode not in (LOGISTICS_MODE_OFF, LOGISTICS_MODE_DYNAMIC6):
        raise ValueError("logisticsMode 只能是 off 或 dynamic6")
    if max_selection_cells is not None:
        legacy_limit = _require_positive_int(max_selection_cells, "max_selection_cells")
        if legacy_limit != selection_limit:
            raise ValueError("max_selection_cells 与规则版本的 selectionLimit 不一致")
    return {
        "selectionMode": selection_mode,
        "selectionLimit": selection_limit,
        "weightMode": weight_mode,
        "logisticsMode": logistics_mode,
        "logisticsConstant": constant,
    }


def _parse_segments(segments, rows, cols, rules):
    if not isinstance(segments, (list, tuple)):
        raise ValueError("segments 必须是数组")
    if not segments:
        raise ValueError("segments 不能为空")
    selection_limit = rules["selectionLimit"]
    if selection_limit is not None and len(segments) > selection_limit:
        raise ValueError("每回合最多选择 %d 条集合区" % selection_limit)
    weight_mode = rules["weightMode"]
    total = rows * cols
    parsed = []
    total_weight = 0
    for position, segment in enumerate(segments):
        if not isinstance(segment, dict):
            raise ValueError("segments 第 %d 项必须是对象" % position)
        if weight_mode == WEIGHT_MODE_PLAYER:
            expected_keys = {"start", "end", "weight"}
        else:
            expected_keys = {"start", "end"}
        if set(segment) != expected_keys:
            if weight_mode == WEIGHT_MODE_EQUAL and "weight" in segment:
                raise ValueError("固定等权模式不能携带 weight")
            raise ValueError("segments 第 %d 项字段无效" % position)
        start = _check_index(segment["start"], total, "segments 第 %d 项的 start" % position)
        end = _check_index(segment["end"], total, "segments 第 %d 项的 end" % position)
        start_row, start_col = divmod(start, cols)
        end_row, end_col = divmod(end, cols)
        if start_row == end_row:
            low = min(start, end)
            high = max(start, end)
            cells = list(range(low, high + 1))
        elif start_col == end_col:
            low = min(start, end)
            high = max(start, end)
            cells = list(range(low, high + 1, cols))
        else:
            raise ValueError("segments 第 %d 项必须位于同一行或同一列" % position)
        if weight_mode == WEIGHT_MODE_PLAYER:
            weight = _require_int(segment["weight"], "segments 第 %d 项的 weight" % position)
            if weight < 0:
                raise ValueError("segments 第 %d 项的 weight 不能为负数" % position)
            if weight > _MAX_SAFE_INTEGER:
                raise ValueError("segments 第 %d 项的 weight 超出安全整数范围" % position)
            total_weight += weight
            raw = {"start": start, "end": end, "weight": weight}
        else:
            weight = 1
            raw = {"start": start, "end": end}
        parsed.append(
            {
                "start": start,
                "end": end,
                "cells": cells,
                "weight": weight,
                "normalizedWeight": None,
                "raw": raw,
            }
        )
    if weight_mode == WEIGHT_MODE_PLAYER:
        if total_weight <= 0:
            raise ValueError("至少一条线段的权重必须大于零")
        for item in parsed:
            item["normalizedWeight"] = item["weight"] / total_weight
    else:
        count = len(parsed)
        for item in parsed:
            item["normalizedWeight"] = 1 / count
    return parsed


def initial_board(rows, cols, spawn_a_index, spawn_b_index, soldiers_a, soldiers_b):
    rows, cols = _validate_size(rows, cols)
    total = rows * cols
    spawn_a_index = _check_index(spawn_a_index, total, "spawn_a_index")
    spawn_b_index = _check_index(spawn_b_index, total, "spawn_b_index")
    if spawn_a_index == spawn_b_index:
        raise ValueError("出生格 A 和出生格 B 不能重合")
    soldiers_a = _require_non_negative_int(soldiers_a, "soldiers_a")
    soldiers_b = _require_non_negative_int(soldiers_b, "soldiers_b")

    # 初始棋盘全部中立，只有两个出生格分别属于玩家 1 和玩家 2。
    owners = [0 for _ in range(total)]
    soldiers = [0 for _ in range(total)]
    owners[spawn_a_index] = 1
    soldiers[spawn_a_index] = soldiers_a
    owners[spawn_b_index] = 2
    soldiers[spawn_b_index] = soldiers_b

    return Board(rows=rows, cols=cols, owners=tuple(owners), soldiers=tuple(soldiers))


def resolve_turn(
    board,
    p1_cells,
    p2_cells,
    *,
    seed,
    base_a_index,
    base_b_index,
    reinforcement_a,
    reinforcement_b,
    max_selection_cells=None,
    rules=None,
    segments_a=None,
    segments_b=None,
    engine_version=None,
):
    _validate_board(board)
    total = board.rows * board.cols
    base_a_index = _check_index(base_a_index, total, "base_a_index")
    base_b_index = _check_index(base_b_index, total, "base_b_index")
    reinforcement_a = _normalize_reinforcement(reinforcement_a, total, "reinforcement_a")
    reinforcement_b = _normalize_reinforcement(reinforcement_b, total, "reinforcement_b")
    normalized_rules = _normalize_rules(rules, max_selection_cells=max_selection_cells)

    owners = [int(owner) for owner in board.owners]
    soldiers = [int(soldier) for soldier in board.soldiers]

    if normalized_rules["selectionMode"] == SELECTION_MODE_CONTINUOUS:
        if segments_a is None or segments_b is None:
            raise ValueError("连续模式需要提供 segments_a 和 segments_b")
        parsed_a = _parse_segments(segments_a, board.rows, board.cols, normalized_rules)
        parsed_b = _parse_segments(segments_b, board.rows, board.cols, normalized_rules)
        pos_list_a = _expanded_segment_cells(parsed_a)
        pos_list_b = _expanded_segment_cells(parsed_b)
        if p1_cells is not None and not _selection_is_empty(p1_cells):
            if valid_selection(p1_cells, board.rows, board.cols) != pos_list_a:
                raise ValueError("player1 的 cells 与 segments 展开结果不一致")
        if p2_cells is not None and not _selection_is_empty(p2_cells):
            if valid_selection(p2_cells, board.rows, board.cols) != pos_list_b:
                raise ValueError("player2 的 cells 与 segments 展开结果不一致")
        segments_raw_a = [dict(item["raw"]) for item in parsed_a]
        segments_raw_b = [dict(item["raw"]) for item in parsed_b]
        normalized_weights_a = [item["normalizedWeight"] for item in parsed_a]
        normalized_weights_b = [item["normalizedWeight"] for item in parsed_b]

        solved_a = _solve_continuous_player(
            parsed_a, owners, soldiers, board.rows, board.cols, 1, normalized_rules["logisticsConstant"]
        )
        solved_b = _solve_continuous_player(
            parsed_b, owners, soldiers, board.rows, board.cols, 2, normalized_rules["logisticsConstant"]
        )
        pre_combat_policy_a = solved_a["pre_combat_policy"]
        pre_combat_policy_b = solved_b["pre_combat_policy"]
        movements_a = solved_a["movements"]
        movements_b = solved_b["movements"]
        solver_status_a = solved_a["status"]
        solver_status_b = solved_b["status"]
        rounding_delta_a = solved_a["rounding_delta"]
        rounding_delta_b = solved_b["rounding_delta"]
    else:
        if segments_a is not None or segments_b is not None:
            raise ValueError("离散模式不能提供 segments")
        if p1_cells is None or p2_cells is None:
            raise ValueError("selection 不能为空")
        pos_list_a = valid_selection(p1_cells, board.rows, board.cols)
        pos_list_b = valid_selection(p2_cells, board.rows, board.cols)
        validate_selection_limit(pos_list_a, normalized_rules["selectionLimit"])
        validate_selection_limit(pos_list_b, normalized_rules["selectionLimit"])
        segments_raw_a = []
        segments_raw_b = []
        normalized_weights_a = []
        normalized_weights_b = []
        solved_a = _solve_discrete_player(
            pos_list_a, owners, soldiers, board.rows, board.cols, 1
        )
        solved_b = _solve_discrete_player(
            pos_list_b, owners, soldiers, board.rows, board.cols, 2
        )
        pre_combat_policy_a = solved_a["pre_combat_policy"]
        pre_combat_policy_b = solved_b["pre_combat_policy"]
        movements_a = solved_a["movements"]
        movements_b = solved_b["movements"]
        solver_status_a = None
        solver_status_b = None
        rounding_delta_a = []
        rounding_delta_b = []

    rng, np_rng = _make_rngs(seed)
    return _forward_next_step(
        pre_combat_policy_a,
        pre_combat_policy_b,
        owners,
        board.rows,
        board.cols,
        reinforcement_a,
        reinforcement_b,
        rng,
        np_rng,
        pre_combat_policy_a=pre_combat_policy_a,
        pre_combat_policy_b=pre_combat_policy_b,
        movements_a=movements_a,
        movements_b=movements_b,
        logistics_mode=normalized_rules["logisticsMode"],
        logistics_constant=normalized_rules["logisticsConstant"],
        adjacent_retreat=(
            normalized_rules["selectionMode"] == SELECTION_MODE_CONTINUOUS
            if engine_version is None else int(engine_version) >= 3
        ),
        selections_a=pos_list_a,
        selections_b=pos_list_b,
        segments_a=segments_raw_a,
        segments_b=segments_raw_b,
        normalized_weights_a=normalized_weights_a,
        normalized_weights_b=normalized_weights_b,
        solver_status_a=solver_status_a,
        solver_status_b=solver_status_b,
        rounding_delta_a=rounding_delta_a,
        rounding_delta_b=rounding_delta_b,
    )


def resolve_forced_turn(
    board,
    *,
    seed,
    base_a_index,
    base_b_index,
    reinforcement_a,
    reinforcement_b,
    rules=None,
):
    _validate_board(board)
    total = board.rows * board.cols
    base_a_index = _check_index(base_a_index, total, "base_a_index")
    base_b_index = _check_index(base_b_index, total, "base_b_index")
    reinforcement_a = _normalize_reinforcement(reinforcement_a, total, "reinforcement_a")
    reinforcement_b = _normalize_reinforcement(reinforcement_b, total, "reinforcement_b")
    normalized_rules = _normalize_rules(rules)

    owners = [int(owner) for owner in board.owners]
    soldiers = [int(soldier) for soldier in board.soldiers]
    count_a = owners.count(1)
    count_b = owners.count(2)
    if count_a > 0 and count_b > 0:
        raise ValueError("双方都还有领地，不能进行补算回合")

    # 与参考实现一致：玩家1领地归零时由玩家1补零；双方都归零时同样按玩家1归零处理。
    if count_a == 0:
        soldier_policy_a = [0 for _ in range(total)]
        soldier_policy_b = list(soldiers)
    else:
        soldier_policy_a = list(soldiers)
        soldier_policy_b = [0 for _ in range(total)]

    rng, np_rng = _make_rngs(seed)
    return _forward_next_step(
        soldier_policy_a,
        soldier_policy_b,
        owners,
        board.rows,
        board.cols,
        reinforcement_a,
        reinforcement_b,
        rng,
        np_rng,
        pre_combat_policy_a=soldier_policy_a,
        pre_combat_policy_b=soldier_policy_b,
        movements_a=(),
        movements_b=(),
        logistics_mode=normalized_rules["logisticsMode"],
        logistics_constant=normalized_rules["logisticsConstant"],
        segments_a=[],
        segments_b=[],
        normalized_weights_a=[],
        normalized_weights_b=[],
        solver_status_a=None,
        solver_status_b=None,
        rounding_delta_a=[],
        rounding_delta_b=[],
    )


def player_without_territory(board):
    _validate_board(board)
    has_p1 = 1 in board.owners
    has_p2 = 2 in board.owners
    if has_p1 == has_p2:
        return None
    return 2 if has_p1 else 1


def annihilation_result(board):
    _validate_board(board)
    has_p1 = 1 in board.owners
    has_p2 = 2 in board.owners
    if has_p1 and has_p2:
        return False, None
    if has_p1:
        return True, 1
    if has_p2:
        return True, 2
    return True, None


def total_soldiers(board, player):
    _validate_board(board)
    player = _require_int(player, "player")
    if player not in (1, 2):
        raise ValueError("player 只能取 1 或 2")
    return sum(int(board.soldiers[i]) for i in range(len(board.owners)) if board.owners[i] == player)


def _validate_size(rows, cols):
    rows = _require_int(rows, "rows")
    cols = _require_int(cols, "cols")
    if rows < 1 or cols < 1:
        raise ValueError("rows 和 cols 必须大于零")
    return rows, cols


def _require_int(value, name):
    if not isinstance(value, Integral) or isinstance(value, bool):
        raise ValueError("%s 必须是整数" % name)
    return int(value)


def _require_non_negative_int(value, name):
    number = _require_int(value, name)
    if number < 0:
        raise ValueError("%s 不能为负数" % name)
    return number


def _require_positive_int(value, name):
    number = _require_int(value, name)
    if number <= 0:
        raise ValueError("%s 必须是正整数" % name)
    return number


def _expanded_segment_cells(parsed_segments):
    cells = set()
    for item in parsed_segments:
        cells.update(item["cells"])
    return sorted(cells)


def _selection_is_empty(cells):
    try:
        return len(cells) == 0
    except TypeError:
        return False


def _check_index(index, total, name):
    index = _require_int(index, name)
    if not 0 <= index < total:
        raise ValueError("%s 越界" % name)
    return index


def _selection_to_index(item, rows, cols):
    total = rows * cols
    if isinstance(item, Integral) and not isinstance(item, bool):
        index = int(item)
        if not 0 <= index < total:
            raise ValueError("选择索引越界: %d" % index)
        return index
    try:
        values = tuple(item)
    except TypeError:
        raise ValueError("selection 的每一项必须是索引或 (row, col)") from None
    if len(values) != 2:
        raise ValueError("selection 的坐标必须是 (row, col)")
    row = _require_int(values[0], "row")
    col = _require_int(values[1], "col")
    if not 0 <= row < rows or not 0 <= col < cols:
        raise ValueError("选择坐标越界: (%d, %d)" % (row, col))
    return row * cols + col


def _validate_board(board):
    if not isinstance(board, Board):
        raise ValueError("board 必须是 Board")
    rows, cols = _validate_size(board.rows, board.cols)
    total = rows * cols
    if len(board.owners) != total:
        raise ValueError("board.owners 长度必须等于 rows * cols")
    if len(board.soldiers) != total:
        raise ValueError("board.soldiers 长度必须等于 rows * cols")
    for owner in board.owners:
        value = _require_int(owner, "owner")
        if value not in (0, 1, 2):
            raise ValueError("owner 只能取 0、1、2")
    for soldier in board.soldiers:
        _require_non_negative_int(soldier, "soldier")


def _normalize_reinforcement(values, total, name):
    try:
        items = list(values)
    except TypeError:
        raise ValueError("%s 必须是长度 %d 的列表" % (name, total)) from None
    if len(items) != total:
        raise ValueError("%s 长度必须等于 rows * cols" % name)
    return [_require_int(value, name) for value in items]


def _make_rngs(seed):
    seed = _require_non_negative_int(seed, "seed")
    # np.random.RandomState 只接受 32 位种子；随机源仍完全由 seed 决定。
    return random.Random(seed), np.random.RandomState(seed % (2 ** 32))


def _calculate_relative_location(index, relative_index, cols):
    row = index // cols
    col = index % cols
    relative_row = relative_index // cols
    relative_col = relative_index % cols
    if relative_row > row and relative_col > col:
        return [RIGHT, DOWN]
    if relative_row > row and relative_col == col:
        return [DOWN]
    if relative_row > row and relative_col < col:
        return [LEFT, DOWN]
    if relative_row == row and relative_col > col:
        return [RIGHT]
    if relative_row == row and relative_col == col:
        return [STILL]
    if relative_row == row and relative_col < col:
        return [LEFT]
    if relative_row < row and relative_col > col:
        return [RIGHT, UP]
    if relative_row < row and relative_col == col:
        return [UP]
    if relative_row < row and relative_col < col:
        return [LEFT, UP]
    raise ValueError("无法计算相对方向")


def _calculate_2d_distance(index1, index2, cols):
    return abs(index1 // cols - index2 // cols) + abs(index1 % cols - index2 % cols)


def _find_the_nearest(index, defend_list, cols):
    distances = [_calculate_2d_distance(index, defend_index, cols) for defend_index in defend_list]
    return defend_list[distances.index(min(distances))]


def _check_directions(index, directions, owners, opponent, rows, cols, target):
    result = [directions[i] for i in range(len(directions))]
    row = index // cols
    col = index % cols
    for direction in result:
        if direction == RIGHT:
            if col + 1 < cols and owners[index + 1] == opponent and index + 1 != target:
                directions.remove(RIGHT)
        if direction == LEFT:
            if col - 1 >= 0 and owners[index - 1] == opponent and index - 1 != target:
                directions.remove(LEFT)
        if direction == UP:
            if row - 1 >= 0 and owners[index - cols] == opponent and index - cols != target:
                directions.remove(UP)
        if direction == DOWN:
            if row + 1 < rows and owners[index + cols] == opponent and index + cols != target:
                directions.remove(DOWN)
    return directions


def _merge_direction(direction_list, temp_list):
    result = []
    defend_line_belong = []
    for i in range(len(direction_list)):
        temp1 = direction_list[i]
        temp2 = temp_list[i]
        for j in range(len(temp2)):
            if temp2[j] in temp1:
                defend_line_belong.append([i, temp1.index(temp2[j])])
            if temp2[j] not in temp1:
                temp1.append(temp2[j])
                defend_line_belong.append([i, len(temp1) - 1])
        result.append(temp1)
    return result, defend_line_belong


def _unfold(index_list, direction_list, defend_line_belong_list):
    index_unfold = []
    direction_unfold = []
    defend_line_unfold = [[] for _ in range(len(defend_line_belong_list))]
    for i in range(len(direction_list)):
        for j in range(len(direction_list[i])):
            index_unfold.append(index_list[i])
            direction_unfold.append(direction_list[i][j])
            for k in range(len(defend_line_belong_list)):
                if [i, j] in defend_line_belong_list[k]:
                    defend_line_unfold[k].append(len(index_unfold) - 1)
    return index_unfold, direction_unfold, defend_line_unfold


def _generate_direction(pos_list, owners, rows, cols, player):
    opponent = 2 if player == 1 else 1
    direction_list = []
    index_list = []
    defend_line_belong_list = []
    for i in range(len(pos_list)):
        defend_list = [pos_list[i]]
        temp_list = []
        for j in range(len(owners)):
            if owners[j] == player:
                nearest = _find_the_nearest(j, defend_list, cols)
                relative = _calculate_relative_location(j, nearest, cols)
                temp_list.append(
                    _check_directions(j, relative, owners, opponent, rows, cols, nearest)
                )
                if i == 0:
                    index_list.append(j)
        if i == 0:
            direction_list = temp_list
        direction_list, defend_line_belong = _merge_direction(direction_list, temp_list)
        defend_line_belong_list.append(defend_line_belong)
    index_list, direction_list, defend_line_belong_list = _unfold(
        index_list, direction_list, defend_line_belong_list
    )
    return index_list, direction_list, defend_line_belong_list


def _calculate_toward_list(index_list, direction_list, cols):
    result = []
    for i in range(len(index_list)):
        if direction_list[i] == UP:
            result.append(index_list[i] - cols)
        if direction_list[i] == DOWN:
            result.append(index_list[i] + cols)
        if direction_list[i] == LEFT:
            result.append(index_list[i] - 1)
        if direction_list[i] == RIGHT:
            result.append(index_list[i] + 1)
        if direction_list[i] == STILL:
            result.append(index_list[i])
    return result


def _find_current_base_index(owners, cols, player):
    owned = [index for index, owner in enumerate(owners) if owner == player]
    if not owned:
        return None
    best = owned[0]
    best_total = None
    for candidate in owned:
        total_distance = sum(
            _calculate_2d_distance(candidate, other, cols) for other in owned
        )
        if best_total is None or total_distance < best_total:
            best_total = total_distance
            best = candidate
    return best


def _calculate_dynamic6_rate(index, center, cols, constant=_DEFAULT_LOGISTICS_CONSTANT):
    if center is None:
        return 0.0
    distance = _calculate_2d_distance(index, center, cols)
    return 1 / max(constant - distance, _LOGISTICS_MIN_DIVISOR)


def _find_nearest_in_segment(index, segment_cells, cols):
    nearest = segment_cells[0]
    nearest_distance = _calculate_2d_distance(index, nearest, cols)
    for candidate in segment_cells[1:]:
        distance = _calculate_2d_distance(index, candidate, cols)
        if distance < nearest_distance:
            nearest = candidate
            nearest_distance = distance
    return nearest


def _generate_continuous_edges(parsed_segments, owners, cols, player):
    sources = [index for index, owner in enumerate(owners) if owner == player]
    if not sources:
        return [], [], [], []
    edge_entries = []
    for source in sources:
        entries = []
        direction_entries = {}
        for segment_index, segment in enumerate(parsed_segments):
            nearest = _find_nearest_in_segment(source, segment["cells"], cols)
            directions = _calculate_relative_location(source, nearest, cols)
            for direction in directions:
                entry = direction_entries.get(direction)
                if entry is None:
                    entry = {"direction": direction, "segments": [segment_index]}
                    direction_entries[direction] = entry
                    entries.append(entry)
                elif segment_index not in entry["segments"]:
                    entry["segments"].append(segment_index)
        for entry in entries:
            edge_entries.append((source, entry))
    index_list = []
    direction_list = []
    for source, entry in edge_entries:
        index_list.append(source)
        direction_list.append(entry["direction"])
    toward_list = _calculate_toward_list(index_list, direction_list, cols)
    defend_line_belong = [[] for _ in parsed_segments]
    for edge_index, (_, entry) in enumerate(edge_entries):
        for segment_index in entry["segments"]:
            defend_line_belong[segment_index].append(edge_index)
    return index_list, direction_list, toward_list, defend_line_belong


def _linear_programing_continuous(
    owners,
    soldiers,
    index_list,
    toward_list,
    defend_line_belong,
    normalized_weights,
    center,
    cols,
    player,
    logistics_constant,
):
    move_length = len(toward_list)
    target_cells = sorted(set(toward_list))
    objective = [0.0] * move_length
    for cell in target_cells:
        objective.append(_calculate_dynamic6_rate(cell, center, cols, logistics_constant))

    lhs_ineq = []
    rhs_ineq = []
    for segment_index, belonging in enumerate(defend_line_belong):
        for cell in range(len(owners)):
            if owners[cell] != player:
                continue
            row = [0.0] * len(objective)
            for edge_index in belonging:
                if index_list[edge_index] == cell:
                    row[edge_index] = -1.0
            lhs_ineq.append(row)
            rhs_ineq.append(
                soldiers[cell]
                * (normalized_weights[segment_index] - _WEIGHT_TOLERANCE)
                * -1
            )

    lhs_eq = []
    rhs_eq = []
    for cell in range(len(owners)):
        row = [0.0] * len(objective)
        flag = False
        for edge_index in range(move_length):
            if index_list[edge_index] == cell:
                row[edge_index] = 1.0
                flag = True
        if flag:
            lhs_eq.append(row)
            rhs_eq.append(soldiers[cell])
    target_position = 0
    for cell in range(len(owners)):
        row = [0.0] * len(objective)
        flag = False
        for edge_index in range(move_length):
            if toward_list[edge_index] == cell:
                row[edge_index] = 1.0
                row[move_length + target_position] = -1.0
                flag = True
        if flag:
            lhs_eq.append(row)
            rhs_eq.append(0)
            target_position += 1

    bounds = [(1, None) for _ in range(len(objective))]
    opt = linprog(
        c=objective,
        A_ub=lhs_ineq,
        b_ub=rhs_ineq,
        A_eq=lhs_eq,
        b_eq=rhs_eq,
        bounds=bounds,
        method=_SOLVER_METHOD,
    )
    if opt.success:
        status = {"status": "optimal", "code": int(opt.status)}
        soldiers_move = [int(round(float(opt.x[index]))) for index in range(move_length)]
    else:
        status = {"status": "fallback", "code": int(opt.status)}
        soldiers_move = [
            int(round(soldiers[index_list[index]] / index_list.count(index_list[index])))
            for index in range(move_length)
        ]
    return soldiers_move, status


def _skipped_solver_status():
    return {"status": "skipped", "code": None}


def _rounding_delta_records(soldiers, index_list, soldiers_move):
    sources = sorted(set(index_list))
    records = []
    for source in sources:
        moved = 0
        for edge_index in range(len(index_list)):
            if index_list[edge_index] == source:
                moved += int(soldiers_move[edge_index])
        delta = int(soldiers[source]) - moved
        if delta != 0:
            records.append({"source": int(source), "delta": delta})
    return records


def _solve_continuous_player(
    parsed_segments, owners, soldiers, rows, cols, player, logistics_constant
):
    total = rows * cols
    if not any(owner == player for owner in owners):
        return {
            "pre_combat_policy": [0] * total,
            "movements": (),
            "status": _skipped_solver_status(),
            "rounding_delta": [],
        }
    index_list, _, toward_list, defend_line_belong = (
        _generate_continuous_edges(parsed_segments, owners, cols, player)
    )
    center = _find_current_base_index(owners, cols, player)
    normalized_weights = [item["normalizedWeight"] for item in parsed_segments]
    soldiers_move, status = _linear_programing_continuous(
        owners,
        soldiers,
        index_list,
        toward_list,
        defend_line_belong,
        normalized_weights,
        center,
        cols,
        player,
        logistics_constant,
    )
    pre_combat_policy = _move_soldiers(soldiers_move, toward_list, owners)
    movements = _build_movements(index_list, toward_list, soldiers_move)
    rounding_delta = _rounding_delta_records(soldiers, index_list, soldiers_move)
    return {
        "pre_combat_policy": pre_combat_policy,
        "movements": movements,
        "status": status,
        "rounding_delta": rounding_delta,
    }


def _solve_discrete_player(pos_list, owners, soldiers, rows, cols, player):
    index_list, direction_list, _ = _generate_direction(
        pos_list, owners, rows, cols, player
    )
    soldiers_move, toward_list = _linear_programing(
        cols, soldiers, index_list, direction_list
    )
    pre_combat_policy = _move_soldiers(soldiers_move, toward_list, owners)
    movements = _build_movements(index_list, toward_list, soldiers_move)
    return {
        "pre_combat_policy": pre_combat_policy,
        "movements": movements,
    }


def _linear_programing(cols, soldiers, index_list, direction_list):
    toward_list = _calculate_toward_list(index_list, direction_list, cols)
    soldiers_move = [
        round(soldiers[index_list[i]] / index_list.count(index_list[i]))
        for i in range(len(index_list))
    ]
    return soldiers_move, toward_list


def _move_soldiers(soldiers_move, toward_list, owners):
    soldier_policy = [0 for _ in range(len(owners))]
    for i in range(len(toward_list)):
        soldier_policy[toward_list[i]] += soldiers_move[i]
    return [round(soldier_policy[i]) for i in range(len(owners))]


def _build_movements(index_list, toward_list, soldiers_move):
    grouped: dict[tuple[int, int], int] = {}
    for source, target, soldiers in zip(index_list, toward_list, soldiers_move):
        count = int(soldiers)
        if count <= 0:
            continue
        key = (int(source), int(target))
        grouped[key] = grouped.get(key, 0) + count
    return tuple(
        {"from": source, "to": target, "soldiers": grouped[(source, target)]}
        for source, target in sorted(grouped)
    )


def _is_adjacent(index_a, index_b, cols):
    return _calculate_2d_distance(index_a, index_b, cols) == 1


def _is_adjacent_to_any(index, subset, cols):
    return any(_is_adjacent(index, member, cols) for member in subset)


def _add_war_part(index, war_parts, cols):
    for part in war_parts:
        if len(part) < _MAX_WAR_PART_SIZE and _is_adjacent_to_any(index, part, cols):
            part.append(index)
            return war_parts
    war_parts.append([index])
    return war_parts


def _generate_war_parts(war_location, cols):
    if not war_location:
        return []
    war_parts = [[war_location[0]]]
    for index in war_location[1:]:
        war_parts = _add_war_part(index, war_parts, cols)
    return war_parts


def _calculate_winner(soldiers_a, soldiers_b, rng):
    ratio = soldiers_a / (soldiers_a + soldiers_b)
    coin = rng.uniform(0, 1)
    if coin < ratio:
        return 1
    return 2


def _calculate_lost_rate(soldiers_a, soldiers_b):
    factor_a = 0.02
    factor_b = 0.8
    if soldiers_a < 1:
        return [1, 0]
    if soldiers_b < 1:
        return [0, 1]
    if soldiers_b >= soldiers_a:
        lost_rate_a = factor_a * math.exp(factor_b * (soldiers_b / soldiers_a - 1))
        lost_rate_b = factor_a * math.exp(factor_b * (1 - soldiers_b / soldiers_a))
    else:
        lost_rate_a = factor_a * math.exp(factor_b * (1 - soldiers_a / soldiers_b))
        lost_rate_b = factor_a * math.exp(factor_b * (soldiers_a / soldiers_b - 1))
    return [min(lost_rate_a, 1), min(lost_rate_b, 1)]


def _simulate_war_process(soldiers_a, soldiers_b, rng, np_rng):
    lost_limit = 0.7
    initial_soldiers_a = soldiers_a
    initial_soldiers_b = soldiers_b

    while True:
        lost_rate = _calculate_lost_rate(soldiers_a, soldiers_b)
        lamda_a = max(round(soldiers_a * lost_rate[0]), 1)
        lamda_b = max(round(soldiers_b * lost_rate[1]), 1)
        lost_soldier_a = np_rng.poisson(lamda_a, 1)
        lost_soldier_b = np_rng.poisson(lamda_b, 1)
        soldiers_a -= lost_soldier_a[0]
        soldiers_b -= lost_soldier_b[0]
        soldiers_a = max(soldiers_a, 0)
        soldiers_b = max(soldiers_b, 0)
        if soldiers_b == 0:
            return soldiers_a, soldiers_b, 1
        elif soldiers_a == 0:
            return soldiers_a, soldiers_b, 2
        if soldiers_a / initial_soldiers_a < lost_limit and soldiers_b / initial_soldiers_b >= lost_limit:
            return soldiers_a, soldiers_b, 2
        if soldiers_a / initial_soldiers_a >= lost_limit and soldiers_b / initial_soldiers_b < lost_limit:
            return soldiers_a, soldiers_b, 1
        if soldiers_a / initial_soldiers_a < lost_limit and soldiers_b / initial_soldiers_b < lost_limit:
            return soldiers_a, soldiers_b, _calculate_winner(soldiers_a, soldiers_b, rng)


def _simulate_winning_rate(soldiers_a, soldiers_b, rng, np_rng):
    simulate_round = 100
    lost_list_a = []
    lost_list_b = []
    outcome_list = []
    for _ in range(simulate_round):
        remaining_a, remaining_b, winner = _simulate_war_process(soldiers_a, soldiers_b, rng, np_rng)
        outcome_list.append(winner)
        lost_list_a.append((soldiers_a - remaining_a) / soldiers_a)
        lost_list_b.append((soldiers_b - remaining_b) / soldiers_b)
    winning_rate_a = outcome_list.count(1) / simulate_round
    return np.mean(lost_list_a), np.mean(lost_list_b), winning_rate_a


def _compute_adjacent(binary_index, war_parts, cols):
    adjacent_list = [[] for _ in range(len(war_parts))]
    for i in range(len(war_parts)):
        for j in range(len(war_parts)):
            if _is_adjacent(war_parts[i], war_parts[j], cols):
                adjacent_list[i].append(j)

    adjacent_grids = 0
    for i in range(len(binary_index)):
        for j in range(len(adjacent_list[i])):
            if binary_index[i] == binary_index[adjacent_list[i][j]]:
                adjacent_grids += 1
    return adjacent_grids / 2


def _normalize(values):
    if values == [] or sum(values) == 0:
        return []
    total = sum(values)
    return [values[i] / total for i in range(len(values))]


def _generate_winner_list(winning_rate_a_list, war_part, cols, rng):
    def binary(number):
        return "" if number == 0 else binary(number // 2) + str(number % 2)

    correlation_rate = 2 ** (1 / len(war_part))

    result = [0 for _ in range(2 ** len(winning_rate_a_list))]
    distribution = []
    distribution_indicator = []
    for i in range(len(result)):
        value = 1
        binary_index = list(map(int, binary(i)))
        while len(binary_index) < len(winning_rate_a_list):
            binary_index.insert(0, 0)
        for j in range(len(winning_rate_a_list)):
            value = (
                value
                * (winning_rate_a_list[j] ** binary_index[j])
                * ((1 - winning_rate_a_list[j]) ** (1 - binary_index[j]))
            )
        adjacent = _compute_adjacent(binary_index, war_part, cols)
        value = value * correlation_rate ** adjacent
        distribution.append(value)
        distribution_indicator.append(binary_index)
    distribution[0] = distribution[0] * correlation_rate
    distribution[-1] = distribution[-1] * correlation_rate
    distribution = _normalize(distribution)

    temp = 0
    coin = rng.uniform(0, 1)
    result_index = 0
    for i in range(len(distribution)):
        temp += distribution[i]
        if coin < temp:
            result_index = i
            break
    return distribution_indicator[result_index]


def _find_retrieve_location(index, war_location, cols, player):
    if player == 1:
        while index % cols > 0:
            index -= 1
            if index not in war_location:
                return index
        return -1
    if player == 2:
        while index % cols < cols - 1:
            index += 1
            if index not in war_location:
                return index
        return -1
    raise ValueError("player 只能取 1 或 2")


def _settle_retreats(owners, armies, losses, retreats, cols, rng):
    """退兵按同一份战后快照选择相邻格，双方争夺的中立格本回合关闭。"""
    territory = [1 if a else 2 if b else old
                 for old, a, b in zip(owners, armies[0], armies[1])]
    routes = []
    for source, role, count, loss_index in retreats:
        row, col = divmod(source, cols)
        preferred = source + (-1 if role == 1 else 1)
        own, neutral, route = [], [], []
        for target in (source - 1, source + 1, source - cols, source + cols):
            if not 0 <= target < len(territory):
                continue
            r, c = divmod(target, cols)
            if abs(row - r) + abs(col - c) != 1 or territory[target] not in (0, role):
                continue
            if target == preferred:
                route.append(target)
            elif territory[target] == role:
                own.append(target)
            else:
                neutral.append(target)
        rng.shuffle(own)
        rng.shuffle(neutral)
        routes.append(route + own + neutral)

    blocked = set()
    while True:
        targets = [next((i for i in route if i not in blocked), None) for route in routes]
        claims = {1: set(), 2: set()}
        for (_, role, _, _), target in zip(retreats, targets):
            if target is not None:
                claims[role].add(target)
        conflicts = claims[1] & claims[2]
        if not conflicts:
            break
        blocked.update(conflicts)

    for (_, role, count, loss_index), target in zip(retreats, targets):
        if target is None:
            losses[role - 1][loss_index] += count
        else:
            armies[role - 1][target] += count


def _simulate_war(soldier_policy_a, soldier_policy_b, cols, rng, np_rng, *, retreat_owners=None):
    retreats = []
    soldier_policy_a_new = list(soldier_policy_a)
    soldier_policy_b_new = list(soldier_policy_b)

    war_lost_a = []
    war_lost_b = []

    war_location = [
        i
        for i in range(len(soldier_policy_a))
        if soldier_policy_a[i] > 0 and soldier_policy_b[i] > 0
    ]
    war_parts = _generate_war_parts(war_location, cols)

    for part in war_parts:
        winning_rate_a_list = []
        for cell in part:
            lost_rate_a, lost_rate_b, winning_rate_a = _simulate_winning_rate(
                soldier_policy_a_new[cell], soldier_policy_b_new[cell], rng, np_rng
            )
            war_lost_a.append(round(soldier_policy_a_new[cell] * lost_rate_a))
            soldier_policy_a_new[cell] = round(soldier_policy_a_new[cell] * (1 - lost_rate_a))

            war_lost_b.append(round(soldier_policy_b_new[cell] * lost_rate_b))
            soldier_policy_b_new[cell] = round(soldier_policy_b_new[cell] * (1 - lost_rate_b))

            winning_rate_a_list.append(winning_rate_a)

        winner_list = _generate_winner_list(winning_rate_a_list, part, cols, rng)
        for j in range(len(part)):
            role = 2 if winner_list[j] == 1 else 1
            army = soldier_policy_b_new if role == 2 else soldier_policy_a_new
            source = part[j]
            count, army[source] = army[source], 0
            if not count:
                continue
            if retreat_owners is not None:
                retreats.append((source, role, count, len(war_lost_a) - len(part) + j))
            else:
                target = _find_retrieve_location(source, war_location, cols, role)
                if target >= 0:
                    army[target] += count

    if retreats:
        _settle_retreats(
            retreat_owners, (soldier_policy_a_new, soldier_policy_b_new),
            (war_lost_a, war_lost_b), retreats, cols, rng,
        )

    return soldier_policy_a_new, soldier_policy_b_new, war_lost_a, war_lost_b


def _forward_next_step(
    soldier_policy_a,
    soldier_policy_b,
    owners,
    rows,
    cols,
    reinforcement_a,
    reinforcement_b,
    rng,
    np_rng,
    *,
    pre_combat_policy_a,
    pre_combat_policy_b,
    movements_a,
    movements_b,
    logistics_mode=LOGISTICS_MODE_OFF,
    logistics_constant=_DEFAULT_LOGISTICS_CONSTANT,
    selections_a=None,
    selections_b=None,
    segments_a=(),
    segments_b=(),
    normalized_weights_a=(),
    normalized_weights_b=(),
    solver_status_a=None,
    solver_status_b=None,
    rounding_delta_a=(),
    rounding_delta_b=(),
    adjacent_retreat=False,
):
    total = len(owners)
    war_location = [
        i
        for i in range(total)
        if soldier_policy_a[i] > 0 and soldier_policy_b[i] > 0
    ]

    post_combat_a, post_combat_b, war_lost_a, war_lost_b = _simulate_war(
        soldier_policy_a, soldier_policy_b, cols, rng, np_rng,
        retreat_owners=owners if adjacent_retreat else None,
    )

    owners_new = [0 for _ in range(total)]
    for i in range(total):
        if post_combat_a[i] > 0:
            owners_new[i] = 1
        if post_combat_b[i] > 0:
            owners_new[i] = 2
        if post_combat_a[i] == post_combat_b[i] == 0:
            owners_new[i] = owners[i]

    post_combat_soldiers = [
        max(post_combat_a[i], post_combat_b[i], 0) for i in range(total)
    ]
    center_before_march_a = _find_current_base_index(owners, cols, 1)
    center_before_march_b = _find_current_base_index(owners, cols, 2)
    center_after_combat_a = _find_current_base_index(owners_new, cols, 1)
    center_after_combat_b = _find_current_base_index(owners_new, cols, 2)

    if logistics_mode == LOGISTICS_MODE_DYNAMIC6:
        # 参考实现 findCurrentBaseIndex 在无领地时返回 0。败方撤退到
        # 对方有兵力的格子后仍可能有存兵，按索引 0 计算这部分耗损。
        # 导出中心仍为 None，表示该玩家已经没有领地。
        rate_center_a = 0 if center_after_combat_a is None else center_after_combat_a
        rate_center_b = 0 if center_after_combat_b is None else center_after_combat_b
        logistics_by_cell_a = [
            int(
                round(
                    post_combat_a[i]
                    * _calculate_dynamic6_rate(i, rate_center_a, cols, logistics_constant)
                )
            )
            for i in range(total)
        ]
        logistics_by_cell_b = [
            int(
                round(
                    post_combat_b[i]
                    * _calculate_dynamic6_rate(i, rate_center_b, cols, logistics_constant)
                )
            )
            for i in range(total)
        ]
    else:
        logistics_by_cell_a = [0] * total
        logistics_by_cell_b = [0] * total

    soldier_policy_a_new = [
        post_combat_a[i] - logistics_by_cell_a[i] for i in range(total)
    ]
    soldier_policy_b_new = [
        post_combat_b[i] - logistics_by_cell_b[i] for i in range(total)
    ]
    logistics_a = sum(logistics_by_cell_a)
    logistics_b = sum(logistics_by_cell_b)

    for i in range(total):
        if owners_new[i] == 1:
            soldier_policy_a_new[i] = soldier_policy_a_new[i] + reinforcement_a[i]
        if owners_new[i] == 2:
            soldier_policy_b_new[i] = soldier_policy_b_new[i] + reinforcement_b[i]

    soldiers_new = [
        max(soldier_policy_a_new[i], soldier_policy_b_new[i], 0)
        for i in range(total)
    ]

    board = Board(
        rows=rows,
        cols=cols,
        owners=tuple(int(owner) for owner in owners_new),
        soldiers=tuple(int(soldier) for soldier in soldiers_new),
    )
    resolution_details = {
        "segments": {
            "player1": [dict(segment) for segment in segments_a],
            "player2": [dict(segment) for segment in segments_b],
        },
        "normalizedWeights": {
            "player1": [float(value) for value in normalized_weights_a],
            "player2": [float(value) for value in normalized_weights_b],
        },
        "movements": {
            "player1": [dict(movement) for movement in movements_a],
            "player2": [dict(movement) for movement in movements_b],
        },
        "preCombatPolicies": {
            "player1": [int(value) for value in pre_combat_policy_a],
            "player2": [int(value) for value in pre_combat_policy_b],
        },
        "solverStatus": {
            "player1": solver_status_a,
            "player2": solver_status_b,
        },
        "roundingDelta": {
            "player1": [dict(record) for record in rounding_delta_a],
            "player2": [dict(record) for record in rounding_delta_b],
        },
        "warLocation": [int(value) for value in war_location],
        "warLost": {
            "player1": [int(value) for value in war_lost_a],
            "player2": [int(value) for value in war_lost_b],
        },
        "postCombatBoard": {
            "rows": rows,
            "cols": cols,
            "owners": [int(value) for value in owners_new],
            "soldiers": [int(value) for value in post_combat_soldiers],
        },
        "logisticsCenters": {
            "player1": {
                "preMarch": center_before_march_a,
                "postCombat": center_after_combat_a,
            },
            "player2": {
                "preMarch": center_before_march_b,
                "postCombat": center_after_combat_b,
            },
        },
        "logisticsByCell": {
            "player1": [int(value) for value in logistics_by_cell_a],
            "player2": [int(value) for value in logistics_by_cell_b],
        },
        "logistics": {
            "player1": int(logistics_a),
            "player2": int(logistics_b),
        },
        "soldierPolicies": {
            "player1": [int(value) for value in post_combat_a],
            "player2": [int(value) for value in post_combat_b],
        },
        "board": {
            "rows": rows,
            "cols": cols,
            "owners": [int(value) for value in owners_new],
            "soldiers": [int(value) for value in soldiers_new],
        },
    }
    if selections_a is not None or selections_b is not None:
        resolution_details["selections"] = {
            "player1": [int(value) for value in (selections_a or [])],
            "player2": [int(value) for value in (selections_b or [])],
        }
    return TurnResolution(
        board=board,
        pre_combat_policy_p1=tuple(int(value) for value in pre_combat_policy_a),
        pre_combat_policy_p2=tuple(int(value) for value in pre_combat_policy_b),
        movements_p1=tuple(movements_a),
        movements_p2=tuple(movements_b),
        soldier_policy_p1=tuple(int(value) for value in post_combat_a),
        soldier_policy_p2=tuple(int(value) for value in post_combat_b),
        war_location=tuple(int(value) for value in war_location),
        war_lost_p1=tuple(int(value) for value in war_lost_a),
        war_lost_p2=tuple(int(value) for value in war_lost_b),
        logistics_p1=int(logistics_a),
        logistics_p2=int(logistics_b),
        resolution_details=resolution_details,
    )
