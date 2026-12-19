# MULTI/DEX verification by feature

**19 December 2026 · RSX exchange v14 · Local PocketIC only · Public release on hold**

The [specification](../MULTIDEX.md), [safety gates](../SAFETY_AND_FAIRNESS.md) and [additional journeys](../coverage/cases.tsv) define 106 requirements. **24 have complete local evidence (22.6%)**. Another 36 have partial exchange or integration checks, 29 have partial evidence only in the play simulator, and 17 have no implementation test linked. The strict check leaves 82 unresolved. The rows have equal weight and different sizes. These fractions measure documented requirements. They cannot measure the percentage of code executed, funds safety or production readiness.

## Where the evidence is

| Area | Total | Verified | Exchange partial | Simulator only | Open | Verified IDs |
|---|---:|---:|---:|---:|---:|---|
| P · Prices & market data | 6 | 5 | 1 | 0 | 0 | P-01, P-02, P-03, P-04, P-05 |
| T · Trades & swaps | 9 | 5 | 4 | 0 | 0 | T-01, T-02, T-06, T-08, T-09 |
| J · User journeys | 15 | 7 | 6 | 2 | 0 | J-01, J-04, J-07, J-08, J-09, J-10, J-13 |
| R · Accounting & recovery | 10 | 3 | 6 | 1 | 0 | R-02, R-03, R-10 |
| C · Fees, levels & treasury | 5 | 1 | 2 | 2 | 0 | C-05 |
| F · Funding & seasons | 6 | 0 | 2 | 3 | 1 | — |
| M · Margin & liquidation | 8 | 0 | 1 | 7 | 0 | — |
| G · Competition & fairness | 5 | 0 | 0 | 3 | 2 | — |
| E · Earn, LP & insurance | 6 | 0 | 0 | 4 | 2 | — |
| H · History, explorer & chat | 6 | 0 | 2 | 0 | 4 | — |
| S · End-to-end safety | 6 | 0 | 2 | 4 | 0 | — |
| D · Additional routes & operations | 24 | 3 | 10 | 3 | 8 | D-02, D-03, D-21 |
| **All** | **106** | **24** | **36** | **29** | **17** | |

The numbered cases account for 21 verified rows out of 76. Additional routes and operations account for 3 of 24. All six cross-cutting safety gates remain partial. Of the 60 rows with exchange or isolated fixture links, some also have simulator tests. A link alone indicates scope. The [case decisions](../coverage/local.json) record what reviewers accepted. C-05 covers an operator simulation with test ICP.

## What customers can exercise today

| Area | Demonstrated locally | Important boundary |
|---|---|---|
| Deposits and exits | Pull deposits using ICRC-2 approval, direct transfers with claims, duplicate handling, repeated withdrawals under pressure, ledger-block recovery and per-asset freezes on detected deficits. | Five independent test ledgers labelled ckUSDC, ckBTC, ckETH, ICP and ckSOL use valueless tokens. The funding category also includes season rules. Complete ordered ledger history and remaining journal capacity matter for resolving an uncertain payment. |
| Funded trading | Four spot books, partial fills, limit, IOC, FOK and post-only decisions, staged orders, cancellation, replacement and recovery. Direct swaps cover eight directions and routed swaps cover twelve. The accounting cases reconcile holds, both sides of fills and fees. | Execution under stale prices, full market-order behavior, AMM execution and competition fairness have outstanding requirements. A locally fair queue cannot guarantee fair network arrival. |
| Prices and display | Scripted quorum, breaker timing, fallback freshness, dispatch order and book recovery. The optional guard checks crossing limits against a 5% band. | The band applies at submission. An upgrade test filled a bid at the 120 mark against an older ask at 105. Final execution can fall outside the band. Publishers and conversion are local fixtures. |
| Desk and accounts | Anonymous markets, test account switching, profile, help, keyboard use, browser reloads and lost order replies. | Real authentication, isolated sessions during approval and complete history remain open. |
| Other products | Funded collateral pools accept and return free ckUSDC. The separate simulator exercises parts of lending, liquidity and competition. | Financed margin, liquidation, Earn, LP, insurance, ranked seasons, complete archive replay and the assistant lack complete exchange evidence. Simulator balances cannot be redeemed against the ledgers. |

See the [exchange guide](../exchange/README.md), [current price guard tests](GUARD.md) and [case-by-case findings](../PARITY.md).

## Evidence for the current candidate

The [v14 manifest](../exchange/artifacts/guard/exchange.manifest.json) identifies Wasm `99c7e34ba4502a371b78e5cc40a6b80bae8ef02ffba8c07bab512bdf52b9df93`. The review checked the artifact, 349 local inputs and the identity and outcome of each retained installed scenario. Counts below describe different kinds of evidence. A single scenario can support several requirements.

| Evidence | Recorded result | Scope |
|---|---|---|
| Native and client tests | [267 Rust](../exchange/target/rehearsal.A7ldQK3c/native.log) and [242 JavaScript](../exchange/target/rehearsal.A7ldQK3c/amounts.log) passed | Unit and component checks |
| Installed canister | 120 passing reports across [base scenarios](../exchange/target/rehearsal.A7ldQK3c/) and [additional paths](../exchange/target/paths.F3d43ZyW/) | 94 fresh installs and 26 KEEP upgrade scenarios. The latter cover 43 stages, including one expected rejection with preserved state. The [case inventory](guard-cases.json) references 98 of these reports. |
| Rollback | 68 deliberate interruptions across 11 suites | Instrumented variants of the candidate. The [full-queue test](guard-guarded-traps.json) checked wallet and ledger state after forced interruptions. |
| Compatibility and cost | 84 earlier method schemas preserved, 5 methods added. Ten measured order and swap updates sent no outbound calls. | [Measurements](GUARD.md) paused scheduler dispatch. This gives a call count for those updates. Sustained v14 throughput remains unqualified. |

The combined [local release record](local-release.json) still matched [v13](staged-replace-release.json), Wasm `c0cac23f…`, at review time. It cannot certify v14. The individual v14 results stand on their own. This overview checked existing logs and reran artifact and parity validation. It does not record a fresh run of the full suite. Links under `exchange/target` refer to local build outputs and can disappear on cleanup.

## Formal verification

| Bounded design evidence | Checks | Reachable examples | Deliberate faults detected |
|---|---:|---:|---:|
| [Core IC models](../exchange/verification/ic-models.json) covering scheduling, direct deposits, uncertain payments, repeated exits, deficits and consent | 7 | 83 | 66 |
| [Supplemental model summaries](../verification/release.py) covering admission, lifecycle, books, fees, prices, history, upgrades, recovery and browser state | 38 | 688 | 814 |
| [Price arithmetic and consent](../verification/priceadmission/model/summary.json) and [guard activation](../verification/guard/activation/summary.json) | 2 | 47 | 52 |
| **Total** | **47** | **818** | **932** |

A reachable example demonstrates that the model can reach a required state. A deliberate fault is an intentionally altered model that should break a property. These totals count entries across models and do not represent unique real-world incidents. The checks use finite bounds and assumptions about IC execution. The simulator is excluded.

Separately, the [build-linked SettlementOnce report](../exchange/target/settlement.PeCwngw6/proof/report.json) explored 31,552 application states for local Takt and Rechain posting. Its conclusion is conditional on 11 claim-specific assumptions. The result leaves implementation correspondence unresolved. It cannot guarantee remote ledger completion, Reactor scheduling fairness or recovery within a fixed time.

## Remaining safety decisions

- **S-01 and S-02** have exchange tests. Complete real reauthentication across tabs and interrupted approvals, then combine expiry, lost replies, queued settlement and version change during a live cutoff.
- **S-03 through S-06** have simulator evidence only. Exercise a safe close at saturation, shared liquidity loss accounting, fair competition replay and closure with failed valuation or operator intervention.
- **Release** still depends on asset and authority configuration, independent reserve reconciliation, identity, restore at capacity, sustained-load evidence and review of the complete system. No mainnet testing or deployment was performed.

## Recheck the register

From the workspace root, run `python3 -B coverage/check.py` for evidence consistency and `python3 -B coverage/check.py --require-verified` for the completion gate. The second command should currently exit with 82 unresolved rows. To reproduce the split, group [cases.tsv](../coverage/cases.tsv) by ID prefix and status. Separate partial rows with a test under `exchange/` or `verification/` from those with only simulator tests.
