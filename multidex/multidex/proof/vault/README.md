# LP redemption and immediate liquidity

Run from the app root with Python 3.11+ and Z3 4.15.4 on PATH. The output directory must be new.

```sh
python3 proof/vault/check.py target/vault
z3 target/vault/two_exit_bound.smt2
```

[Vault.smt2](Vault.smt2) models the arithmetic of [§7.3](../../../MULTIDEX.md#73-value-minting-and-withdrawal-arithmetic). Its reference is [VaultLock.mo](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/VaultLock.mo#L102-L213), [VaultMath.redeemLeg](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/VaultMath.mo#L79-L88) and their [call order](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L21635-L21732). The model uses standalone Z3 queries because these obligations concern arithmetic at a snapshot and the algebra connecting two snapshots. They do not require a transition system or an installed canister.

[check.py](check.py) writes each complete SMT-LIB query, the solver's reply and a combined `summary.json`. The eight proofs ask for counterexamples and require `unsat`. The six concrete witnesses and four deliberate faults require `sat`. The runner rejects unexpected answers, solver errors, `unknown` and timeouts. A satisfiable witness shows the formulas admit that case. Application reachability needs separate evidence.

## What the proof assumes

The quantities are unbounded mathematical integers in atomic units. Let S be supply, K the aggregate lock, b the caller's balance, ℓ their individual lock, U = S − K and u = b − ℓ. Assume 0 ≤ ℓ ≤ b ≤ S, 0 ≤ K < S, u ≤ U, positive marked holdings H, NAV N and requested burn x, and an arbitrary nonnegative quantity q of one held token. In particular, the consistency of individual and aggregate locks is an input. A zero-value basket, failed valuation, unavailable reserves or an invalid request can still prevent settlement.

## What Z3 checks

| Obligation | Consequence |
| --- | --- |
| Quote and guard | The integer quote min(u, floor(uHS / (NU))) accepts exactly the same positive burns as x ≤ u and xNU ≤ uHS. |
| Token solvency | The payout p = floor(qxN × 9960 / (SH × 10000)) satisfies 0 ≤ p ≤ q and pU × 10000 ≤ qu × 9960, separately for every token. |
| Lock consumption | After burning x, the requested lock lies between ℓ and b − x. Let d be the decrease in unlocked shares, including the burn. Then dSH ≥ xNU. At exact equality xNU = uHS the caller has zero unlocked shares left. |
| Integer maximum | If x passes but x + 1 fails, (u − d)SH < NU. At the old rate the remaining unlocked shares cannot fund one LP atom. |
| Other holders | (q − p)U ≥ q(U − d). If aggregate unlocked supply falls by exactly d and remains positive, each unchanged unlocked LP retains at least its prior share of the token. |
| Two exits | Assume the other-holder inequality above, 0 ≤ d ≤ u, d < U and unchanged inventory except the first payout. If the next payout p₂ satisfies p₂(U − d) ≤ (q − p)(u − d), then (p + p₂)U ≤ qu. Even the relaxed second bound, which ignores the fee, protects the original gross entitlement. |
| Lock index | Writing the requested lock in raw units and reading it back immediately at the same scale in [1, 10²⁴] gives at least the requested lock, at most one atom extra and never more than the remaining balance. |
| Repayment | With post-repayment H and N, cash repayment 0 < R < H < N and pre-clamp consistency KN ≤ S(N − H + R), the scale formula has a positive numerator and strictly larger denominator. Its floored result is nonnegative and strictly smaller than the old positive scale. |

The two-exit result assumes the aggregate and caller both lose d unlocked shares. It does not derive this identity for a rounded multi-owner index. The index check covers one owner's write and read only. The repayment check covers the interior scale update only. Lock-map consistency, loss attribution, changes in scale between exits, renormalization, intervening deposits, loan mutations, mark quality, actor ordering and equivalence to executable code remain separate obligations.

## Examples and deliberate faults

The witnesses exercise an exact cap, a rounded cap, the first refused amount, two payouts, an index write adding one atom and a partial repayment. With S = N = 1,000, H = 300, K = ℓ = 0 and b = 19, the integer maximum is 5. The debit is ceil(5 × 1,000 / 300) = 17, leaving **two** unlocked atoms. Only a fresh valuation and cap check can decide a later request.

The controls remove the liquidity test, round a token payout up, round a lock down and omit the extra lock entirely. In the last control the caller has 100 of 1,000 unlocked shares and the pool holds 80,000 token atoms. A burn of 40 pays 3,984 and should debit 50 unlocked shares. Debiting only 40 permits a second payout of 4,700 under the relaxed pro rata test. The total of 8,684 exceeds the original entitlement of 8,000.
