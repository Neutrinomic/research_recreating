# Desk sessions and interrupted orders

[Session.tla](Session.tla) checks the [journey requirements](../../MULTIDEX.md#26-journey-acceptance-checks-for-rsx) and [loss of the tab around Confirm](../../MULTIDEX.md#27-player-safety-across-interrupted-journeys). It follows one memory-only session from a signed-out market link to a recovered order. The reference frontend [clears inputs on market changes](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/frontend/src/main.js#L11110-L11135), [clears private caches on logout](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/frontend/src/main.js#L2335-L2363) and [labels simulated startup data](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/frontend/src/demo-mode.js#L50-L90). The model also checks the proposed durable consent and reply recovery rules.

## Decisions checked

| Journey | What the operator should observe | Example TLC witnesses |
|---|---|---|
| J-01 • Navigate while signed out | Open SOL, edit, switch to BTC, edit again and go Back. Both transitions clear price and size. An earlier SOL response cannot replace the returned market's newer quote. Account prompts for sign-in. | `NeverBack`, `NeverEdit` |
| J-03 • Change identity | Reload clears the profile, balance, history, messages, review and ticket. Bob sees his own profile. A delayed Alice response is ignored even when Alice returns with the same market and request number. | `NeverForeign`, `NeverCleared`, `NeverABA` |
| J-07 • Lose connectivity | Label simulated or unavailable startup data, block sign-in and sending, and retry public startup. A trade can commit during an outage. On reconnect, check the original receipt without another send. | `NeverDemo`, `NeverStartup`, `NeverReconnect`, `NeverReboot` |
| J-08 • Refresh while editing and press Enter twice | Refresh depth without changing the typed price, size, focus or caret. Reject an outdated review and an unsuccessful durable write. A second Enter cannot send again. Offer another key for a new review only after acknowledgment. | `NeverSerial`, `NeverStale`, `NeverStorage`, `NeverOnce`, `NeverDistinct` |
| J-12 • Interrupt consent or delivery | Before confirmation nothing is saved or sent. After saving, a return restores only the owner's unresolved record. An absent receipt stays uncertain. A late reply from an old session cannot settle the displayed result. A new owner-scoped status read can. | `NeverBefore`, `NeverUnsent`, `NeverAway`, `NeverOldReply`, `NeverRecovered` |

The exchange fixture uses the [Consent](../../multidex/proof/consent/README.md) example. Alice reviews two SOL at 101, with a fee-inclusive maximum debit of 202.202 from a simulated balance of 250. The order and its hold share one Rechain dispatch. After commitment, 47.798 stays free. The IC ingress model can forget a reply while the committed history survives. `SessionSafety` checks the exact stored terms, request count, current identity and read serial, receipt source, journal replay, order and wallet fields. A lost response and an empty lookup both preserve uncertainty. The [Desk model](../../exchange/proof/desk/README.md) separately covers review age, wallet outages and payment recovery.

## Reproduce

From the workspace root use Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The default local JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another copy of the same JAR. Choose a fresh directory.

```sh
python3 verification/session/check.py /tmp/session-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [Session.cfg](Session.cfg). It checks the hashes of ICRules, ICIngress and Rechain, validates each TLC trace against the runner output and compares the results with the [reviewed summary](summary.json). The safety graph contains 3,055 distinct states. All 23 named witnesses must be reachable. Each of 24 deliberate faults must produce a noninitial counterexample to `SessionSafety`. For example, `aba` accepts a response from Alice's first login after her return, `terms` substitutes the current ask for her limit, and `auto` sends on return. See `none/NeverReconnect.log` and `aba/Safety.log` under the fresh output directory for complete traces.

## Bounds

The navigation sequence and identity order are fixed. The model varies startup, editing, read completion, invalidation, storage failure, double submission, disconnection, actor execution, response delivery, status reads and reload at the represented checkpoints. It uses two markets, two people, one tab, one delayed public quote, one delayed private read and one authenticated ingress request. A second order can reach review eligibility only. The model assumes trustworthy authentication and status reads plus an intact owner-scoped record after a successful durable write. It supplies no eventual-delivery guarantee. Browser rendering, keyboard and drawer accessibility, simultaneous tabs, storage retention or confidentiality, actual sign-in protocols, external ledger calls, matching and cancellation require separate evidence.
