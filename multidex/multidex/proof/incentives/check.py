"""Finite two-player comparison for proposed ranked play, in thousandths of ICPUSD."""
import argparse
import itertools
import json
from pathlib import Path

# Both buyers value one scarce lot at 101, offered at 100. A prior optional
# maker fill adds 200 weighted volume. It has no price risk in this toy game.
PRICE = 100_000
VALUE = 101_000
QUALIFY_COST = PRICE * 5 // 10_000
ACTIONS = (0, 1)  # skip or pay to qualify for L1
PROFILES = tuple(itertools.product(ACTIONS, repeat=2))


def payoff(policy, actions, cost):
    totals = [0, 0]
    for first in (0, 1):  # equiprobable server arrival order within one due cohort
        winner = first
        if policy == "tier_first" and actions[0] != actions[1]:
            winner = actions.index(1)
        rate = 9 if actions[winner] and policy != "uniform" else 10
        totals[winner] += VALUE - PRICE - PRICE * rate // 10_000
    return tuple(total // 2 - cost * action for total, action in zip(totals, actions))


def equilibria(matrix):
    stable = []
    for actions, rewards in matrix.items():
        for i in ACTIONS:
            deviation = list(actions)
            deviation[i] = 1 - deviation[i]
            if matrix[tuple(deviation)][i] > rewards[i]:
                break
        else:
            stable.append(actions)
    return stable


def market(policy, cost):
    return {pair: payoff(policy, pair, cost) for pair in PROFILES}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def analyze():
    # Order is (skip,skip), (skip,qualify), (qualify,skip), (qualify,qualify).
    expected = {
        "tier_first": [(450, 450), (0, 860), (860, 0), (405, 405)],
        "fee_only": [(450, 450), (450, 405), (405, 450), (405, 405)],
        "uniform": [(450, 450), (450, 400), (400, 450), (400, 400)],
    }
    outcomes = {}
    for policy, table in expected.items():
        matrix = market(policy, QUALIFY_COST)
        require(list(matrix.values()) == table, f"Unexpected payoff table for {policy}")
        eq = equilibria(matrix)
        require(eq == ([(1, 1)] if policy == "tier_first" else [(0, 0)]), policy)
        outcomes[policy] = {"payoffs": list(matrix.values()), "pure_equilibria": eq}

    # Check every unilateral response at costs on both sides of each threshold.
    for cost in range(501):
        for policy in expected:
            matrix = market(policy, cost)
            for player, rival in PROFILES:
                choices = [(me, rival) if player == 0 else (rival, me) for me in ACTIONS]
                gain = matrix[choices[1]][player] - matrix[choices[0]][player]
                threshold = {"tier_first": (460, 455)[rival], "fee_only": 5, "uniform": 0}
                require(gain == threshold[policy] - cost, (policy, cost, player, rival))

    # Profit versus the probability of finishing first against a fixed leader.
    leader = 10
    alternatives = {"steady": (8, 8), "risky": (12, -2)}
    contest = {k: {"total_profit_two_equiprobable_outcomes": sum(v),
                   "outright_wins": sum(p > leader for p in v)}
               for k, v in alternatives.items()}
    require(contest["steady"]["total_profit_two_equiprobable_outcomes"] == 16 and
            contest["risky"]["total_profit_two_equiprobable_outcomes"] == 10 and
            contest["steady"]["outright_wins"] == 0 and contest["risky"]["outright_wins"] == 1,
            "The prize example must distinguish expected profit from chance of winning")

    # Reference mark-to-hold after the worked buy and a withdrawal of all SOL.
    # The wallet now contains cash only. The signed benchmark still moves.
    scores = [149_900 - (250_000 - mark) for mark in (100_000, 110_000)]
    require(scores == [-100, 9900], "Signed benchmark changed")
    return {"scope": "A finite illustrative game, no empirical player model",
            "price_milli": PRICE, "private_value_milli": VALUE, "cost_milli": QUALIFY_COST,
            "profiles": PROFILES, "policies": outcomes, "cost_grid_milli": [0, 500, 1],
            "outright_win_example_whole": contest, "reference_after_SOL_exit_milli": scores}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    folder = parser.parse_args().out
    folder.mkdir(parents=True, exist_ok=False)
    (folder / "summary.json").write_text(json.dumps(analyze(), indent=2) + "\n")
    print("Verified three payoff tables, best responses at 501 costs, prize and withdrawal examples")
