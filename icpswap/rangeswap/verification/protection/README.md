# Fee consent and protective modes

A pool starts with zero balances, zero active liquidity and no active pair. The normal Wasm has no `configure` export or fixture-market constructor. Only the pinned registry can activate a pair. A caller can request a fee read but cannot supply prices, accounts or ledger IDs. The pair update observes both pinned ledgers. The single-asset update reads only the selected pinned ledger. Both require exit permission and reject an obsolete epoch. Outside open trading they additionally require a known account or present entry authority. See the [installed outage case](../../test/continuity.mjs). Only a changed pair consumes a history record. The cooldown is transient and global, including on failed or unchanged reads. A controller can bypass it. A throttled caller can re-read the pool and request another read later.

[Protection](proof/Protection.tla) checks one owner, one open obligation, two fees, three actual fee changes and four policy transitions. The final two transitions protect a pause and an exit. The terminal state can stutter. A read overlapping a mode change cannot write a fee. The finite model checks 318 states, three witnesses and five deliberate faults. It abstracts an unauthorized fixture insertion with a single bad-state action. The [installed check](../../test/protection.mjs) exercises the actual export boundary, pause, denial, retirement, fee drift, cooldown, settled withdrawal and replay. The [fixture check](../../test/fees.mjs) verifies held and uncertain payments.

The [book](../../src/book/mod.rs) allows 640 repricings, 255 mode changes, at most 97 rule or order changes and four lifecycle events. The 1,024-generation allocation leaves headroom. It budgets stale assignments for 384 concurrent payments, four fee attempts per payout, 150,000 worker turns and the admission limits. The compile-time estimate is 3,972,896 records within four million. These finite controls do not establish progress after exhaustion. Migrate before reaching the ceilings. A signed read is only as trustworthy as the pinned ledgers.

Run from this directory after setting `TLC_JAR`. Use a fresh directory for each run.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir ../../target/protection-run
```
