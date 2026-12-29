import random

from app.game import engine


def settle(owners, moves, cols=3, seed=8):
    armies = ([0] * len(owners), [0] * len(owners))
    losses = ([0] * len(moves), [0] * len(moves))
    engine._settle_retreats(owners, armies, losses, moves, cols, random.Random(seed))
    return armies, losses


def test_preferred_neutral_then_owned_then_neutral():
    move = [(4, 1, 8, 0)]
    assert settle([0, 1, 0, 0, 2, 0, 0, 0, 0], move)[0][0][3] == 8
    assert settle([0, 1, 0, 2, 2, 0, 0, 0, 0], move)[0][0][1] == 8
    assert settle([0, 2, 0, 2, 2, 0, 0, 2, 0], move)[0][0][5] == 8


def test_contested_neutral_stays_empty_and_friendly_groups_merge():
    moves = [(3, 2, 7, 0), (5, 1, 9, 1), (1, 1, 3, 2)]
    owners = [2, 2, 1, 1, 0, 2, 1, 0, 2]
    (a, b), losses = settle(owners, moves)
    assert a[2] == 12 and b[0] == 7 and a[4] == b[4] == 0
    assert not any(losses[0] + losses[1])
    assert settle(owners, moves[::-1]) == ((a, b), losses)


def test_no_wrap_diagonal_or_distant_fallback():
    (a, b), losses = settle([2, 1, 1, 2, 2, 1, 2, 0, 0], [(3, 1, 8, 0)])
    assert not any(a + b)
    assert losses == ([8], [0])


def test_conflict_with_no_alternative_costs_both_sides():
    (a, b), losses = settle([1, 0, 2, 1, 0, 2], [(0, 2, 5, 0), (2, 1, 4, 1)])
    assert not any(a + b)
    assert losses == ([0, 4], [5, 0])


def test_seeded_tie():
    args = ([2, 1, 2, 2, 2, 2, 2, 1, 2], [(4, 1, 4, 0)])
    results = [settle(*args, seed=i)[0][0].index(4) for i in range(20)]
    assert set(results) == {1, 7}
    assert results == [settle(*args, seed=i)[0][0].index(4) for i in range(20)]


def test_v3_encirclement_is_war_loss_and_v2_is_reproducible():
    board = engine.Board(2, 3, (2, 1, 2, 0, 2, 0), (5, 30, 100, 0, 10, 0))
    def resolve(version):
        return engine.resolve_turn(
            board, [1], [0, 1, 4], seed=0, base_a_index=1, base_b_index=2,
            reinforcement_a=[10]*6, reinforcement_b=[10]*6, engine_version=version,
            rules={"selectionMode": "discrete", "selectionLimit": None,
                   "weightMode": None, "logisticsMode": "dynamic6"},
        )
    previous = resolve(2)
    current = resolve(3)
    assert previous.soldier_policy_p1[0] > 0
    assert sum(current.soldier_policy_p1) == 0
    assert sum(current.war_lost_p1) == 30
    assert current.logistics_p1 == 0
