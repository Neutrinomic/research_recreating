# Civic local assurance

Start with the [repository setup](../README.md#try-it-locally). Run the following commands at the repository root. Every mode starts a fresh PocketIC session with simulated accounts and funds. Commands in one session do not affect another.

| Command | What to try |
| --- | --- |
| `bash civic-assurance/play.sh sale` | Confirm a deposit and inspect sale settlement or refunds. |
| `bash civic-assurance/play.sh members` | Inspect a stake with `mine`, review `rights 1` and vote. |
| `bash civic-assurance/play.sh rewards` | Exercise voting maturity with the local reward rate enabled. |
| `bash civic-assurance/play.sh recovery` | Review interrupted buyer settlement and the original payment. |
| `bash civic-assurance/play.sh withdrawals` | Check whether a delayed withdrawal was paid before retrying. |

Use an interactive terminal. Type `quit` to exit. See the [walkthrough](../civic/examples/README.md) for individual commands. To select a build explicitly, append its manifest after the mode.

```sh
bash civic-assurance/play.sh members civic/target/local/build/civic.manifest.json
```

By default the launcher looks under `civic/target` for `local/build`, then `civic-v12-checks/build`, then `verified12/release`. A missing explicit path or a failed verification stops the session. For older rehearsals, supply the matching manifest and client deliberately.

## Evidence and limits

The [report](../info/index.html) separates historical V11 qualification from the individual V12 observations. The [V12 inventory](overview12/observations.json) identifies 58 installed scenario receipts across multiple runs. A corrected withdrawal trace passed separately. The complete V12 audit is still open. A V5 owner with an unpaid, expired withdrawal could not finish that exit or upgrade through the tested path.

The [coverage rules](coverage.txt) map the [pinned SNS inventory](upstream.json) to related Civic commands. A mapped method alone cannot establish equal behavior. Run `python3 -B civic-assurance/test_check.py` for the inventory checks and `bash civic-assurance/test_play.sh` for the launcher's selection and refusal checks.

### With archived evidence

The directories referenced by [the proof plan](../civic/proof/verification.toml) and the raw run records are local artifacts. A fresh setup builds a demo with a new manifest. The [reconciliation script](overview12/overview.py) needs the archived V12 layout, including the original withdrawal probe log. Run `python3 -B civic-assurance/overview12/overview.py` to compare the retained receipts with the inventory without overwriting it. Check the original manifest and source hashes before replaying a release.

The [blocked-payment rehearsal](qualified12/blocked.sh) also needs the preserved V5 through V11 images. The [member workload](qualified12/members.sh) uses the profiling server and a separately prepared ordinary build. Their output paths must be fresh. See the [V8 record](qualified8/RESULTS.md) for the earlier voting migration.
