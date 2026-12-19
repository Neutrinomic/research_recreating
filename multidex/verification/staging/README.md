# Funded staging and the next price round

[Staging.tla](Staging.tla) checks the timing and money rules of [P-03](CONTRACT.md) for a funded fill-or-kill buy. The exchange accepts a private key and locks cash. The first accepted **dispatch strictly after submission** can authorize a match. A release takes the next permanent order ID, including a depth kill. A safety refund or voluntary cancellation takes no order ID. No release leaves a resting order.

## What the model checks

* A dispatch at second 10 applied at 12 cannot release an order parked at 11. Equality, the wrong market, an old epoch and a late diagnostic also fail. A dispatch at 13 works for a primary report or an accepted fallback with an older observation. At execution, 180 seconds of fallback age is valid and one nanosecond more is stale.
* Two customers use the same private key at the same time. In both admission orders, the first gets the only two units, even when the second triggers processing. The second gets a terminal kill. Between turns an eligible queue blocks a competing taker on that market and permits one on another market. Other traffic cannot take promised book or journal capacity.
* All 24 combinations of message order, later dispatch in flight, and the instants immediately before, at and after the three- and fifteen-second cutoffs are checked. Cancellation and release compete for one terminal result. A shorter deadline, pause, disconnect cutoff or epoch reset can force a refund. The clock ranks the tested nanosecond fractions within each second to preserve order and whole-second offsets.
* SDK ICIngress, ICClock and ICRules model ingress, time and atomic commit. A forgotten reply, retry with changed terms, admission refusal, trap and ICInstall KEEP restart exercise recovery. Rechain replays the committed actions after each step. The reserve owner makes no ledger calls.

The fixture uses thousandths of quote. Each buyer starts with 250.000. Buying two at a cap of 101.000 holds 202.202, leaving 47.798 spendable. Two maker fills at 100.000 leave 49.800 free, credit 199.900 to the seller and allocate 0.150 each to the pool and treasury. A short book or an ask above the cap restores all 250.000 without moving stock or fees. The invariant checks the exact balances, queue, IDs, capacity and conservation at every step.

This is a finite design check with one funded book, two buyers, two spare slots and two protected closures. Accepted price data and active dispatches are trusted local inputs from the [price policy](../prices/README.md). Other traffic represents admission checks. The model omits sell-side arithmetic, full order routing, ledger transfers, cross-API key indexes, full capacity, clock progress, alarm delivery and implementation equivalence. An expiry forbids a late execution even if cleanup has yet to run.

## Reproduce offline

Use CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR at `multidex/target/tools/tla2tools.jar` or set `TLC_JAR`. From the workspace root run

```sh
out=$(mktemp -d)
python3 -B verification/staging/check.py "$out/staging" --check --jobs 3
```

[The runner](check.py) invokes `cdk-rsx model check --target ic` and verifies module hashes, an empty safety queue, nonempty witness traces and an invariant violation after at least one step for each intentional fault. The [reviewed summary](summary.json) covers 193 distinct states across 41 schedules, 19 witnesses and 32 detected faults. The temporary directory contains the detailed logs.

## Amounts held through release

Run `python3 -B verification/staging/holds.py` with local Z3 and rustc. [The arithmetic check](holds.py) uses six solver obligations, a reachable example per obligation and a counterexample for each altered rule. It also compiles [the Rust slice harness](slices.rs) against [the exchange helper](../../exchange/src/spot/units.rs) and compares 1,282 cases with independent integer expectations. The cases include prices near fee boundaries and products above the u128 range. The ledger decimal constants come from the five test profiles.

For a buy, let `x` and `y` be the exact numerators of the executed slice and remainder at the price limit. Let `z` be the slice at its actual maker price. For the appropriate token denominator `D`, gross is `g = floor(z / D)`. Let `H(n)` take the ceiling of `n / D` and add a ceiling of one thousandth of that result. The solver checks the following using integer bounds for each floor and ceiling, for all three distinct denominators.

```text
D ≤ z ≤ x,  y ≥ 0
H(x+y) ≥ g + floor(g / 1000) + H(y)
```

This step can be repeated after any executed prefix. At each step the difference pays for the actual slice and preserves a sufficient hold for the rest. The maker fee can only reduce the required debit. A sell consumes exactly the filled quantity from held base atoms. For either taker side, seller net plus both fee buckets equals buyer cost. Rounding both buckets down separately can lose a quote atom. The second bucket must receive the remainder.

For the proposed terminal FOK path, enforce `resting + pending ≤ 128` at **every** admission, including replacements and routes. Each release, failed FOK or refund must consume at most one protected record, with no resting remainder or later cancellation. Under those conditions, a pending intent can share the existing bound on terminal decisions. Including payouts, scan pages, freezes and leases gives 797 records out of the 1,024 held back. An extra transition per release can exceed that 797-record accounting and requires a separate reservation before admission. This proof assumes the protected record is available and the eventual reducer enforces those limits. It does not establish progress, real journal admission or the capacity of a staged limit order carrying a live remainder.
