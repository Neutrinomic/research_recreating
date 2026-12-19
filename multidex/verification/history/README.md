# Private account history on local ICP

[HistorySafety](History.tla) checks the private receipt portion of [account history](../../MULTIDEX.md#market-and-account-history) on one bounded installation. The claim is that a completed export belongs to the requesting account and contains one consistent revision of the venue's committed financial data. A failed page or a changed account cannot publish a partial export.

## How a withdrawal can move behind the cursor

Alice has 5 ckUSDC free, a separate 101.101 ckUSDC order hold and a completed withdrawal at key 2. That withdrawal was paid at ledger block zero. She also has retired withdrawals at keys 4 and 9. Bo has a different receipt at key 4. The model reduces a 64-row page to one row so that the first retired cursor is exactly 4.

| Turn | Effect on Alice’s history |
|---|---|
| First query at revision 17 | Capture the wallet, order, fills, active receipt 2 and retired receipt 4. Page 9 remains. |
| New withdrawal commits | Move key 2 into retired history, create key 7 and lock 1 ckUSDC including the fee. The new revision is 18. The inserted key 2 sorts before cursor 4. |
| Request more rows at revision 17 | Reject with code 10 and discard the partial result. Checking only that later rows have increasing keys would miss the insertion. |
| A new user-requested export | At revision 18 the active receipt is 7. The complete retired sequence is 2, 4, 9. Block zero remains visible. |

A trapped update leaves the earlier image intact. Losing an update response after commit leaves the new image intact. A change **after** the final page may make a complete export old. The export keeps its original revision and time. No claim is made about the latest state at download.

## Checked boundaries

- [Account queries](../../exchange/src/spot/query/account.rs) project the caller's data in one query and continue with retired rows only. A nonmember sees revision zero and receives code 2 for a continuation. A member can see the global venue revision, including changes by other users. A stale revision takes precedence over an invalid cursor. A zero or unknown key fails at the current revision. An owner’s last retired key yields a successful empty suffix.
- [The desk reader](../../exchange/test/snapshots.mjs) follows the continuation flag. A promised page must be nonempty and must match owner, revision, response code, exclusive cursor, page bound and terminal withdrawal requirements. A retired key cannot appear in the active set. The model uses a lookahead of one row beyond its page size.
- The first query uses one actor clock. An order can reach its deadline without a journal write. Expiry disables matching while the hold can remain until cleanup. A continuation must preserve the initial order state and timestamp. Workflow posting hints, retry eligibility and external ledger balances are outside the journal guarantee.
- The export is scoped to the installation, account and request generation. Delivery after logout, an account switch, a switch back to Alice or installation replacement must be discarded. The cleared state models removal of the local view. A file already saved by a customer remains under their control.
- The [installed page scenario](../account-pages.mjs) exercises the real capacity and customer keys. Global fill numbers can have gaps for one account. The model carries two example fills as opaque data. It does not derive trade economics.

## Reproduce

From the repository root use the matched CDK RSX 0.1.5 CLI and pinned TLA+ tools 1.7.4 JAR. The default JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an absolute path for another copy of that JAR. The output directory must be new.

```sh
python3 verification/history/check.py /tmp/mdx-history-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [History.cfg](History.cfg). It checks loaded module hashes, the raw TLC completion record and witness and fault traces, then compares with the [reviewed summary](summary.json). The bounded run checked 501 distinct states, 31 reachable witnesses and 25 deliberate faults. Each fault must violate `HistorySafety` after initialization.

| Raw output | What to inspect |
|---|---|
| `none/NeverMoved.log`, `none/NeverRotated.log` | Rejected continuation across a committed write and the later complete result |
| `none/NeverAged.log`, `retime/Safety.log` | First-query time retained across an expiry and the counterexample for recomputing it |
| `none/NeverBack.log`, `generation/Safety.log` | Returning to the original identity cannot revive an earlier read |
| `none/NeverTail.log`, `none/NeverEmpty.log` | Valid empty suffix versus an empty page after more rows were promised |

## Model limits

ICQuery selects one ordinary-query image per turn. ICClock advances independently. ICIngress, ICRules and Rechain model a competing update, rollback, response loss and replay. The model assumes correct caller authentication, one intact journal, monotonic revisions across the selected installation and honest page completeness. It samples a small set of malformed pages. It cannot establish certified history, detect every omission by a dishonest source or guarantee completion during repeated writes. The single tested rotation and one clock boundary do not prove general implementation correspondence. The reference H-01 journey also requires pending margin fills and unavailable archive segments. Those records are outside this spot exchange check.
