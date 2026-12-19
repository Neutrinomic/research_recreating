# Fresh pool regression tests for build 14

[The runner](regression.py) selects all 28 fresh `c13-` entries in
[the previous campaign](../../../evidence/transactions13.json). These are
the 22 ordinary cases, five additional liquidity cases and the renewal
pressure case in [the C13 verifier](../../../tools/verify_transactions.py).
Each gets a fresh local PocketIC installation of candidate14.

| SHA-256 | Value |
| --- | --- |
| C14 manifest | `98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a` |
| C14 installed Wasm | `ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369` |
| PocketIC | `9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4` |

## Check the retained run

From the shared workspace root, run the following command. The verifier
uses local files only. It starts no simulator and makes no ledger calls.

```sh
cd rangeswap/services/owner-activity/regression
python3 -I -B verify.py
```

The [verifier](verify.py) checks the [receipt](evidence.json) against the
28 reports and logs under `target/current/`. It verifies both fresh
manifests, all 19 outputs of each release, the C13 report and scenario
hashes, the copied scripts, Node dependencies and fixture images. It also
compares the logs for the five liquidity workloads and the renewal prefix
against the C13 logs. Only timing and resource metrics are excluded from
the liquidity comparisons. Eight in-memory changes to a valid receipt
must each be rejected.

## Run again

Use the reviewed checkout at its original path with the two artifact trees,
C13 evidence and logs, the local ledger and cycle probe, and the locked
`test/node_modules` already present. The runner checks the installed Node
24.22.3, RSX CLI 0.1.5 and PocketIC binaries. Review the [pinned script
list](inputs.json) and runner before invoking them. From this folder, use
a different lowercase name for each run.

```sh
python3 -I -B regression.py run replay
python3 -I -B verify.py replay
```

Up to three cases run concurrently. All 50 JavaScript files are copied
byte-for-byte, with both Wasm fixtures and the locked test dependencies,
into `target/<name>/fixture`. This keeps the refund test's local journals
inside the run. Only the renewal case sets
`RANGESWAP_CONTINUED_ROWS=32767`. No optional external ledger is enabled.
Paths, temporary journal names and measurements vary by run, so report
and log hashes are specific to that run.

These are local fresh-install regressions using fixture ledgers. They
exercise the existing pool clients. The C13 to C14 upgrade, the new
owner activity query, production ledger behavior and throughput require
separate evidence.
