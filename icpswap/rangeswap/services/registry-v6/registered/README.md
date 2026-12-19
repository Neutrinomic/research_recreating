# Registered C14 ledger scenarios on registry V6

These are local PocketIC fresh installs. V6 provisions C14 in eight chunks
and activates the pool at the signed price. The creation fee uses the local
fixture ledger. The swap cases use the cached ICRC ledger releases dated
2026-03-09 and 2026-02-02 with ICRC-2 enabled and small archive batches.
The route case pairs the March release with the fixture ledger.

| Case | What it checks |
| --- | --- |
| `official` | Empty vaults, one-sided LP funding, staging, allowance changes, a partial swap and refund, supply conservation, archived transfers and a blocked withdrawal |
| `receipts` | A real committed pull with a missed callback, archive lookup, 22 invalid inputs, persisted recovery after disconnection and idempotent reconciliation |
| `history` | Private export of eight completed transactions, matching nine paid legs against ledger history, rejection of a wrong acknowledgement and replay of the correct one |
| `owner` | Owner isolation, cursor invalidation, the 100-unit credit after recovery and an independent 198-unit hold still visible after export acknowledgement |
| `route` | Switching from staging to an approved pull, reconnecting after a dropped admission reply and retaining an unrelated 70-unit reservation |

The scenarios overlap. The receipt and history checks start with the same
official-ledger setup. The owner check extends the history case. Withdrawal
7 remains unresolved by design. A block for an earlier withdrawal with the
same amount and destination cannot settle it.

## Reproduce in the prepared workspace

Run from `rangeswap/` with the existing pinned tools, SDK, V5 artifacts,
V6 stage receipts, C14 build, local ledger files and archived V5 runs.
The default verifier reads files only. The additional run uses fresh
PocketIC instances in separate loopback-only network namespaces. No package
installation, release download or deployed canister is involved.

```sh
python3 -I -B services/registry-v6/registered/verify.py --verify
python3 -I -B services/registry-v6/registered/verify.py --run
```

For the first capture in a prepared workspace without a V6 ledger evidence
file, run `--prepare`, inspect the six local adapters, then use `--capture`.
It creates two independent runs and writes `evidence.json` once. The combined
summary includes the report and log digests, observed values and input pins.
The full logs, reports, adapters and wallet checkpoints stay under
`target/registered14v6/` at the application root. The two retained directory
names appear in `evidence.json`. Additional runs always use new directories.

## What the verifier trusts

The runner checks the archived V5 scenarios, the owner reader, local SDK
trees, executables, C14 artifact, V6 manifest and stage receipts before use.
Each run also repeats `stage.py --verify-only`. The only source changes in the
six copies are the registry Wasm digest in `official.mjs`, `provisioned.mjs`
and `route.mjs`. The C14, ledger and archive pins stay intact.

The verifier compares full structured reports with their pinned V5
counterparts after accounting for the new scenario and artifact identities.
It checks the complete logs after substituting the V6 digest and output
path and normalizing the timestamps on PocketIC archive creation messages.
It also tests eight altered copies of the owner evidence in memory.

These scenarios cover fresh registry installations. They do not measure
mainnet capacity or costs, establish production readiness, exercise the new
manager query directly or replace populated registry upgrade tests.
