# External ICRC-1 withdrawal

[Withdrawal.tla](Withdrawal.tla) models a proposed withdrawal from a custodial exchange account to an external ICRC account. This is a finite design check with an SDK ledger peer. No ledger was contacted. The reference simulator’s wallet debit supplies no evidence of delivery.

## What counts as paid

The dedicated caller checks Alice's authority and commits one immutable instruction and its hold before dispatch. The record binds the owner, client ID, ledger, source principal and subaccount, destination principal and subaccount, amount, explicit fee, memo and creation time. The same key with changed arguments conflicts. A caller cannot substitute another account on retry. One authenticated ledger reply can report success or the original index of an exact duplicate. A matching verified history record can also settle the withdrawal.

The application sends at most twice. It can resend the identical dated request only while the selected ledger profile still guarantees deduplication. No automatic re-dating, repricing, replacement or second debit is permitted. If the reply is lost, the player should see **pending verification** and the locked principal and fee. A later fee error or age refusal establishes only that attempt's outcome. It cannot undo a prior execution.

| Withdrawal state | Alice free | Held principal | Held fee | Bob free | Custody | Recipient gain |
|---|---:|---:|---:|---:|---:|---:|
| Initial | 110 | 0 | 0 | 101 | 211 | 0 |
| Reserved, no payment yet | 9 | 100 | 1 | 101 | 211 | 0 |
| Ledger executed, local outcome pending | 9 | 100 | 1 | 101 | 110 | 100 |
| Paid and confirmed | 9 | 0 | 0 | 101 | 110 | 100 |
| Alternative after proven nonexecution | 110 | 0 | 0 | 101 | 211 | 0 |

All values are raw ledger units. The fee burns on one successful transfer. An unrelated first block gives the recipient a starting balance of one and makes the withdrawal's zero-based block index one. During uncertainty Alice can also transfer the remaining nine units to Bob internally. This changes their free balances by equal and opposite amounts, including after any refund. A transfer of ten is refused.

The invariant checks the actual ledger history and account balances independently of the local state. Custody plus a completed but locally unresolved debit equals free liabilities plus withdrawal holds. The unresolved debit is a reconciliation term only. It never creates spendable credit. The model's first-loss trace label observes what happened to the ledger for the witness checks. The local decision logic cannot use it.

## What counts as safe to release

- A durable instruction that expired before its first dispatch can be released locally.
- An authenticated, definitive rejection of the only attempt allows release. In the model these outcomes are `BadFee` and `TooOld`.
- After uncertainty, an absence decision requires an authenticated and complete ledger view covering a time **strictly beyond the last effective acceptance instant**, plus a guarantee that every future delivery of these exact arguments must fail. A current local clock, an empty query or a verified earlier history prefix alone is insufficient. A delayed call can still arrive after release under this rule, but the modeled ledger must reject it.
- Without conclusive evidence, hold and escalate for reconciliation. The model permits indefinite uncertainty. ICRC-1 support alone supplies no assumption of a particular deduplication interval, provable absence or a complete history service.

## Coverage and limits

The [application plan](../verification.toml) runs 16 witnesses. They exercise owner and payload rejection, repeat lookup, duplicate success after a lost reply, upgrade and retry, changed fee, age refusal on arrival, recovery from history, first-attempt refusal, pending late delivery, final absence and delayed delivery, earlier history coverage, unsent expiry, failed tip checks, a competing spend and callback rollback. Seven controls remove owner authorization, omit the fee lock, rewrite the memo on upgrade, resend too late, treat a retry refusal as final, return funds before the execution cutoff or trust a stale tip.

The model uses `ICRCLedger`, `ICRCHistory`, `ICCall`, `ICRules`, `ICInstall` and `ICManagement`. It assumes one custody writer, one withdrawal key, two exchange users, one fee increase, one optional upgrade after an unknown first result, one call lane and two attempts. Times 0 and 1 are valid for the original request. Time 2 is past the inclusive acceptance cutoff, with zero drift. The ledger executes against monotonic time. The upgrade replaces the heap and restores an intact stable row while no callback is outstanding. One earlier request may still reach the peer.

Certificate validation, authoritative ledger-time coverage and the mapping of operation arguments to actual ledger history entries are external assumptions. The symbolic history uses full requests as block values. The check excludes real certificate or archive verification, implementation codecs, ledger-specific fees and execution windows, several concurrent withdrawals, production availability and guaranteed recovery. Require concrete interoperability and lifecycle tests for each asset before enabling this path. See the [project guide](../../README.md#reproduce-the-checks) for rerun instructions.
