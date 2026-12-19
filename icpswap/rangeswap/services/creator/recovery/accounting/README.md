# Creation wallet accounting

The [integer model](Creator.smt2) checks the monetary effects of registry V5 in J15 and J16. It covers the registry’s default account for its single configured creation ledger. Staging subaccounts, external wallets and trading pools are outside that account.

When the ledger commits a 12-atom withdrawal with a fee of 2, the recipient gets 10 and the registry’s physical balance falls by 12. The creator’s free credit already fell by 12 on admission. If the reply is lost, the registry still reports a pending withdrawal. Applying the correct receipt changes the pending record and leaves both balances alone.

## What the proof tracks

All symbols represent exact nonnegative integers. Amounts are in atoms. Letters that distinguish the ledger’s actual outcome from what the registry can observe are accounting variables in this proof only.

| Symbol | Meaning |
| --- | --- |
| `n` | Number of admitted funding rows, including refusals |
| `v`, `u` | Physical default account and its unrelated incoming surplus |
| `f`, `r`, `h` | All free wallet credit, original prices of ready rights, original prices of rights held during activation |
| `e` | Cumulative proceeds from consumed rights, before treasury payouts |
| `i`, `c` | Net funding before ledger commit and after commit while still awaiting credit |
| `w`, `d`, `x` | Gross creator withdrawals awaiting payment, already paid but awaiting confirmation, and confirmed |
| `a`, `b`, `p` | Gross treasury withdrawals in those same three states |

The model checks these relations at initialization and after each of 20 possible steps.

```text
v = u + f + r + h + e + c + w − b − p
a + b + p ≤ e
f + r + h + e + i + c + w + d + x ≤ n × 1,000,000,000,000
0 ≤ n ≤ 32,768
```

Consequently `v ≥ u + f + r + h + w + c + a`. The outstanding creator debit in the book is `w + d`. Only `w` still needs physical backing because the ledger has already paid `d`. A wallet or operator cannot infer that split from account balances. A lost response changes neither side. Only the exact payment proof or an authoritative refusal can close the corresponding pending entry.

The last inequality on amounts includes the entire historical total of confirmed creator withdrawals and all gross earnings, even those already distributed. Refused funding rows consume admission capacity without contributing credit. The bound proves room for aggregate unsigned 64-bit amounts. The external balance and unrelated surplus are mathematical integers. Treasury admission additionally requires a successful unsigned 64-bit balance read.

## Mapping to V5

- [Request limits](../../../registry/src/book/growth.rs) and [funding and issuance](../../../registry/src/book/mod.rs) admit at most 32,768 funding rows, with request amount at most 10¹² and configured fee at most 10⁹. Staging debits 14 and credits 12 after a fee of 2. A pull credits its requested 12 while requiring 15 with a fee of 3. Either transfer can commit before the registry sees its receipt. A refused incoming payment never credits `f`.
- [The atomic indexes](../../../registry/src/book/index.rs) record `free = f`, `escrow = r + h` and `earned = e`. A held price stays in escrow until activation succeeds or definitively fails. An existing pool leaves a ready right unchanged. Returning a 12-atom right credits 12 even when the new price is 17. Successful activation of a later 17-atom right recognizes 17 once.
- [Withdrawal settlement](../../../registry/src/book/mod.rs) and [protected exits](../../../registry/src/book/exit.rs) remove gross from free credit at admission. Only a definitive refusal before payment restores gross. The same arithmetic applies to an ordinary partial withdrawal and an eligible full-credit exit.
- [Treasury admission](../../../registry/src/book/treasury.rs) requires no unresolved movements, sufficient earned proceeds after confirmed spending and a physical balance covering credits and escrow after the debit. Pending treasury amounts stay protected across an uncertain reply. The corresponding witness admits 17 with 55 physically present, 9 free, 12 ready and 17 held. A later unsolicited deposit cannot increase `e`.

## Local check

From `services/creator/recovery` with Z3 4.15.4 installed locally, inspect the model and run

```sh
z3 -smt2 accounting/Creator.smt2 | cmp - accounting/target/creator.log
```

The [retained transcript](target/creator.log) has 30 negated safety checks returning `unsat`, including the initial state, each transition and nine consequences. Every transition also has a `sat` example. Eleven deliberately incorrect updates have `sat` counterexamples, covering double credits, wrong fees, release after payment, current-price refunds, premature earnings, double spending and excess admission.

The proof is inductive over aggregate integer deltas. The examples establish satisfiable step conditions. A step example alone does not demonstrate a complete reachable execution. This model assumes the registry selects the correct immutable pending row by owner and ticket, enforces replay checks, uses a single matching ledger effect and updates all indexes atomically. It also assumes a single pinned manager ledger with ordinary transfer semantics, no external debits and no loss of durable storage. The model omits authority, scheduling, network authentication, timing, counter limits outside the funding bound, and eventual recovery. See the [companion state model](../proof/CreatorRecovery.tla) and [installed scenarios](../registered.mjs) for separate checks of the request and ledger paths.
