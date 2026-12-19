# C-05 • Operator treasury and fuel recovery

[Fuel.tla](Fuel.tla) checks the transfer and notification decisions in [treasury operations](../../MULTIDEX.md#85-treasury-operations) and [C-05](../../MULTIDEX.md#86-acceptance-checks). The [reference service](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L16432-L16540) debits treasury before transferring and retains an accepted block for notification. This proposed adapter requires positive evidence for an ambiguous transfer and counts a confirmed mint once per ledger and block. It uses test assets only.

## Accounting and decisions

One model unit equals 10,000 e8s, the fixture’s ledger fee. Each of two independent ICRC ledgers starts with 30,000 units in an operator wallet and 50,000 in an unrelated customer reserve. Each operator wallet has a matching internal treasury. The ledgers receive identical transfer arguments, including the target subaccount, memo and timestamp. Both may accept block zero.

| Event | Decision checked |
|---|---|
| Begin a spend | Debit 10,000 units (1 ICP) from that treasury before the call. Keep the 50,000 customer units intact. Block competing spends while the transfer is in flight. |
| Ledger accepts | Debit the operator wallet by 10,000, deliver 9,999 to the minting target and burn one fee. Add 10,000 to the shared period meter. Retain the ledger and accepted index. |
| Ledger definitively refuses the quoted fee | Restore the internal debit. The ledger, period meter and lifetime totals stay unchanged. |
| Transport outcome is ambiguous | Keep the debit and charge the period meter once, whether the payment already landed, arrives late or never arrives. Block both manual and automatic spends on either route. |
| Reconcile an ambiguous transfer | Require authenticated evidence from the original ledger at an existing index with the full original transaction. A missing row, another ledger, the wrong block or altered terms cannot unlock funds. Exact evidence enters notification recovery without another transfer or meter charge. |
| Notification is processing or its reply disappears | Retry the same ledger and accepted block. The peer may already have minted. Keep lifetime totals unchanged until a valid success arrives. |
| Two successes arrive in either order | Count that ledger and block once. An earlier duplicate cannot clear a later pending notification. Block zero on the second ledger remains independently eligible. |
| Notification ends in a terminal refusal | Clear pending state and retain a reconciliation event. A notification refusal supplies no proof of a refund. |

One shared accounting period starts at either zero or 499 ICP spent. The automatic lane can hit 500 ICP exactly. A second automatic spend then fails. A controller can manually exceed the ceiling and the accepted amount still counts. The model also checks the strict manual lower boundary of 1,000,000 e8s and rejects an unauthorized caller.

The IC target uses ICCall for ambiguous and late delivery, ICRules for local commitment, ICRCLedger for fee-burning transfers and Rechain for the three treasury, meter and notification reducers. `FuelSafety` checks both ledger histories, reserved and external amounts, customer isolation, the outstanding key, journal replay, meter and lifetime totals. It independently computes confirmed keys from delivered callbacks. Fixture cycle results are 11 and 17 so a duplicated or missing credit changes the expected total of 28.

## Reproduce

From the workspace root use Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The default JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another copy of that JAR. Choose a fresh directory.

```sh
python3 verification/fuel/check.py /tmp/fuel-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic --standard icrc` with [Fuel.cfg](Fuel.cfg). It checks pinned SDK modules, validates each trace against its TLC log and compares the results with the [reviewed summary](summary.json). The graph contains 5,472 distinct states. All 19 witnesses must be reachable and each of 26 deliberate faults must violate `FuelSafety` after initialization.

| Inspect in the fresh output directory | Evidence |
|---|---|
| `none/NeverOpen.log`, `none/NeverPaidUnknown.log` | Both kinds of ambiguous delivery block both kinds of spend. |
| `none/NeverLate.log`, `none/NeverProved.log` | A late transfer and positive reconciliation are separate decisions. |
| `none/NeverDouble.log`, `none/NeverIndependent.log` | Retry after a lost notification, two delayed replies and two independent block-zero mints. |
| `ledger/Safety.log`, `erase/Safety.log` | Accepting another ledger’s receipt or clearing a later pending key violates the invariant. |

## Bounds

There are at most two gross spends, one per ledger. The second route opens only after the first mint is confirmed. Each route permits an initial loss or processing response followed by up to two delayed successful replies, or an initial terminal refusal. Notification order is nondeterministic. The model assumes pinned peers, an authenticated receipt reader, stable journal replay and an idempotent minting service for a given ledger and block. It does not certify external history, guarantee eventual delivery or model cycles pricing, real CMC calls, cooldowns, period rollover, alert timers, automatic treasury purchases, upgrades or operator remediation after a terminal refusal. No live funding permission is implied.
