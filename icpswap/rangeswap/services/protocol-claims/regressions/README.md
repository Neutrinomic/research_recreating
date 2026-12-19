# C15 and V7 fresh-install checks

All five [local PocketIC runs](run-pemqdq8d/summary.json) passed on the pinned fresh C15 pool, V7 registry and two local ICRC fixtures. The last three runs installed the V5 fee receiver as the primary service.

| Scenario | Observed behavior |
|---|---|
| [Mixed activity](run-pemqdq8d/mixed.log) | 47 admissions, 46 rows for one owner. Sparse paging, fee holds, lost replies, receipt recovery and post-retirement LP exit passed. |
| [Manager controls](run-pemqdq8d/manager.log) | Six two-pool batches produced 30 batch events at revision 79. Treasury results were paid, refused and paid. |
| [Protocol](run-pemqdq8d/protocol.log) | A timed collection debited 11 and delivered 9 after the fee. |
| [Discovery](run-pemqdq8d/registry.log) | A retired route stopped authorizing funding before the next refresh. |
| [Receiver recovery](run-pemqdq8d/rehearse.json) | Nine commands covered staged funds, lost replies, allowance cleanup, refusal and governance payout. |

Inspect [run.py](run.py) and the [pinned scenarios](pins.sha256) before running from this directory on the prepared host.

```sh
sha256sum --strict --quiet --check evidence.sha256
sha256sum --strict --quiet --check pins.sha256
python3 -IB run.py
```

Each invocation creates a new `run-*` directory. Compare its `summary.json` with the saved run. Each scenario runs in a private network namespace with a read-only workspace except for the new output directory. The manager scenario has one C14 digest assertion. Its [private copy](run-pemqdq8d/manager-c15.mjs) substitutes only the C15 digest. The RSX report records the original path inside the namespace and the copy's digest. Host sources and role checks are unchanged.

These are fresh installations. They do not establish upgrade safety, mainnet capacity or production readiness.
