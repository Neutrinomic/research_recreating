# Two tabs competing for one account

[Tabs.tla](Tabs.tla) checks the proposed same-origin protocol for [S-01](../../SAFETY_AND_FAIRNESS.md#5-evidence-before-opening-a-contest). The [single-tab model](../session/README.md) separately covers navigation, startup and reload. Here Alice has already reviewed two independent actions against an empty pending slot. One tab shows SOL and proposes a deposit under key 31. The other shows BTC and proposes a five-unit order under key 32. Bob already has his own pending key 31.

## What must hold

1. **Save before send.** Both tabs use the same Web Lock for this installation and principal across markets. Acquire the lock, reread the durable slot and persist the exact original request only if empty. Release the lock before the bridge call. A failed save grants no authority. The other tab can acquire the lock while the first call is still pending. It must refuse its competing confirmation.
2. **Preserve authority through an account switch.** Either tab can switch to Bob while the deposit approval is delayed. Only Alice’s saved command authorizes the bridge. Bob’s balance and pending record stay intact. Returning as Alice creates a new login epoch. A response bound to her previous epoch cannot publish success.
3. **Keep the ledger and exchange distinct.** The deposit begins with 100 wallet units and 50 existing exchange units. An ICRC-2 approval pays one unit and grants exactly 21 to the venue’s subaccount for key 31. A lost approval reply leaves the grant and a prepared receipt. A confirmed transfer-from credits 20 to the venue and burns one more fee. Alice then has 78 externally. Only posting that payment raises her exchange balance to 70. If the order wins instead, her existing 50 splits into 45 free and five held, with no ledger operation.
4. **Recover without resending.** A lost final reply leaves the original record pending. Either tab signed in as Alice can read her receipt without another command or approval. Bob’s lookup selects his own record. A valid final acknowledgment compares the full pending record and clears it atomically under the same lock. It leaves the tab’s selected market unchanged. A delayed status for key 31 cannot erase a newly saved key 33.

The IC target uses ICRules for local commit, ICIngress for the distinction between an available and forgotten response, Rechain for the venue receipt and wallet, and ICRCLedger for approval and transfer-from. `TabsSafety` checks the saved and sent terms, single winner, scoped acknowledgment, book selection, both wallet balances, allowance, ledger history and replayed venue history.

## Reproduce

From the workspace root with Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR, choose a fresh directory. The default JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another copy of that JAR.

```sh
python3 verification/tabs/check.py /tmp/tabs-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic --standard icrc` with [Tabs.cfg](Tabs.cfg). It checks the CLI, JAR and SDK module identities, verifies each TLC trace against the runner output and compares the results with the [reviewed summary](summary.json). The graph has 1,090 distinct states, 16 named witnesses and 18 deliberate faults. Each fault must violate `TabsSafety` after initialization.

| Inspect in the output directory | Evidence |
|---|---|
| `none/NeverPullFirst.log`, `none/NeverOrderFirst.log` | Each tab can win. The rival is blocked. |
| `none/NeverSender.log`, `none/NeverPeer.log` | An account change in either tab leaves the grant scoped to Alice. |
| `none/NeverLostApproval.log`, `none/NeverRecover.log` | Approval uncertainty and recovery of a completed deposit are different states. |
| `none/NeverOldStatus.log` | One tab captures a terminal status. The other acknowledges it, saves a new consent and keeps it when the older status arrives. |
| `cached/Safety.log`, `stale/Safety.log` | Reusing an earlier empty read admits both reviews. Clearing by an old result without comparing the current record loses the new key. |

## Bounds

The model assumes cooperating tabs, one browser profile, one origin, one installation, an exclusive per-account Web Lock and reliable storage after a successful write. Acknowledgment and the later fresh consent each use one atomic storage action. The initial contenders have separate lock acquisition and save steps. Both attempts finish before the first approval or order completes. One tab can switch to Bob and back during the modeled journey. One terminal status can be delayed. The later key reaches persistence only.

The ICRC fixture uses one fee-burning ledger, fixed dates within the grant window and a successful transfer after a known approval. The model omits revocation, expired grants, ledger rejection, matching, crashes inside a storage operation, storage deletion, multiple origins and eventual delivery. It checks a bounded protocol design. Actual browser lock behavior, account authentication and access to local storage need independent testing. The disposable test identities provide no security boundary against a user controlling the same browser profile.
