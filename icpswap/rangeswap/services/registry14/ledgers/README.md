# Official ledger checks for pool Build 14 and registry V5

The seven scenarios use fresh local PocketIC instances. The registry admits a
prepared pool with `queue_pool` or uploads the pool in eight chunks and installs
it with `provision`. Both paths start with empty pool inventory and vaults.
The DFINITY ICRC ledger Wasm releases are 2026-03-09 and 2026-02-02.
The release checksums, ledger interfaces and archive hashes are pinned.
The creation fee uses a local fixture ledger. The route test also uses this
fixture as the second token to force a payment fault.

| Scenario | Queued pool ticks | Provisioned pool ticks | What the scenario asserts |
| --- | ---: | ---: | --- |
| `official` | 225 | 291 | Stage tokens, pull by allowance, fund liquidity with 2,996 units and withdraw to a subaccount. Of a 4,000-unit swap, 3,015 are used. The output is 2,992 net and the refund is 983 net. An unrelated receipt leaves 198 reserved. |
| `receipts` | 284 | 350 | Recover a timed-out funding callback from archived block 5 using a saved checkpoint and the certified ICRC-3 chain. Credit 100 once. Reject replay, a different caller and a wrong block. |
| `route` | 101 | 165 | Switch from staged funding to an approved pull. Recover a dropped admission reply without resubmitting. The owner receives credits of 98 and 100 and preserves the other token's 70-unit reservation. |
| `history` | — | 366 | Compare nine paid legs against unique certified blocks. A late settlement appears at sequence 8 for transaction 9. Reject a changed acknowledgement, accept the exact eight rows twice and preserve balances and the held withdrawal. |

The counts are RSX submitted ticks. They describe the recorded scenarios and
do not establish capacity. Receipt scenarios check 22 bad client inputs before
submitting any recovery update. The evidence verifier separately rejects 58
changes to captured reports and logs, including substitution of the seven
successful Build 13 and V4 logs.

## Recheck the archive

Run these commands from the `rangeswap` directory in the same archived
workspace. They use the existing artifacts, scripts and local dependencies.
The default check reads the capture without starting PocketIC.

```sh
python3 -I -B services/registry14/ledgers/verify.py
python3 -I -B services/registry14/ledgers/verify.py --json | cmp - services/registry14/ledgers/evidence.json
```

For another local pass, use the same host binaries and the same absolute paths
as the original run. The verifier checks the hashes of Node, the RSX CLI and
PocketIC before execution. It saves fresh results in a new directory under
`target/registered14v5` and compares each RSX report byte for byte with the
original. PocketIC log times vary, so each log is checked by its events.

```sh
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
python3 -I -B services/registry14/ledgers/verify.py --run
```

The original capture used `--prepare`, source inspection, then `--capture`.
Preparation derives the adapters from the archived Build 13 and V4 scenarios
by changing only build paths and pinned hashes. Capture requires unused output
paths and runs each test twice. The direct and provisioned reports live under
`target/registered14v5/final/target` and
`target/registered14v5/final-managed/target`, each with a `repeat` subdirectory.
Keep these directories and the earlier release archives. The summary alone
cannot reproduce a deleted build or its original reports.

These tests use local subnet keys, a local signer adapter and test balances.
They cover fresh installation and ledger interoperability. They do not prove
a populated-state upgrade, public subnet delegation, production capacity,
or the new owner activity query.
