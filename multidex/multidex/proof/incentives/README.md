# One scarce lot and two strategic decisions

Run the exact payoff comparison with Python 3.11 or newer and a fresh output directory.

~~~sh
python3 proof/incentives/check.py target/incentives
~~~

[The checker](check.py) enumerates four action profiles and both arrival orders, then compares unilateral deviations at every cost from 0 to 0.500 in increments of 0.001 simulated ICPUSD. For each profile 0 means skipping a qualifying trade, and 1 means making it before the level recomputation. Both traders value one 100 lot at 101. Their arrival order is equiprobable. The reference gives higher tiers precedence. Two comparisons remove priority and then remove tier discounts as well.

The checker verifies every payoff at cost 0.05 and the pure Nash equilibria, where neither player gains by switching alone. The extra examples compare expected profit with outright wins, and calculate the reference benchmark after withdrawing the entire SOL position. These are deliberately specified games. They do not measure real player preferences, repeated-game equilibria, identity uniqueness or market liquidity. See the [fairness review](../../../SAFETY_AND_FAIRNESS.md) for the interpretation.
