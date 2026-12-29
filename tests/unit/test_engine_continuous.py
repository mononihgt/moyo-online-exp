import pytest

from app.game import engine
from app.game.engine import (
    Board,
    initial_board,
    resolve_forced_turn,
    resolve_turn,
    validate_segments,
)


def _continuous_rules(weight_mode="player", selection_limit=3, logistics_mode="off"):
    return {
        "selectionMode": "continuous",
        "selectionLimit": selection_limit,
        "weightMode": weight_mode,
        "logisticsMode": logistics_mode,
    }


def _discrete_rules(selection_limit=None, logistics_mode="off"):
    return {
        "selectionMode": "discrete",
        "selectionLimit": selection_limit,
        "weightMode": None,
        "logisticsMode": logistics_mode,
    }


def _single_owner_board(rows, cols, soldiers_by_cell):
    total = rows * cols
    owners = [0] * total
    soldiers = [0] * total
    for index, amount in soldiers_by_cell.items():
        owners[index] = 1
        soldiers[index] = amount
    return Board(rows=rows, cols=cols, owners=tuple(owners), soldiers=tuple(soldiers))


def _single_owner_turn(board, segments_a, rules, **kwargs):
    total = board.rows * board.cols
    segments_b = [{"start": total - 1, "end": total - 1, "weight": 1}]
    params = {
        "seed": 1,
        "base_a_index": 0,
        "base_b_index": total - 1,
        "reinforcement_a": [0] * total,
        "reinforcement_b": [0] * total,
        "rules": rules,
        "segments_a": segments_a,
        "segments_b": segments_b,
    }
    params.update(kwargs)
    return resolve_turn(board, None, None, **params)


def test_validate_segments_expands_crossing_segments_and_deduplicates():
    rules = _continuous_rules()
    segments = [
        {"start": 22, "end": 26, "weight": 70},
        {"start": 10, "end": 38, "weight": 30},
    ]
    cells = validate_segments(segments, 7, 7, rules)
    assert cells == [10, 17, 22, 23, 24, 25, 26, 31, 38]
    assert len(cells) == 9


def test_validate_segments_accepts_reversed_endpoints_and_same_cell():
    rules = _continuous_rules()
    forward = validate_segments(
        [{"start": 10, "end": 38, "weight": 1}], 7, 7, rules
    )
    reverse = validate_segments(
        [{"start": 38, "end": 10, "weight": 1}], 7, 7, rules
    )
    assert forward == reverse == [10, 17, 24, 31, 38]
    assert validate_segments([{"start": 24, "end": 24, "weight": 1}], 7, 7, rules) == [24]
    equal_rules = _continuous_rules(weight_mode="equal")
    assert validate_segments([{"start": 24, "end": 24}], 7, 7, equal_rules) == [24]


def test_validate_segments_allows_duplicates_and_limits_segment_count():
    rules = _continuous_rules(selection_limit=2)
    segments = [
        {"start": 22, "end": 26, "weight": 1},
        {"start": 22, "end": 26, "weight": 1},
    ]
    assert validate_segments(segments, 7, 7, rules) == [22, 23, 24, 25, 26]
    unlimited = _continuous_rules(selection_limit=None)
    assert validate_segments(segments * 2, 7, 7, unlimited) == [22, 23, 24, 25, 26]
    limited = _continuous_rules(selection_limit=1)
    with pytest.raises(ValueError, match="最多选择 1 条"):
        validate_segments(segments, 7, 7, limited)


@pytest.mark.parametrize(
    "segment,rows,cols",
    [
        ({"start": 6, "end": 7, "weight": 1}, 7, 7),
        ({"start": 3, "end": 4, "weight": 1}, 3, 4),
        ({"start": 0, "end": 4, "weight": 1}, 3, 3),
        ({"start": 0, "end": 8, "weight": 1}, 3, 3),
    ],
)
def test_validate_segments_rejects_diagonal_and_cross_row_segments(segment, rows, cols):
    with pytest.raises(ValueError):
        validate_segments([segment], rows, cols, _continuous_rules())


@pytest.mark.parametrize(
    "segments",
    [
        None,
        "segments",
        [],
        [1],
        [{"start": 0, "end": 1}],
        [{"start": 0, "end": 1, "weight": 1, "extra": 2}],
        [{"start": -1, "end": 0, "weight": 1}],
        [{"start": 0, "end": 9, "weight": 1}],
        [{"start": True, "end": 1, "weight": 1}],
        [{"start": 0, "end": 1, "weight": -1}],
        [{"start": 0, "end": 1, "weight": 1.5}],
        [{"start": 0, "end": 1, "weight": True}],
        [{"start": 0, "end": 1, "weight": 0}],
        [{"start": 0, "end": 1, "weight": 2 ** 53}],
    ],
)
def test_validate_segments_rejects_invalid_player_segments(segments):
    with pytest.raises(ValueError):
        validate_segments(segments, 3, 3, _continuous_rules())


def test_validate_segments_accepts_max_safe_integer_weight():
    rules = _continuous_rules(selection_limit=None)
    assert validate_segments(
        [{"start": 0, "end": 0, "weight": 2 ** 53 - 1}], 3, 3, rules
    ) == [0]


def test_validate_segments_equal_weight_mode_rejects_weight_field():
    rules = _continuous_rules(weight_mode="equal")
    with pytest.raises(ValueError, match="不能携带 weight"):
        validate_segments([{"start": 0, "end": 1, "weight": 1}], 3, 3, rules)
    with pytest.raises(ValueError):
        validate_segments([{"start": 0, "end": 1, "weight": 0}], 3, 3, rules)


def test_validate_segments_validates_rules():
    segment = [{"start": 0, "end": 0, "weight": 1}]
    with pytest.raises(ValueError):
        validate_segments(segment, 3, 3, None)
    with pytest.raises(ValueError):
        validate_segments(segment, 3, 3, _discrete_rules())
    for invalid in (
        {**_continuous_rules(), "selectionLimit": 0},
        {**_continuous_rules(), "selectionLimit": True},
        {**_continuous_rules(), "selectionLimit": 1.5},
        {**_continuous_rules(), "weightMode": None},
        {**_continuous_rules(), "selectionMode": "other"},
        {**_continuous_rules(), "logisticsMode": "other"},
        {"selectionMode": "continuous", "selectionLimit": 3, "logisticsMode": "off"},
    ):
        with pytest.raises(ValueError):
            validate_segments(segment, 3, 3, invalid)
    with pytest.raises(ValueError):
        validate_segments(
            segment,
            3,
            3,
            {
                "selectionMode": "discrete",
                "selectionLimit": None,
                "weightMode": "player",
                "logisticsMode": "off",
            },
        )


def test_continuous_preserves_edge_order_shared_directions_and_nearest_rule():
    rules = _continuous_rules()
    segments = [
        {"start": 22, "end": 26, "weight": 1},
        {"start": 10, "end": 38, "weight": 1},
    ]
    parsed = engine._parse_segments(segments, 7, 7, rules)
    owners = [0] * 49
    owners[0] = 1
    owners[24] = 1
    index_list, direction_list, toward_list, defend_line_belong = (
        engine._generate_continuous_edges(parsed, owners, 7, 1)
    )
    assert index_list == [0, 0, 24]
    assert direction_list == [engine.RIGHT, engine.DOWN, engine.STILL]
    assert toward_list == [1, 7, 24]
    assert defend_line_belong == [[0, 1, 2], [0, 1, 2]]


def test_continuous_rectangular_board_equal_weights_single_cell_segments():
    rows, cols = 3, 5
    total = rows * cols
    owners = [0] * total
    owners[0] = 1
    owners[14] = 2
    soldiers = [0] * total
    soldiers[0] = 10
    soldiers[14] = 10
    board = Board(rows=rows, cols=cols, owners=tuple(owners), soldiers=tuple(soldiers))
    rules = _continuous_rules(weight_mode="equal", selection_limit=3)
    result = resolve_turn(
        board,
        None,
        None,
        seed=5,
        base_a_index=0,
        base_b_index=14,
        reinforcement_a=[0] * total,
        reinforcement_b=[0] * total,
        rules=rules,
        segments_a=[{"start": 1, "end": 1}],
        segments_b=[{"start": 13, "end": 13}],
    )
    assert result.board.rows == 3
    assert result.board.cols == 5
    assert result.movements_p1 == ({"from": 0, "to": 1, "soldiers": 10},)
    assert result.movements_p2 == ({"from": 14, "to": 13, "soldiers": 10},)
    assert result.pre_combat_policy_p1[1] == 10
    assert result.pre_combat_policy_p2[13] == 10
    assert result.board.owners[0] == 1
    assert result.board.owners[1] == 1
    assert result.board.owners[13] == 2
    assert result.board.owners[14] == 2
    assert result.board.soldiers[1] == 10
    assert result.board.soldiers[13] == 10
    details = result.resolution_details
    assert details["normalizedWeights"]["player1"] == [1.0]
    assert details["normalizedWeights"]["player2"] == [1.0]
    assert details["segments"]["player1"] == [{"start": 1, "end": 1}]
    assert details["logisticsCenters"] == {
        "player1": {"preMarch": 0, "postCombat": 0},
        "player2": {"preMarch": 14, "postCombat": 13},
    }


def test_continuous_duplicate_segments_share_one_edge_and_weight_constraint():
    board = _single_owner_board(3, 3, {0: 10})
    rules = _continuous_rules(selection_limit=3)
    segments = [
        {"start": 2, "end": 2, "weight": 1},
        {"start": 2, "end": 2, "weight": 1},
    ]
    result = _single_owner_turn(board, segments, rules)
    assert result.movements_p1 == ({"from": 0, "to": 1, "soldiers": 10},)
    assert result.pre_combat_policy_p1[1] == 10
    details = result.resolution_details
    assert details["segments"]["player1"] == segments
    assert details["normalizedWeights"]["player1"] == pytest.approx([0.5, 0.5])
    assert details["solverStatus"]["player1"] == {"status": "optimal", "code": 0}
    assert details["solverStatus"]["player2"] == {"status": "skipped", "code": None}
    assert details["logisticsCenters"]["player2"] == {
        "preMarch": None,
        "postCombat": None,
    }


def test_continuous_weights_force_flow_and_python_round_half_to_even():
    board = _single_owner_board(3, 3, {0: 10})
    rules = _continuous_rules(selection_limit=3)
    segments = [
        {"start": 3, "end": 3, "weight": 80},
        {"start": 0, "end": 0, "weight": 20},
    ]
    result = _single_owner_turn(board, segments, rules)
    # 7.5 与 2.5 按 Python 偶数舍入分别为 8 与 2。
    assert result.movements_p1 == (
        {"from": 0, "to": 0, "soldiers": 2},
        {"from": 0, "to": 3, "soldiers": 8},
    )
    details = result.resolution_details
    assert details["segments"]["player1"] == segments
    assert details["normalizedWeights"]["player1"] == pytest.approx([0.8, 0.2])
    assert details["roundingDelta"]["player1"] == []
    assert result.board.owners[0] == 1
    assert result.board.owners[3] == 1
    assert result.board.soldiers[0] == 2
    assert result.board.soldiers[3] == 8


def test_continuous_zero_weight_segment_still_has_lower_bound_one():
    board = _single_owner_board(3, 3, {0: 100})
    rules = _continuous_rules(selection_limit=3)
    segments = [
        {"start": 3, "end": 3, "weight": 0},
        {"start": 0, "end": 0, "weight": 100},
    ]
    result = _single_owner_turn(board, segments, rules)
    assert result.movements_p1 == (
        {"from": 0, "to": 0, "soldiers": 99},
        {"from": 0, "to": 3, "soldiers": 1},
    )
    details = result.resolution_details
    assert details["normalizedWeights"]["player1"] == pytest.approx([0.0, 1.0])
    assert details["solverStatus"]["player1"] == {"status": "optimal", "code": 0}


def test_continuous_infeasible_solver_falls_back_and_records_rounding_delta():
    board = _single_owner_board(3, 3, {0: 5, 1: 0})
    rules = _continuous_rules(selection_limit=3)
    segments = [
        {"start": 2, "end": 2, "weight": 1},
        {"start": 3, "end": 3, "weight": 1},
    ]
    result = _single_owner_turn(board, segments, rules)
    details = result.resolution_details
    assert details["solverStatus"]["player1"] == {"status": "fallback", "code": 2}
    assert details["solverStatus"]["player2"] == {"status": "skipped", "code": None}
    # 来源 0 的 5 人分两路，按 fallback 各取 round(2.5)=2，合计 4，差额 1。
    assert result.movements_p1 == (
        {"from": 0, "to": 1, "soldiers": 2},
        {"from": 0, "to": 3, "soldiers": 2},
    )
    assert details["roundingDelta"]["player1"] == [{"source": 0, "delta": 1}]


def test_continuous_resolve_accepts_matching_cells_and_rejects_mismatch():
    board = _single_owner_board(3, 3, {0: 10})
    rules = _continuous_rules()
    segments_a = [{"start": 1, "end": 1, "weight": 1}]
    total = 9
    result = resolve_turn(
        board,
        validate_segments(segments_a, 3, 3, rules),
        None,
        seed=1,
        base_a_index=0,
        base_b_index=8,
        reinforcement_a=[0] * total,
        reinforcement_b=[0] * total,
        rules=rules,
        segments_a=segments_a,
        segments_b=[{"start": 8, "end": 8, "weight": 1}],
    )
    assert result.movements_p1 == ({"from": 0, "to": 1, "soldiers": 10},)
    with pytest.raises(ValueError, match="不一致"):
        resolve_turn(
            board,
            [0],
            None,
            seed=1,
            base_a_index=0,
            base_b_index=8,
            reinforcement_a=[0] * total,
            reinforcement_b=[0] * total,
            rules=rules,
            segments_a=segments_a,
            segments_b=[{"start": 8, "end": 8, "weight": 1}],
        )


def test_resolve_turn_rejects_mixed_selection_modes_and_limit_conflicts():
    board = _single_owner_board(3, 3, {0: 10})
    total = 9
    shared = {
        "seed": 1,
        "base_a_index": 0,
        "base_b_index": 8,
        "reinforcement_a": [0] * total,
        "reinforcement_b": [0] * total,
    }
    with pytest.raises(ValueError):
        resolve_turn(
            board,
            None,
            None,
            rules=_continuous_rules(),
            segments_a=None,
            segments_b=[{"start": 8, "end": 8, "weight": 1}],
            **shared,
        )
    with pytest.raises(ValueError):
        resolve_turn(
            board,
            [0],
            [8],
            rules=_discrete_rules(),
            segments_a=[],
            segments_b=[],
            **shared,
        )
    segments = [{"start": 1, "end": 1, "weight": 1}]
    result = resolve_turn(
        board,
        None,
        None,
        rules=_continuous_rules(selection_limit=3),
        max_selection_cells=3,
        segments_a=segments,
        segments_b=[{"start": 8, "end": 8, "weight": 1}],
        **shared,
    )
    assert result.movements_p1 == ({"from": 0, "to": 1, "soldiers": 10},)
    with pytest.raises(ValueError, match="不一致"):
        resolve_turn(
            board,
            None,
            None,
            rules=_continuous_rules(selection_limit=3),
            max_selection_cells=2,
            segments_a=segments,
            segments_b=[{"start": 8, "end": 8, "weight": 1}],
            **shared,
        )


def test_continuous_without_territory_skips_solver():
    board = Board(rows=3, cols=3, owners=(0,) * 9, soldiers=(0,) * 9)
    total = 9
    result = resolve_turn(
        board,
        None,
        None,
        seed=3,
        base_a_index=0,
        base_b_index=8,
        reinforcement_a=[0] * total,
        reinforcement_b=[0] * total,
        rules=_continuous_rules(),
        segments_a=[{"start": 1, "end": 1, "weight": 1}],
        segments_b=[{"start": 7, "end": 7, "weight": 1}],
    )
    details = result.resolution_details
    assert details["solverStatus"] == {
        "player1": {"status": "skipped", "code": None},
        "player2": {"status": "skipped", "code": None},
    }
    assert result.movements_p1 == ()
    assert result.movements_p2 == ()
    assert details["logisticsCenters"] == {
        "player1": {"preMarch": None, "postCombat": None},
        "player2": {"preMarch": None, "postCombat": None},
    }


def test_continuous_details_preserve_input_direction():
    board = _single_owner_board(3, 3, {0: 10})
    rules = _continuous_rules()
    segments = [{"start": 2, "end": 0, "weight": 1}]
    result = _single_owner_turn(board, segments, rules)
    assert validate_segments(segments, 3, 3, rules) == [0, 1, 2]
    assert result.resolution_details["segments"]["player1"] == segments
    assert result.movements_p1 == ({"from": 0, "to": 0, "soldiers": 10},)


def test_legacy_discrete_off_matches_explicit_discrete_rules():
    board = initial_board(3, 3, 0, 8, 10, 10)
    kwargs = {
        "seed": 7,
        "base_a_index": 0,
        "base_b_index": 8,
        "reinforcement_a": [0] * 9,
        "reinforcement_b": [0] * 9,
    }
    legacy = resolve_turn(board, [4], [8], **kwargs)
    explicit = resolve_turn(board, [4], [8], rules=_discrete_rules(), **kwargs)
    assert legacy == explicit
    assert explicit.resolution_details["segments"] == {"player1": [], "player2": []}
    assert explicit.resolution_details["normalizedWeights"] == {
        "player1": [],
        "player2": [],
    }
    assert explicit.resolution_details["solverStatus"] == {
        "player1": None,
        "player2": None,
    }


def test_march_uses_logistics_constant_even_with_deduction_off():
    board = _single_owner_board(3, 3, {5: 10, 7: 10, 8: 10})
    segments = [{"start": 5, "end": 5, "weight": 1}]
    default = _single_owner_turn(board, segments, _continuous_rules())
    flat = _single_owner_turn(board, segments, {**_continuous_rules(), "logisticsConstant": 2})
    assert {"from": 7, "to": 8, "soldiers": 9} in default.movements_p1
    assert {"from": 7, "to": 8, "soldiers": 1} in flat.movements_p1
    assert default.logistics_p1 == flat.logistics_p1 == 0


def test_discrete_dynamic6_applies_per_cell_deduction():
    board = Board(
        rows=3,
        cols=3,
        owners=(1, 1, 1, 0, 0, 0, 0, 0, 0),
        soldiers=(18, 0, 0, 0, 0, 0, 0, 0, 0),
    )
    kwargs = {
        "seed": 11,
        "base_a_index": 0,
        "base_b_index": 8,
        "reinforcement_a": [0] * 9,
        "reinforcement_b": [0] * 9,
    }
    off = resolve_turn(board, [2], [8], rules=_discrete_rules(), **kwargs)
    on = resolve_turn(
        board,
        [2],
        [8],
        rules=_discrete_rules(logistics_mode="dynamic6"),
        **kwargs,
    )
    assert off.movements_p1 == on.movements_p1 == ({"from": 0, "to": 1, "soldiers": 18},)
    assert off.soldier_policy_p1 == on.soldier_policy_p1
    assert off.logistics_p1 == 0
    assert off.board.soldiers[1] == 18
    # 战后中心为格 1，18 人在距离 0 处按 1/6 扣除 3 人。
    assert on.logistics_p1 == 3
    assert on.resolution_details["logisticsCenters"]["player1"]["postCombat"] == 1
    assert on.resolution_details["logisticsByCell"]["player1"][1] == 3
    assert on.board.soldiers[1] == 15
    custom = resolve_turn(
        board, [2], [8],
        rules={**_discrete_rules(logistics_mode="dynamic6"), "logisticsConstant": 9},
        **kwargs,
    )
    assert custom.logistics_p1 == 2
    assert custom.board.soldiers[1] == 16


def test_forced_dynamic6_matches_documented_example():
    total = 49
    owners = tuple(1 if index < 7 else 0 for index in range(total))
    soldiers = [0] * total
    soldiers[0] = 18
    board = Board(rows=7, cols=7, owners=owners, soldiers=tuple(soldiers))
    kwargs = {
        "seed": 2,
        "base_a_index": 0,
        "base_b_index": 48,
        "reinforcement_a": [10] * total,
        "reinforcement_b": [0] * total,
    }
    result = resolve_forced_turn(
        board,
        rules=_discrete_rules(logistics_mode="dynamic6"),
        **kwargs,
    )
    details = result.resolution_details
    assert result.logistics_p1 == 6
    assert result.board.soldiers[0] == 22
    custom = resolve_forced_turn(
        board,
        rules={**_discrete_rules(logistics_mode="dynamic6"), "logisticsConstant": 9},
        **kwargs,
    )
    assert custom.logistics_p1 == 3
    assert custom.board.soldiers[0] == 25
    assert details["postCombatBoard"]["soldiers"][0] == 18
    assert details["logisticsByCell"]["player1"][0] == 6
    assert details["logisticsCenters"] == {
        "player1": {"preMarch": 3, "postCombat": 3},
        "player2": {"preMarch": None, "postCombat": None},
    }
    assert details["soldierPolicies"]["player1"][0] == 18
    assert details["board"]["soldiers"][0] == 22
    assert "selections" not in details
    assert details["segments"] == {"player1": [], "player2": []}
    assert details["solverStatus"] == {"player1": None, "player2": None}

    off = resolve_forced_turn(board, rules=_discrete_rules(), **kwargs)
    assert off.logistics_p1 == 0
    assert off.board.soldiers[0] == 28


def test_forced_dynamic6_uses_python_even_rounding():
    total = 49
    board = Board(
        rows=7,
        cols=7,
        owners=tuple(1 for _ in range(total)),
        soldiers=(5,) + tuple(0 for _ in range(total - 1)),
    )
    result = resolve_forced_turn(
        board,
        seed=4,
        base_a_index=0,
        base_b_index=48,
        reinforcement_a=[0] * total,
        reinforcement_b=[0] * total,
        rules=_discrete_rules(logistics_mode="dynamic6"),
    )
    # 战后中心为 24，格 0 距离 6，比例 1/2；round(5 * 0.5) 取偶数得 2。
    assert result.resolution_details["logisticsCenters"]["player1"]["postCombat"] == 24
    assert result.resolution_details["logisticsByCell"]["player1"][0] == 2
    assert result.logistics_p1 == 2
    assert result.board.soldiers[0] == 3


def test_forced_dynamic6_without_territory_keeps_zero_and_null_centers():
    board = Board(rows=2, cols=3, owners=(0,) * 6, soldiers=(0,) * 6)
    result = resolve_forced_turn(
        board,
        seed=1,
        base_a_index=0,
        base_b_index=5,
        reinforcement_a=[2] * 6,
        reinforcement_b=[3] * 6,
        rules=_discrete_rules(logistics_mode="dynamic6"),
    )
    details = result.resolution_details
    assert result.board == board
    assert result.logistics_p1 == 0
    assert result.logistics_p2 == 0
    assert details["logisticsByCell"]["player1"] == [0] * 6
    assert details["logisticsByCell"]["player2"] == [0] * 6
    assert details["logisticsCenters"] == {
        "player1": {"preMarch": None, "postCombat": None},
        "player2": {"preMarch": None, "postCombat": None},
    }


def test_dynamic6_rate_distance_cap():
    cols = 7
    assert engine._calculate_dynamic6_rate(0, 0, cols) == pytest.approx(1 / 6)
    assert engine._calculate_dynamic6_rate(1, 0, cols) == pytest.approx(1 / 5)
    assert engine._calculate_dynamic6_rate(2, 0, cols) == pytest.approx(1 / 4)
    assert engine._calculate_dynamic6_rate(3, 0, cols) == pytest.approx(1 / 3)
    assert engine._calculate_dynamic6_rate(4, 0, cols) == pytest.approx(1 / 2)
    assert engine._calculate_dynamic6_rate(42, 0, cols) == pytest.approx(1 / 2)
    assert engine._calculate_dynamic6_rate(48, 0, cols) == pytest.approx(1 / 2)
    assert engine._calculate_dynamic6_rate(0, None, cols) == 0.0


def test_center_breaks_ties_with_smallest_index_and_recalculates():
    assert engine._find_current_base_index([1, 1, 1, 1], 2, 1) == 0
    assert engine._find_current_base_index([0, 0, 0, 0], 2, 1) is None
    assert engine._find_current_base_index([1, 0, 0, 1, 0, 0, 1, 0, 0], 3, 1) == 3
    assert engine._find_current_base_index([0, 0, 0, 1, 1, 1, 0, 0, 0], 3, 1) == 4


def test_last_territory_retreat_uses_reference_logistics_origin():
    # functionWarGamePureF.forwardNextStep，Python 与 NumPy 的随机种子均为 0。
    a = [0, 30, 0, 0, 0, 0]
    b = [5, 100, 0, 0, 0, 0]
    result = engine._forward_next_step(
        a, b, [2, 1, 2, 0, 0, 0], 2, 3, [10] * 6, [10] * 6,
        *engine._make_rngs(0), pre_combat_policy_a=a, pre_combat_policy_b=b,
        movements_a=(), movements_b=(), logistics_mode="dynamic6",
    )
    details = result.resolution_details
    assert details["logisticsCenters"]["player1"]["postCombat"] is None
    assert details["soldierPolicies"]["player1"][0] == 16
    assert details["soldierPolicies"]["player2"][0] == 5
    assert details["logisticsByCell"]["player1"][0] == 3
    assert (result.logistics_p1, result.logistics_p2) == (3, 17)
    assert result.board.owners == (2, 2, 2, 0, 0, 0)
    assert result.board.soldiers == (14, 91, 10, 0, 0, 0)
