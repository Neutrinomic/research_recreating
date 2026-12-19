# Capacity for terminal withdrawal renewals

The pool can reserve **131,072 additional withdrawal rows** while preserving the original 32,768-request prefix and all previously promised completion paths. The old extension rule still stops at 4,000,000 records. The larger physical ceiling is 4,524,288 records. This is a finite allocation. Once the protected and shared renewal allowances run out, further attempts need more provisioned capacity.

[Envelope.smt2](Envelope.smt2) checks the integer bounds below. [Renewals.tla](proof/Renewals.tla) separately models the release, consent, ambiguity and replay transitions at reduced limits. The earlier [extension calculation](../lp_capacity/Expanded.smt2) covers the original admission margins.

## What consumes a renewal

Only the owner can authorize a new full-balance withdrawal on the exhausted asset after the eighth protected withdrawal was definitively refused and released. Each later renewal requires the latest attempt for that asset to have released its gross. Unknown delivery, disputed evidence and fee holds cannot justify another debit. The request must still pass the current policy, fee, timing, ownership, outstanding work and spendable balance checks. A successful admission reserves the entire gross atomically. A decoded refusal including BadFee restores it once. An ambiguous send stays reserved. Dust stays available.

For each owner and asset, let `q` count accepted renewals starting at zero. A fresh request takes sequence `q + 1`. Its first eight uses are protected. Later requests require the pool's shared count to be strictly below 65,536. In a single commit, add one to the shared count exactly when the previous `q` was at least eight. Completion, refusal, replay and upgrade leave the counts unchanged.

```text
groups          = 4,096 owners × 2 assets                  =   8,192
protected used  = sum over groups of min(q, 8)             ≤  65,536
shared used     = sum over groups of max(q − 8, 0)         ≤  65,536
accepted        = protected used + shared used             ≤ 131,072
remaining       = sum of max(8 − q, 0) + unused shared
accepted + remaining                                       = 131,072
```

The shared counter must represent 65,536. One group can reach sequence 65,544. Both fit in a 32-bit unsigned integer. The largest sequence still fits when the ordinary request high is already at its 64-bit maximum. The [renewal key](../../src/book/renewal.rs) sets bit 127, uses bit 80 for the asset, bits 64–79 for the user and bits 0–63 for the sequence. Ordinary request keys never set bit 127. Even a range scan through the maximum 64-bit sequence stays below both counter keys. The all-ones key stores shared usage. The preceding key stores total renewals. These two extra map entries contribute no operations or extra journal records. Each renewal uses its own immutable slot for the ledger memo.

## Record costs

| Work | Maximum records charged |
|---|---:|
| An ordinary outbound leg with four attempts and a possible owner return | 3 × 4 + 1 = 13 |
| Ordinary admission or LP close, including funding, two payouts and a possible protocol collection | 1 + 2 + 2 × 13 + 1 = 30 |
| Original protected withdrawal | 1 + 13 = 14 |
| Renewal with one terminal send | 1 admission + 1 assignment + 1 send + 1 finish = 4 |
| All renewals together, excluding stale assignments | 4 × 131,072 = 524,288 |

A renewal never resends after a terminal verdict. A gross return on BadFee occurs in the same finish record. Waiting, rejected actions, evidence lookups and identical replays add no extra committed decisions. A valid late result consumes that same finish allowance.

All payouts use **one** engine of at most 384 unfinished payments. Charge each stale assignment and its unsent cancellation to the first policy epoch that invalidated it. At most 384 such pairs can span any one change, across old and new work together. This relies on a genuine Takt assignment, no same-epoch cancellation loop, and dispatch stopping during a pause. For `a` admitted renewals and `s` stale renewal assignments after a cut, assignments are at most `a + s`, unsent cancellations at most `s`, and sends and terminal finishes at most `a` each. The combined cost is at most `4a + 2s`.

The inherited policy allowance covers 640 fee changes, 255 mode changes, 97 rule or order changes and four setup or retirement actions. Their sum is 996, below 1,024. The worker has 150,000 turns. If `t` turns were used at the cut, at most `150,000 − t` begins remain. Executions can exceed those begins by one only when an earlier turn has an active ticket. The total is at most 300,000. Allow one more collection for protocol fees already realized.

```text
background = 1,024 × (1 + 2 × 384) + 2 × 150,000 + 1 = 1,087,457
reserve(c) = background + 30 × c + 14 × 65,536
reserve(64)     = 2,006,881
reserve(10,000) = 2,304,961
```

## Proof at the last ordinary admission

If there is no extension, all prefix admissions plus the larger original reserve cost at most `32,768 × 30 + 2,304,961 = 3,288,001` records. Even adding every renewal gives 3,812,289 records.

Otherwise use the cut immediately before the last accepted extension. Let `h` be the authenticated pre-append height, `n` the total rows and `p` the number of pending rows at that cut. Include previous renewals in all three counts. Use `c = 64` only for a valid historical continued admission and `c = 10,000` for the expanded rule. Later work cannot increase LP exposure without another successful ordinary admission. Committed height-bearing tags must replay at their actual record index.

```text
32,768 ≤ n < 1,000,000            n ≤ h            0 ≤ p ≤ n
h + 30 × (p + 1) + reserve(c) ≤ 4,000,000
```

The proposed admission and every prior pending row get the original 30-record allowance. Even budgeting two inbound decisions, two full outbound legs and a stale finish already assigned on each leg costs at most `2 + 26 + 2 = 30` per old pending row. Old pending renewals are included. Epoch changes after the cut use the common background allowance. Future ordinary closes and protected withdrawal rows cannot exceed `c` and 65,536. If `a` more renewals are admitted, then

```text
final records ≤ h + 30 × (p + 1) + reserve(c) + 4a
              ≤ 4,000,000 + 524,288                 = 4,524,288
final rows    ≤ n + 1 + c + 65,536 + a
              ≤ 1,000,000 + 10,000 + 65,536 + 131,072 = 1,206,608
```

The inequality remains valid if a later admission sees fewer pending rows. Take that later cut and count all then-current debts again. A new renewal does not require the old extension test to pass. Its budget was reserved globally. Crediting the extra 524,288 records toward ordinary admission would spend the same room twice.

For an original terminal row, subtract the retained renewal total from the physical row count before comparing with 1,075,536. This preserves the final old slot even when renewals take the physical count over the old limit. Keep the unadjusted total for ordinary extension decisions. Original rows and renewals together can never exceed 1,206,608, in any interleaving.

For an exact arithmetic edge, take an expanded cut with `n = 999,999`, `h = 1,695,009` and `p = 0`. The admitted operation and full reserve use the last 2,304,991 original records. Filling all tails and all renewals reaches both physical bounds. This synthetic witness tests proof tightness. A real pool need not reach all these maxima together.

## Bytes and retained limits

The identity contract has a payload ceiling of 2,048 bytes. The encoded header plus 32-byte opening is bounded by 952 bytes under the existing identity-header check. Thus `4,524,288 × 3,000 = 13,572,864,000` local journal bytes suffice. This conservatively charges the full historical height without relying on pruning. It covers Rechain's stored record bytes only. Heap allocation, indexes, cycles, installation and upgrade costs require separate measurement.

Both limits must be installed for fresh and retained pools before binding the history runtime. Physical row guards, restore scans, backup readers and retirement inventory must also cover the enlarged ceiling. The highest packed slot and leg use at most `4 × 1,206,608 − 1 = 4,826,431`, safely within 32 bits. Renewals recycle existing credit, so the original upper bound on funded value is unchanged.

## Reproduce the checks

Run `z3 verification/renewals/Envelope.smt2` from the RangeSwap application directory. Z3 4.15.4 returned the following results in file order.

| Checks | Result | Meaning |
|---|---|---|
| S01–S02 | 2 unsat | Constants, representation and prefix bound |
| S03–S05 | 3 unsat | Quota induction, individual protection and remaining headroom |
| S06–S07 | 2 unsat | Stale assignments, active worker and prior pending costs |
| S08–S11 | 4 unsat | Extension cut, bytes, disjoint request keys and preserved terminal slots |
| W01–W03 | 3 sat | Exact arithmetic edge, maximal owner sequence and the last protected use |
| C01–C02 | 2 sat | Shared allowance off by one and insufficient counter width |
| C03–C05 | 3 sat | Missing finish, forbidden resend and underpriced stale work |
| C06–C07 | 2 sat | Ordinary use of renewal space and omitted pending debt |
| C08–C12 | 5 sat | Old row or byte ceiling, late legacy reserve, ordinary ID consumption and raw total-row guard |

The safety checks rule out arithmetic counterexamples under the stated assumptions. The deliberate controls exhibit what each broken assumption permits. This proof assumes authenticated histories, correct retained counters and complete pending indexes. It cannot certify arbitrary manufactured state, ledger behavior, exact Rust correspondence or eventual delivery.
