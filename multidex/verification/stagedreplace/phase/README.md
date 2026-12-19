# D-06 · Approving a replacement after release

This [ICP design check](Phase.tla) follows a customer from a private waiting order to a partially filled public order. It extends the [waiting-order model](../model/README.md) and [original journey](../REFERENCE.md). Times are offsets in seconds from a positive clock origin more than 181 seconds after genesis. Checks run locally with the cached SDK and TLC.

## The approval follows the reviewed order

The private sequence and the public ID both equal 7. The owner key is 20. A request to replace the waiting order can arrive after it has traded. That request returns 13 and leaves the public order intact. A new review must select the public ID and the original owner key. A mismatched ID, side or epoch returns 10. A missing or foreign order returns 8 for a seated customer with the current epoch. A stale epoch takes precedence over a missing parent. Expiry takes precedence over an ID mismatch. A fully filled parent or a parent at its deadline cannot start a successor.

A fresh approval may race another fill. The example uses one unit per lot and integer quote atoms. The original bid reserves three lots at 2,100 plus a fee ceiling. At second 3 it buys one lot at 2,000 with a taker fee of 2. At second 4 it buys another at 2,100 with a maker fee of 1. The next approval is evaluated in the same second as the maker fill.

| Wallet state | Already spent | Held | Free |
|---|---:|---:|---:|
| Waiting | 0 | 6,307 | 0 |
| Released, two lots left | 2,002 | 4,205 | 100 |
| One lot left | 4,103 | 2,103 | 101 |
| Replace with one lot at 2,100 | 4,103 | 2,103 | 101 |
| Alternatively, request one lot at 2,202 | 4,103 | 0 | 2,204 |

The last request needs 2,205. **The parent stays cancelled and the successor is refused.** Only the current 2,103 can return to free funds. Recovering the old release snapshot of 4,205 would create credit. The seller example checks the corresponding base hold after two fills at 2,100 or better. It omits quote proceeds.

## Decisions checked in every prefix

* Successful approval creates private sequence 8 at second 4. A dispatch at second 4 cannot qualify as a new price. Age 14 still waits. At age 15 a later qualifying dispatch uses the approved limit, even if an older reference would have tightened it.
* Only explicit extended consent with a valid window permits a fallback. With a mark of 1,001 the maximum bid is 1,021 and the minimum ask is 981. A tighter bid of 990 stays at 990. An anchor observed 180 seconds ago qualifies. At 181 seconds or with no reference the hold returns in full.
* A hard deadline wins even when a fresh price or epoch reset arrives at that instant. An earlier reset retires the waiting successor and releases its hold once. A previously released public remainder can still be approved under the new epoch.
* An exact retry after reply loss returns the same decision even after reset or release. Changed terms, a changed phase or reusing the key for standalone staging conflict. The decision retains its original terms, time, flags and private sequence. A trapped turn leaves no decision.

## Reproduce the local evidence

From the repository root, run

    bash verification/stagedreplace/phase/rehearse.sh

The [runner](check.py) compares the model and config digests, pinned SDK modules, TLC JAR, exact action sequences and search completion with the [reviewed inventory](summary.json). The normal search explores 108 states over 21 scripted schedules. Each witness reaches the end of one schedule. All 33 separate faulty variants must violate PhaseSafety on the expected sequence. The [RSX plan](verification.toml) repeats the bounded model and a post-dispatch trap control offline. The script prints the temporary evidence directory.

ICClock enforces monotone time with ties. ICIngress handles envelope receipt, reply or rejection and forgetting. ICRules determines whether the turn commits. Rechain dispatches the venue reducer and replays its journal from the initial image. The checker compares each resulting image and reply with a separate schedule expectation, including unchanged images on replay and refusal.

**Scope is bounded design evidence.** One wallet, one market, one successor key and a fixed one-lot successor are modeled. Only the reserved asset is counted. Prices are authenticated inputs with age measured at service. Fill order and amounts are supplied by the schedules. The parent cutoff tests replacement eligibility before any separate expiry sweep. A reset represents the epoch change and its venue cleanup together. The schedules exclude a reset while the original parent is still waiting, concurrent ready orders, outstanding price requests, saturated queues, upgrades and ledger sends. They make no claims about service latency. See the [companion model](../model/README.md) for commitment during live requests, queue order and journal capacity. These checks leave Rust correspondence and deployment qualification unresolved.
