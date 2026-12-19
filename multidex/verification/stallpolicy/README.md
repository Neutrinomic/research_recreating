# T-03 service order during a price stall

A customer reserves 1.2012 ckUSDC for 0.01 ckBTC with a bid ceiling of 120. At 15 seconds a qualifying publication can already be visible. The next service turn uses that publication even if a timer is due. With only a usable prior publication of 100, a consenting limit can instead trade under a ceiling of 102. Both paths in this fixture pay the resting maker's price of 100. The buyer spends 1.001, gets back 0.2002 and receives 0.01 ckBTC. The seller receives 0.9995 ckUSDC. Each fee account gains 0.00075. A cancellation that wins first returns all 1.2012.

The [earlier proposal](../timeoutpolicy/README.md) scheduled fresh execution and a timeout independently after publication. This [bounded refinement](StallPolicy.tla) follows the [venue selector](../../exchange/src/venue/release.rs). Publication changes the feed. A service turn selects the applicable branch from committed evidence. A fill-or-kill bid with ample depth and a qualifying publication can therefore execute at the 15-second boundary. If service runs first with only a prior price, the same bid is killed and fully refunded without an order ID. Subsequent publication cannot revive it.

## Race fixture

P is the last quorum report, S services one entry, and C attempts cancellation. The first turn starts at the stated offset from 15 seconds. Each later turn is one nanosecond later. A fourth service checks that the decision survives. The checker compares the expected table in the model with the independent [PocketIC scenario](../stall-race.mjs). It also checks the offsets and outcome counts.

| Turn order | −1 ns | Equality | +1 ns |
|---|---|---|---|
| PSC | Fresh | Fresh | Fresh |
| PCS | Cancel | Cancel | Cancel |
| SPC | Cancel | Stall | Stall |
| SCP | Cancel | Stall | Stall |
| CPS | Fresh | Cancel | Cancel |
| CSP | Stall | Cancel | Cancel |

The first C at −1 ns in both bottom rows is refused with code 14 while the later dispatch is active. A premature S leaves the hold and revision unchanged. In total the 18 races produce four fresh fills, five fills under the tightened ceiling and nine cancellations. Service always settles at the actual maker price.

The remaining 18 schedules cover the customer deadline and age of the prior sample at −1, 0 and +1 ns, an unextended legacy deadline, a disconnect at the stall and an earlier disconnect, pause, epoch replacement, a blocked preview and immediate placement, a second waiting order, timer delivery, both fill-or-kill outcomes, equal dispatch time, a timer trap with manual recovery and a lost reply. The age check uses the first sample, four nanoseconds before application. An age of 180 seconds is allowed. At 180 seconds plus one nanosecond the limit is refunded.

## Evidence and bounds

The [reviewed summary](summary.json) records 36 initial schedules, 150 distinct states, 12 reachable witnesses and 16 rejected faults. Each fault must produce a violation of the same safety predicate after initialization. Examples include using application time for age, charging a journal entry on an empty sweep, ignoring the earlier lease cutoff, allowing stale fill-or-kill execution, leaking an extra fee atom and committing through a trap.

The IC target uses ICClock, ICIngress, ICRules and ICSystemTasks. Time ranks preserve the selected whole-second boundaries and adjacent nanosecond offsets, compressing unobserved gaps to fit TLC arithmetic. Each timer opportunity can execute only when due. A trap consumes the timer before rolling back its application writes. Each prefix must replay from the funded checkpoint through Rechain. The check compares receipts, selected prices, timestamps, order IDs, remaining queue, revisions, both wallets, fee accounts and five unchanged ledger counters.

The model starts after funding and placement. Each schedule has its own checkpoint and local IDs. It covers one bid or a two-bid queue against a funded ask with enough depth. It treats quorum, conflict detection and retry identity as inputs. It abstracts quotes as read-only barrier checks and prices as whole dollars in this fixture. It omits arbitrary partial fills, anchor sources, publisher validation, instruction counts, actual ledger behavior, KEEP and scheduler fairness. The table comparison does not execute Wasm or prove Rust equivalence. The [trade](../stall-trade.mjs), [race](../stall-race.mjs) and [upgrade](../keep-stall.mjs) scenarios require separate local runs against the candidate image.

## Reproduce locally

Use the repository root, pinned cdk-rsx CLI 0.1.5 and cached TLA+ tools 1.7.4. The runner requires a fresh output directory and checks SDK digests, the complete search, witness traces and all deliberate faults.

```bash
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/stallpolicy/check.py "$out/stallpolicy" --jobs 4 --check
```
