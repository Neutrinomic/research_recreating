# D-06 · Recovering a lost order refusal

An ordinary order that hits a full book can leave no receipt. The [matcher](../../exchange/src/spot.rs) refuses with code 7. A maker later frees a slot. The [restart scenario](../maker-restart.mjs) verifies that an empty read leaves the request pending. The [local recovery API](../closure/API.md) lets the customer end this uncertainty without sending a second order. The model below preceded implementation.

## The customer's decision

Alice reviewed a bid for 1 ckBTC at 10 ckUSDC. Her maximum hold including fees is 10.01 ckUSDC. She lost the reply. She checks twice after restarting the desk. Both lookups are empty. Sending the bid again could commit an order under different market conditions.

Offer **Review closing unused key** after a fresh lookup. Show the original order, account, installation and key. Explain that an existing order can remain open or already have filled. Require a separate confirmation to cancel an open order. Never infer permission to seal a key or send another bid from a lookup, a restart or an error.

| What has committed when the seal runs | Response and effect |
|---|---|
| No ticket or seal | Record a permanent refusal under that caller's key. Spend nothing. A delayed or repeated bid with those terms finds the seal, even with capacity available. |
| Matching order | Return its ticket. Leave the existing hold, priority and execution history unchanged. |
| Matching seal | Return that seal. Do not append another record. |
| Different terms | Report a conflict. Preserve the earlier record and keep the customer's original marker for review. |
| No journal space, trap, missing reply or inconclusive read | Keep the request pending. Check the original key again. A new sealing attempt requires explicit confirmation. |

The seal proves the key cannot later open a new order. It cannot certify why the earlier request was absent. Until the seal commits, a separately signed submission under the same key can still win the race.

## What the model checks

[Admission.tla](Admission.tla) starts after an authenticated placement enters IC ingress. Bo has 128 open bids on a single book. Closing his order 129 frees one slot. Both parties have 2,000 ckUSDC in total. The model adds a 1 ckUSDC unrelated withdrawal lock for Alice and deliberately gives Alice and Bo the same numeric key 135. Alice's accepted ticket would be 257. All prices and amounts are integers.

- `ICIngress` separates message induction, execution and forgotten responses. A second request with fresh ingress identity can carry the same application key. A repeat of the original ingress ID after reply loss retains its terminal state.
- `Rechain` projects venue, reserve and maker changes, checks the frame and replays the committed history after every transition. A seal appends one record without occupying a working order slot. Refusals and exact replays append nothing. `ICRules` rolls back a trap after projection.
- The model checks both wallets, occupancy, the unrelated withdrawal lock, reserve and maker markers, the five ledger counters, and the number of placement sends by the desk. It checks explicit authorization, one optional retry after a failed seal and a delayed empty response from an earlier browser session.
- The probe tries each committed outcome with both owners, both placement and sealing, and the exact terms plus one change to each of six fields. These 28 checks compare replies and require the complete Rechain image to remain unchanged.

The [reviewed check](summary.json) exhausted 1,596 distinct states. Ten witnesses cover both winners, the original lost refusal after restart, a seal while the book is full, an independently submitted order, forgotten replies, ordinary read recovery and explicit retries after a busy journal or trap. Each of 18 deliberate faults produced a counterexample at the expected step. They include a seal that cancels an order, a delayed bid that bypasses a seal, wrong-owner replies, changed terms, misplaced funds, a new order after restart and sealing without approval.

## Reproduce locally

Use Python 3, Java 21, the pinned CDK RSX CLI 0.1.5 and the cached TLA+ tools 1.7.4 JAR. From the repository root run

```sh
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/admission/check.py "$out/admission" --jobs 4 --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [Admission.cfg](Admission.cfg). It checks the source hashes, loaded modules, complete safety search, ordered witness traces and noninitial counterexamples to `AdmissionSafety`. The raw traces remain in the fresh output directory. In `none/NeverSealed.log`, follow the lost refusal, restored capacity, restart and two empty reads. The customer requests a seal once. A later empty reply cannot erase the resulting receipt. In `none/NeverWon.log` placement wins before sealing and the hold stays intact.

## Limits and implementation checks

This bounded model assumes one installation, correct authentication, intact saved terms, trusted current reads, one noncrossing bid and one slot release. It abstracts the earlier replacements, book compaction, payouts, fills, cancellation and price changes. It makes no progress guarantee if requests never arrive or journal space stays unavailable.

The [installed race](../admission-order.mjs) exercises both winners. The [browser](../admission-browser.mjs) loses an order reply and a closure reply, restarts and recovers by reading. The [withdrawal test](../admission-exit.mjs) interleaves a payout reservation with placement and slot release. [KEEP](../keep-closure.mjs) checks the new memory and retained receipts. The [disposable rollback suite](../closure/seal_rollback.py) injects faults at five points. These are separate implementation tests. There is no mechanized refinement proof from this model to the Wasm.
