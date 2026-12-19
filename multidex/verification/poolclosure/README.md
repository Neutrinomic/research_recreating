# Closing an unused pool key

A missing funding receipt leaves two possibilities. The original signed instruction may never arrive, or it may still execute. A timeout alone cannot release the key. This [IC model](PoolClosure.tla) extends the [debt-free pool funding design](../poolfunding/README.md) with an explicit way for an owner to settle that uncertainty. It covers the funding part of [J-05 and J-14](../../MULTIDEX.md#24-trade-manage-risk-and-earn).

## What the customer can rely on

Alice has 200 ckUSDC free, 50 in pool 7, a 4.004 bid hold and a 0.501 payout lock. Her instruction to move another 50 to pool 7 uses key 12. Bo already used key 12 for his own pool 8. Both start with an existing seat.

1. Look up the original key as Alice. A missing result leaves the request unresolved. Keep its original owner, key, operation, pool and amount. Never resubmit the funding instruction automatically.
2. After an explicit review, Alice can request `close_unused_pool_key(12)`. This is a separate update with the original key. It has no ledger transfer or fee.
3. If funding committed first, the update returns Alice's immutable original funding receipt. Her free balance is 150 and her pool holds 100. There is no second write or quota charge.
4. If closure committed first, `pool_receipt(12)` returns operation 4. Her free balance remains 200 and the pool holds 50. The [closure receipt](../../exchange/src/venue/pool.rs) uses zero placeholders for pool, amount and after-balances. Read current balances from `pool_account()`. Funding that arrives later conflicts, even with ample journal space. A creation, return or changed amount under that owner and key also conflicts. Both customers keep their holds and locks.
5. If the closure traps or fails admission there is no new receipt. A lost response requires another owner read. A read that is still empty must leave the original marker available for another check. Delayed funding can still commit. An earlier empty read arriving afterward cannot replace a known outcome.

The first successful receipt wins. Its lookup and exact replay precede quota and capacity checks. A fresh closure uses one of 128 lifetime closures per seat and one ordinary journal record. The model varies prior closures from 126 through 128 and ordinary space from zero through two records. It reserves 1,024 records for existing obligations and one additional full return for each funded pool. At **every reachable state**, two separate probes dispatch both full returns in opposite orders with fresh keys, compare exact owner balances and receipts, and replay the resulting history. Returns restore 250 to Alice and 9 to Bo while leaving the protected tail intact.

## Local evidence

Run from the workspace root with Python 3, Java 21, the cached TLA+ tools 1.7.4 JAR and CDK RSX 0.1.5.

```sh
bash verification/poolclosure/rehearse.sh
```

The [runner](check.py) checks raw logs, hashes, expected violations and trace order against [summary.json](summary.json). The reviewed run exhausted **620 states** with an empty search queue. Nine reachable traces below are expressed as deliberately false `Never…` invariants. Each must produce its own counterexample while `PoolClosureSafety` holds.

| Trace | Reached behavior |
| --- | --- |
| NeverUndelivered | Funding expires without induction and Alice sees the closure. |
| NeverLate | A delayed funding request conflicts after Alice recovered closure, with one ordinary slot still free. |
| NeverOriginal | Funding wins during review. A full closure quota and full ordinary journal still allow the original receipt to be returned. |
| NeverTrap | Closure traps with free capacity. The owner read remains empty. |
| NeverDelayedRecovery | Funding commits after the closure trap and before the next read. |
| NeverSecondRead | Funding commits after the first empty follow-up. A later owner read recovers funding. |
| NeverQuota | The seat quota stops a new closure despite available journal space. |
| NeverReserved | Only reserved records remain. Closure fails. |
| NeverFundTrap | Funding traps and Alice obtains a closure receipt. |

All 18 deliberate model faults must violate the safety invariant at their expected action. These include leaking another owner's receipt, accepting late or repeated instructions, changing balances or holds, spending a return reservation, committing a trapped turn, closing without consent and guessing success after an empty read. The separate [offline RSX plan](verification.toml) runs the nine witnesses and a trapped-turn control. The [rehearsal](rehearse.sh) compares its evidence to the same model, SDK modules, tool and configuration digests. It writes logs under `exchange/target/`.

## Limits

`ICIngress` models absent and expired submissions, execution, forgotten replies and duplicate rejection by ingress ID. Each business replay uses a fresh envelope. `ICRules` commits or rolls back the full staged turn. `Rechain` checks dispatch, the owner frame and history replay across venue, reserve and maker. The five ledger counters are fixed. These local operations need no ledger, Takt or Reactor message.

The model assumes authenticated owner reads from a fixed installation, one outstanding top-up, one closure confirmation and no competing changes to the holds or pools. The prior quota and journal prefix are counts. Receipts abstract the outcome and immutable operation terms. Wire encodings, timestamps, account revisions, shared keys with other products, migrations, debts, withdrawals to external ledgers and eventual delivery remain outside this check. The probes check full return availability from each state independently of future interleavings. RSX reports a bounded design check with implementation correspondence unresolved.
