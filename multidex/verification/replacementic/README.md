# R-10 · Recover both decisions after a failed replacement

**Bounded local design check.** The [v11 exercise](../replacement/README.md) shows that the parent cancellation survives KEEP while the refused successor has no receipt. The [original integration plan](../replacement/INTEGRATION.md) motivated this [ICP model](Replacement.tla). For the implemented v12 scope see the [owner receipt contract](../replacements/API.md) and [installed results](../../results/REPLACEMENTS.md). A successful model check does not prove equivalence to the Rust reducer.

## The customer's decision

Alice has 15,000 model atoms in her free wallet and original bid combined. The live bid holds 10,010. Her separate payout lock of 501 and personal pool of 15,000 are unavailable for trading. Bo has the same numeric keys in his own namespace, a payout lock of 101 and pool cash of 9,000. The five ledgers and protocol fees do not move.

Alice requests a new limit at a cost of 20,020 under key 21 to replace parent 20. The cancellation succeeds. The new order is too large even after releasing the old hold. The proposed reducer must record the exact terms, the original rule tag and both results together. An IC response may disappear before Alice reads it.

| Event | Required observable outcome |
|---|---|
| Cancellation commits but funds are insufficient | The parent remains closed, the wallet holds 15,000 free and the result is `{code: 6, cancelled: true, placed: false}`. No successor order ID is consumed. |
| Alice explicitly returns 15,000 from her pool | Her wallet now has enough, but replay still returns the saved refusal. No order materializes. |
| Another authorization targets that successor key | Reject conflict 10 before accepting a payment, order, swap on either leg, stage, key closure or pool operation. A different principal keeps their own result. |
| Stage priority or protected journal capacity prevents admission | Code 7 with both flags false. The parent and held amount stay live. The request has no durable decision. A fresh authorized attempt can succeed after the obstacle clears. |
| Placement capacity fails after admission | Code 7 with cancellation true and placement false. The key stays consumed. Check the flags even when the numeric code matches a preflight refusal. |
| A prior accepted successor is later cancelled | The original replacement result remains successful. The cancelled successor cannot be placed again. |
| A legacy cancellation lacks a successor link | Preserve the closed parent. Lookup of the missing decision stays empty. An attempt against the closed parent returns code 13 with both flags false. Neither the old reason nor the old proposed key can be inferred. Legacy successes with a retained association stay replayable. |

## Model boundary

* **ICIngress.** Updates pass through receive, start, response and forgetting. The same IC envelope cannot execute again before or after pruning. Business replays arrive in separate envelopes. A delayed older empty read must never clear a known result. Only explicit requests may move cash.
* **Rechain.** One new recorded action contains both decisions. Venue, reserve and maker evaluate their own projections. Admission consumes one ordinary journal entry beyond 1,024 protected records and one exit right per nonempty pool. A late maker refusal leaves every owner and the journal unchanged. A successful decision refreshes the modeled maker time exactly once. Every reachable prefix must replay from its checkpoint using the recorded rule and time. The checker dispatches the remaining full returns in both orders from each prefix.
* **ICRules.** A Store trap, an IC trap after dispatch and insufficient execution budget all restore the pre-update image. These failures differ from an admitted placement refusal. Model status 99 is an internal marker for a lost or rejected update, never a new Wire error code.
* **ICInstall.** An authorized KEEP uses a symbolic private one-page heap containing the application image. The post hook can succeed or fail. Failure preserves the entire prior image. Tags 1 and 2 represent a change from unit ticks to even ticks. Tag 0 represents a linked historical success. These numbers are fixture rules, independent of actual Rust root or venue versions. Old receipts take precedence over a later deadline, rule, balance or capacity check.

## Evidence

Run from the workspace root with the pinned CLI 0.1.5, Java, Python and the cached TLA+ tools 1.7.4 JAR.

```sh
bash verification/replacementic/rehearse.sh
```

[The checker](check.py) matches the [reviewed summary](summary.json), SDK hashes, configuration, loaded modules and exact ordered traces. TLC exhausted 268 distinct states from 44 initial scripts. Twenty scripts cover named customer and upgrade cases. The other 24 are every arrival order of a small bid and an oversized bid competing for the same key, a pool return and a rule-changing upgrade. The independent ordering oracle predicts which request wins and whether it succeeds. All 22 witness traces were reached. Each of 29 deliberate faults produced a counterexample to the same invariant, including losing the refusal, retagging an existing result, consuming protected space, repeating an affordable successor and changing a payout lock. The [RSX plan](verification.toml) repeats the IC safety check, witnesses and post-dispatch trap control offline.

This search covers finite schedules only. It assumes authenticated owners, trusted reads, one fixed installation and generation, an intact checkpoint, no live callbacks and separate consent for the tested releases. It abstracts the actual memory footprint, queue and expiry sweep, chart and archive pagination, book matching, fills, fees, live timer scheduling and ledger transfers. Other instruments appear as probes for shared key exclusion. They do not execute their complete business logic. Neither legacy evidence reconstruction nor eventual recovery follows from these checks. The model establishes no Rust correspondence. A future implementation still needs reducer trace comparison and a changed-image rehearsal using both clients.
