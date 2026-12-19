# D-06 · Withdraw while a staged replacement is unresolved

An owner has approved a staged replacement. The browser has saved both the original request and the account backup. The update might never reach the subnet, or the IC might commit the change and lose its reply. A blank status query leaves these situations indistinguishable to the owner.

[Exit.tla](Exit.tla) checks a narrow way to preserve access to free funds during this uncertainty. The customer may separately review a withdrawal for the same owner and exchange using a key disjoint from both the parent and the successor. A status check cannot resend the replacement. Checking either request cannot discard the other marker.

## What can happen to the money

One model unit equals 100 ckUSDC atoms. The owner has 0.499 free and 1.001 held for the parent. The successor needs 1.1011 including its fee ceiling. A withdrawal of 0.449 costs another 0.001 in ledger fees. The canister must check the full debit against the free balance at preparation, even after an earlier review.

| Commit order | Free | Parent hold | Successor hold | Withdrawal lock |
|---|---:|---:|---:|---:|
| Replacement never arrives, withdrawal prepares | 0.049 | 1.001 | 0 | 0.450 |
| Withdrawal prepares, delayed replacement arrives | 1.050 | 0 | 0 | 0.450 |
| Replacement parks, earlier withdrawal review reaches the venue | 0.3989 | 0 | 1.1011 | 0 |
| Replacement parks, fresh review withdraws 0.3979 plus fee | 0 | 0 | 1.1011 | 0.3989 |

**A delayed replacement can still cancel the original.** In the second row, the venue releases the original hold, preserves the withdrawal lock and records insufficient funds for the successor. In the third row, the withdrawal fails because the newly parked successor already holds part of the reviewed balance. The desk cannot treat an empty owner query as proof of refusal in either race.

## Evidence and limits

Run the following command at the repository root with the pinned CLI and cached TLC JAR.

    bash verification/stagedreplace/exit/rehearse.sh

The [runner](check.py) checks 74 states across nine scripted timelines and 20 deliberately faulty variants against the [inventory](summary.json). Exact action sequences, loaded module and configuration hashes, zero queued states and the invariant named in each counterexample are required. The offline [RSX plan](verification.toml) repeats the bounded model and the trapped-turn control.

ICClock advances through ordered turns. ICIngress represents non-induction, received work, start, response and loss of terminal data. ICRules handles rollback after a speculative Rechain dispatch. Rechain replays every committed action from the initial wallet image. A separate schedule expectation checks the precise free funds, holds, lock, recorded decision and journal suffix. The model also checks loss of a withdrawal before delivery, recovery in either acknowledgement order, stale or conflicting reads, a reload and suppression of a second approval while the first remains unresolved.

The model starts after a successful durable save. It assumes atomic marker operations, exact receipt validation, one account, one market and one withdrawal attempt. Owner and exchange references are symbolic. A changed receipt represents any mismatch in the full approval. No competing fills, wallet clients, expiry, full queues or live ledger calls are included. A matched preparation receipt acknowledges the withdrawal review only. The lock remains until the separate payment workflow settles it. A never-delivered approval can remain unresolved indefinitely. The check proves no eventual recovery guarantee or correspondence to a deployed program.
