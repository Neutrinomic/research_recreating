# MULTI/DEX · design checks and historical simulator

The [local ledger-backed exchange](../exchange/DESIGN.md) lives in the sibling [exchange directory](../exchange/). Start with [the customer journey](../MULTIDEX.md#c-customer-journey-and-consent) and [reserve rules](../MULTIDEX.md#d-solvency-ordering-and-recovery). The target uses five independent local ICRC ledgers with valueless test assets. Each customer starts at zero.

This directory contains two kinds of evidence.

| Where | What it covers |
|---|---|
| [Proof plan](proof/verification.toml) and [verification record](verification/RESULTS.md) | Models for the exchange plus earlier trading and game designs. The [snapshot](verification/application.json) records 23 bounded properties, 206 witness checks and 104 deliberate faults detected. Implementation correspondence remains unresolved. |
| [Rust simulator](src/) and [local simulator results](verification/SIMULATOR.md) | Historical play-money behavior, including simulated deposits, price releases, ranked rounds and Earn. Running this canister exercises the simulator. Keep its identities, funds, grants and state separate from the exchange. |

## What the models say

The four custody models use the IC target with the ICRC standard. Together they account for **61 witness checks and 36 deliberate faults** within the totals above. The reserve equations run separately in Z3.

| Model | Question |
|---|---|
| [Allowance](proof/allowance/README.md) | Can an ICRC-2 pull exceed the owner’s approval, change terms after a fee rise or collect twice after a lost reply and upgrade? |
| [Deposit](proof/deposit/README.md) | Can two ledgers reuse the same block index safely? Can incomplete history, an unmatched payment or a repeated claim create spendable funds? |
| [Custody](proof/custody/README.md) | Does each ICRC-1 reserve cover its own claims through partial execution, cancellation, pause and independent payouts? |
| [Withdrawal](proof/withdrawal/README.md) | When can the exchange retire or release a lock after an uncertain send? What if a later attempt is refused? |
| [Reserve arithmetic](proof/reserves/README.md) | Do native atom scales, ceiling holds, per-fill fees, remainder releases and withdrawal fees preserve each ledger’s backing? |

**Worked order.** In the [exchange example](../MULTIDEX.md#c4-trade-and-cancel), Alice deposits 250 ckUSDC and bids for two units at 101. She locks 202.202. After buying one at 100 plus 0.10 in fees, she has **48.799 free and 101.101 held**. Cancelling the unfilled unit leaves 149.90 free. Until then, a withdrawal of 48.798 with a 0.001 fee consumes only the free portion. An uncertain reply keeps that amount and fee locked. The earlier simulator’s release of staging funds when an order begins resting does not apply to the ledger-backed book.

**Evidence boundaries.** The exchange design uses a default-account transfer with a block claim or an owner-approved pull. The deposit model also studies a future subaccount sweep. The withdrawal model tests how complete authenticated history beyond a ledger’s acceptance deadline could establish nonexecution. The local exchange reconciles uncertain sends by positive payment evidence only. A timeout or empty read leaves the case unresolved. [The verification record](verification/RESULTS.md) lists the separate ledger, identity, time and persistence assumptions.

### Earlier design and simulator scenarios

Read the [reference chapters](../MULTIDEX.md#1-the-product-contract) and [player safety and fairness review](../SAFETY_AND_FAIRNESS.md) for the behaviors behind these fixtures. They include alternative policies and historical product features. The [current contract](../MULTIDEX.md) governs the ledger-backed exchange.

| Model | Question |
|---|---|
| [Funding](proof/funding/README.md) and [funded trade](proof/journey/FundedTrade.tla) | Does a verified simulated claim become spendable only after local credit, even when transport acknowledges earlier? |
| [Trade rules](proof/trade/TradeRules.tla) and [scheduling](proof/trade/SealedTrade.tla) | How do fresh prices, timeout, cancellation and a seller withdrawing their ask affect a staged bid? |
| [Play funding](proof/seasons/README.md) and [mode isolation](proof/modes/README.md) | Can a lost reply, old season or open-play operation change another round’s account? |
| [Placement receipts](proof/receipts/README.md) | Can two callers share a client ID and recover without cancelling an unrelated order after a reset? |
| [Shared wallet](proof/holds/README.md) and [maker selection](proof/book/README.md) | Can reservations interfere? Can a zero-gross final slice turn a fill-or-kill order into a partial fill? |
| [Archive handoff](proof/archive/README.md) | Which rows can leave the queue after a partial write, missing reply or full segment? |
| [LP redemption](proof/vault/README.md) and [insurance](proof/insurance/README.md) | Can available assets cover the claims? What assumptions protect other holders? |
| [Settlement arithmetic](proof/arithmetic/README.md) | For finite L0 fill sequences with supplied gross quote, do the integer debits, credits and fee shares agree, including refusals? |
| [Consent](proof/consent/README.md) and [departure](proof/departure/README.md) | What can still execute after logout? Can a stale read hide a confirmed cancellation or disclose another player’s state? |
| [Cross-swap](proof/swap/README.md) and [protective close](proof/reduce/README.md) | Can a swap overrun its net budget? Can a stale close increase exposure? |
| [Ranked release](proof/priority/README.md), [standings](proof/standings/README.md) and [incentives](proof/incentives/README.md) | Can tier, channel or page timing affect priority or scores? When would both players pay for scarce priority and leave both worse off? |

The [earlier worked trade](../MULTIDEX.md#12-follow-one-trade-through-the-exchange) uses a fixed mark of 100, a one-SOL ask and a two-SOL bid. The model tests the instants immediately before and at the three- and fifteen-second cutoffs. With fair clock and timeout service, every staged bid leaves staging. A limit can remain unfilled. These scenarios run independently of the two-ledger custody check.

## Reproduce the checks

Use CDK RSX CLI 0.1.5, Python 3.11+, Java 21, [TLA+ tools 1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) and 64-bit Z3 4.15.4. The SDK and runner verify the JAR digest. The runner accepts an absolute `TLC_JAR` or uses `target/tools/tla2tools.jar` in this workspace. From this directory run

```sh
bash verification/check.sh --check
```

The runner prints a fresh directory under `target/`. Read `application/report.json`, the per-check logs, `arithmetic/{settlement,control}/result.json`, `reserves/summary.json`, `vault/summary.json`, `insurance/summary.json`, `incentives/summary.json` and both SDK summaries there. The final step validates the inputs and results and compares the compact evidence with the reviewed snapshots. Omit `--check` to generate fresh snapshots after intentional changes.

For just the application TLA+ checks, run

```sh
export TLC_JAR="${TLC_JAR:-$PWD/target/tools/tla2tools.jar}"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only
```

A witness is a deliberately false “never” predicate. A successful witness means the named outcome is reachable. Each control introduces a specific mistake and must fail its matching property. A syntax error, unreachable success or missed control fails verification. See [SDK coverage](verification/README.md) for the separate library checks. None of these commands installs the exchange or transfers assets.
