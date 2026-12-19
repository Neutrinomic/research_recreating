# Pool cycle budget

The [advisory calculator](budget.mjs) helps operators plan a local workload without using the reserve they chose for exits. It has no write or controller capability. A controller observes `operator_health` on the same verified pool before and after the management status call. Supply the authenticated pool ID with both responses and the trusted installed module digest with the management readings. [The installed scenario](../../test/budget.mjs) demonstrates the adapter.

Use unsigned BigInt amounts in cycles. Set positive values for each field.

| Input | Meaning |
|---|---|
| `days` | Days of reported idle burn to set aside |
| `exitReserve` | Fixed floor for exits, upgrades and recovery |
| `perPending` | Additional contingency for each unsettled operation, including multiple legs |
| `trades` | Number of ordinary operations in the proposed window |
| `perTrade` | Cost allowance for one operation |

For build 9, collect `operator_limits` alongside the two `operator_health` observations. Require the same pool, canister version, mode and fee revision. Set `requireLimits: true` so an absent sample returns `unknown`. Optional `minimumRemaining` values use BigInt for `modes`, `fee_changes`, `policy_changes`, `positions`, `ticks`, `foreign_used`, `staged0_used`, `staged1_used` and `worker`. At or below a selected threshold the helper reports a warning and limits ordinary work. An exhausted policy budget still permits protected removals. Check whether a maintenance fence could restore the old mode. `forwarding_backlog` distinguishes a configured export queue from a count of retained fills. Also page the [separate return store](../../AUDIT.md#scope-of-the-chain).

There are no economic defaults. The installed test uses illustrative values informed by the [local workload](../../NEON-REVIEW.md#measured-cost). Size actual reserves independently. The final balance uses the later liquid cycle reading. Ordinary debits during the status call can change total and liquid amounts equally. The check rejects an intervening increase, a changed difference between total and liquid, a status outside the observed interval, a changed revision, queue depth or module identity. If either call fails, withhold the result. A management read cannot establish simultaneous agreement across the entire system.

- `reserveShortfall` means the operator's idle and exit reserve is underfunded.
- `limitNewWork` means the proposed ordinary work exceeds the budget, remaining ordinary admissions or current policy. Existing exit and recovery rules continue to apply.
- `covered` applies only to the supplied arithmetic at observation time. Independent ledger costs, future growth, unknown settlement duration and lifetime storage ceilings can all change the result.
- `unknown` means re-read the observation. No signal authorizes a transfer, changes mode, triggers a top-up or guarantees that an operation can finish.

[Finite model](../../verification/budget/proof/Budget.tla) · [72 states, four witnesses and four detected faults](../../target/budget8b/report.json) · [Unit tests](budget.test.mjs) · [previous PocketIC run](../../target/c8-budget-final.json) · [build 9 limits](../../target/c9-budget.json). Run from the pool project.

```sh
node --test services/operations/budget.test.mjs
cdk-rsx test --artifact target/candidate9/rangeswap.manifest.json --scenario test/budget.mjs --output target/repeated-budget.json
```
