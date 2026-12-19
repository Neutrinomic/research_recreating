# D-06 · Replace a waiting wallet limit

**Local ICP design check for v13.** [The upstream behavior and acceptance matrix](../REFERENCE.md) motivate a separately authorized staged path. [This model](StageReplace.tla) covers a waiting parent. The earlier [replacement](../../replacementic/README.md) and [ordinary stage](../../stagerest/README.md) checks still apply to their own scopes.

## What changes for a customer

Alice parked a buy at second 1. Bo parked another buy at second 2. At second 4 Alice can replace her waiting buy once the three-second commitment ends. The new review must say that even a refused successor can leave the old order cancelled. The parent selector includes the waiting phase. If the driver has released her order, this proposal rejects the stale request. The [phase model](../phase/README.md) covers a new review for the public remainder.

| Event | Decision in the model |
|---|---|
| Before age 3, or with an active fetch dispatched strictly after the parent | Leave the old hold intact and return commitment code 14. A fetch dispatched at submission does not block cancellation. |
| A qualifying publication is already waiting | Return busy before cancellation. A normal cancellation can still win before the driver acts. |
| Alice has 4.99 free, 10.01 held, 0.501 locked and 15 pooled ckUSDC | A buy at 11 keeps 11.011 including fee allowance and leaves 3.989 free. Her separate lock, pool and Bo’s claims remain intact. |
| Alice instead requests a buy at 22 | Cancel once and retain refusal 6. Returning pool cash later cannot turn the reply into success. An expired successor likewise retains refusal 12. |
| The new buy parks | Give it private sequence 3 behind Bo, restart the commitment and wait for a later same-epoch price dispatch. The release turn allocates public priority. No new public order, fee, fill or ledger call occurs at replacement. |
| A reply is forgotten or the software is upgraded | The same authorized terms recover the original two-part decision. Changed terms conflict. A failed atomic update leaves no replacement decision. |

## Bound and evidence

[The checked inventory](summary.json) records 84 distinct states over 20 bounded scripts, 20 reachable witnesses and 30 deliberately faulty variants that violate the safety invariant. These scripts select competing commit orders. They do not exhaust all concurrent histories. Each expected reply, resulting owner image and journal suffix is checked against an independent per-script expectation. The checker verifies the exact action sequence for each positive witness and each fault.

* ICClock orders events in whole seconds. ICIngress receives the request, records a reply or rejection and forgets it. A retry is a fresh envelope with the same business identity. ICRules handles rollback after dispatch and budget exhaustion. ICInstall applies a successful or rejected KEEP over one symbolic page.
* Rechain prepares the venue, reserve and maker together, including a late maker refusal and a Store trap. The replay invariant reinterprets the private suffix from its fixed checkpoint. Logical atomicity and isolated Store updates are assumed in the mapping to code.
* The scenario starts with 1,026 or 1,027 journal records left. Two funded pool returns are protected in addition to the 1,024 recovery records. Replacement can only consume a surplus record. At every prefix both pool returns are checked in either order. The conservative terminal budget charges 669 unrelated payment and operator records, two per unrelated waiting limit for 126 slots, two per modeled waiting limit, one per resting limit and one per funded pool. See [the stage budget](../../stagerest/budget.py).
* [The separate queue check](slots.py) compares a two-phase in-memory projection with an ordered list for every active length from 1 to 128, each parent position and both successor outcomes. It checks 16,512 projections. A premature append exceeded the array in 128 controls. Inheriting the parent slot jumped a peer in 8,128 controls. [The current Rust stage loop](../../../exchange/src/venue/staging.rs#L92-L132) compacts before insertion. An [independent Rust test](../../../exchange/src/venue/tests/queue_projection.rs) checks the same 16,512 cases on the actual Store maps.

The mark is an external input assumed accepted and already applied by the turn. The ordinary stage checks dispatch time, market fixed by construction and the epoch. This slice excludes the extended stall policy, fallback, price authenticity, partial fills, cross-market trading, a concurrent reset, pause and disconnect. Other stages consume budget but have no eligible work in the modeled book. The two bids have no crossing offers. One model cash atom represents 0.001 ckUSDC. Key identities and account authorization are symbolic. A parent at cutoff cannot be replaced. The separate expiry sweep may still owe a refund. No service deadline, deployed implementation correspondence or production readiness follows.

## Reproduce

From the repository root with the cached 0.1.5 CLI and pinned local TLC JAR, run

```bash
bash verification/stagedreplace/model/rehearse.sh
```

The [runner](check.py) verifies the JAR, module hashes, one worker per TLC process, traces, bounded queue exhaustion and fault outcomes. It runs up to two TLC jobs concurrently. [The RSX plan](verification.toml) repeats the design check and post-dispatch trap control offline. Each run writes an isolated temporary evidence directory. The result is design-only and implementation evidence remains unresolved.
