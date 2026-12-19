# A lost cancellation on the continuous book

[Cancel.tla](Cancel.tla) checks [J-09](../../MULTIDEX.md#26-journey-acceptance-checks-for-rsx) using the [fully reserved continuous book](../../MULTIDEX.md#c4-trade-and-cancel). The [departure model](../../multidex/proof/departure/README.md) separately covers staged orders, timing and offline fills. The [two-tab model](../tabs/README.md) covers admission to the shared spending slot. This check focuses on recovery when cancellations and an unrelated funding request overlap.

## One spending claim and independent cancellation markers

Alice starts with a pending funding request and an unresolved cancellation for order 32. She may cancel order 31 without waiting for either result. The funding key is deliberately 31 too. Another customer and another installation each hold a cancellation marker with that same key and generation.

Each storage mutation reads and updates the current set under one account lock. A marker identifies the installation, principal, operation kind, request key and review generation. Acknowledgment removes only an exact match. A fresh spend must wait for the account’s spending claim and **all** its cancellation markers to clear. Foreign markers never block it.

| Event | Decision checked |
|---|---|
| Decline or fail to save the confirmation | Do not send. Keep existing claims and markers. |
| Confirm cancellation | Save its marker before sending. Keep the order row visible with “Cancellation unconfirmed” and “Check status” until an authoritative terminal result arrives. |
| Check after a lost reply or before a saved command was sent | Read status without dispatching. An open order, missing row or another order’s closed row cannot clear the marker. |
| The order is still open | A fresh explicit confirmation may replace that order’s marker with the next generation. The original request might still execute. Neither a delayed reply nor a delayed status from the old generation may clear the new marker. |
| Cancellation or a later fill wins | Display the actual outcome, release the hold once and remove only that cancellation marker. A delayed open snapshot cannot reverse the result. |

## Fixed financial example

Alice’s two-SOL bid at 101 has already filled one SOL at 100. She started with 250 quote units and paid a 0.10 taker fee. The one live lot retains a 101.101 hold. The model uses six-decimal quote atoms and whole SOL lots.

| Receipt | Filled SOL | Cancelled SOL | Total buyer fee | Free quote | Held quote |
|---|---:|---:|---:|---:|---:|
| Partial | 1 | 0 | 0.100000 | 48.799000 | 101.101000 |
| Cancellation wins | 1 | 1 | 0.100000 | 149.900000 | 0 |
| Resting fill wins at 101 | 2 | 0 | 0.150500 | 48.849500 | 0 |

ICIngress models an accepted command whose response can be forgotten. ICRules and Rechain commit the order and wallet together. The first terminal action wins. A second cancellation cannot release the hold again. `CancelSafety` checks the exact durable set against a separate account of outstanding obligations, the warning and final view, dispatch counts, balances, fees and journal replay.

## Reproduce

From the workspace root use Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The default local JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another copy of that JAR. Choose a fresh directory.

```sh
python3 verification/cancel/check.py /tmp/cancel-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [Cancel.cfg](Cancel.cfg). It verifies the SDK modules, checks each trace against the raw TLC output and compares the results with the [reviewed summary](summary.json). The graph has 8,469 distinct states. All 20 witnesses must be reachable and each of 20 deliberate faults must violate `CancelSafety` after initialization.

Useful traces under the fresh output directory include `none/NeverCancelled.log` and `none/NeverFilled.log` for the two lost replies, `none/NeverOldStatus.log` for an earlier tab’s stale response and `none/NeverOnce.log` for two confirmed requests with only one economic effect. In `generation/Safety.log`, matching by key alone lets the old reply erase the newer marker.

## Bounds

One active installation and account, one funding claim, a second cancellation awaiting acknowledgment, one delayed status read at a time and two reviewed generations are modeled. A second account and installation provide isolation checks. The model assumes serialized storage mutations, intact records after successful writes and accurate authenticated actor responses. It treats the other funding decision as external. A new spend reaches admission only. Browser locking, persistent storage, user authentication, rendering, recovery deadlines, external transfers and eventual delivery require separate tests. The [installed cancellation exercise](../cancel-reply.mjs) checks the desk and exchange together.
