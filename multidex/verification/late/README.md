# R-08 • Delayed placement and an older order read

[Late.tla](Late.tla) joins the [R-08 recovery steps](../../MULTIDEX.md#recovery-tests-for-the-port) in one bounded IC model. The [session model](../session/README.md) separately covers order review and identity changes. The [cancellation model](../cancel/README.md) covers a partial fill, competing funding and cancellation records, a later fill and review generations.

## Ordered scenario

Alice confirms a non-crossing bid for 2 ckSOL at 10 ckUSDC each under key 7. She has 25 ckUSDC. The fixture fixes one installation, one market and one immutable request. The quote amounts use six decimal places.

1. Save the original request and submit once. Read the owner’s key while the placement is still waiting for execution. The empty result leaves the request visible and unresolved.
2. Commit placement and lose its response. The open order holds 20.02 ckUSDC and leaves 4.98 ckUSDC free. Read that receipt, then capture another open-order response and delay its delivery.
3. Explicitly cancel. The actor closes the order and releases the hold once. The cancellation response disappears. Keep the unconfirmed warning until a current status read resolves the order.
4. Read the cancellation and then deliver the earlier open result. Keep the key and final cancellation, with 25 ckUSDC free and zero held. Neither status read sends another instruction.

The [runner](check.py) validates ordered action sequences in the raw TLC traces for three witnesses.

| Witness | Session boundary |
|---|---|
| `NeverSame` | Alice stays signed in throughout. |
| `NeverAcross` | After the cancellation response disappears, the desk switches to a second test principal, then back to Alice. Alice reads the final result before the earlier poll arrives. |
| `NeverAgain` | The desk switches back to Alice before placing the order. The entire sequence runs in the new session. |

A separate witness delivers an earlier open response immediately after Alice returns, before her first fresh read. The new session has no revision history yet. Comparing the session epoch protects this case. Within one session the model rejects lower receipt revisions. The [local desk](../../exchange/client/desk.js) uses a request serial to discard superseded reads and changes the active test principal locally.

## Reproduce

Use Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The default local JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another local copy of that JAR. Run from the workspace root with a fresh output directory.

```sh
python3 verification/late/check.py /tmp/late-evidence
```

The runner invokes `cdk-rsx model check --target ic` with [Late.cfg](Late.cfg). It checks SDK module hashes, full graph completion, 11 reachability witnesses and 14 deliberate faults. Each fault must produce a noninitial counterexample to `LateSafety`. Inspect `none/NeverAcross.log`, `revision/Safety.log` and `aba/Safety.log` in the output directory. Once a reviewed summary is present alongside the runner, add `--check` with another fresh output directory to compare the results.

## Scope

ICIngress separates message receipt, execution and forgotten reply data. ICRules and Rechain commit the receipt and wallet together. The model uses one placement, one cancellation, a single delayed lookup captured before cancellation, and at most one round trip from Alice through a second local principal and back. Revisions 0, 1 and 2 represent the logical states absent, open and cancelled. These numbers exist only in the model. The local API has no per-receipt revision field.

This is a design check. It assumes correct owner authentication, intact saved terms and authoritative snapshots. Session changes clear the private display cache. The model excludes browser rendering, executable image identity, concurrent tabs, partial fills, market changes, upgrades, ledger transfers and any guarantee that messages eventually arrive.
