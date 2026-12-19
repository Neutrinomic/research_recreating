# J5 and J22 returns on C14 and registry V5

Two independent runs of five fresh-install scenarios passed in local PocketIC. Each used the unseeded C14 pool and the same ledger fixtures. The replacement scenario admitted two C14 pools through the installed V5 registry. The other four scenarios simulate the authorized registry principal.

## Offline verification

From this folder with Python 3.11 or newer, run the following in the prepared workspace.

```bash
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B test_verify.py
```

The first command checks the preserved reports, logs, manifest and Wasm pins, every listed artifact output, the prior test inputs, and the complete replacement driver. It requires the original absolute artifact paths. The two report digests cover all twelve files in each saved folder. The verifier reads the recorded archive result and does not install code. The second command checks seven deliberately altered copies of the evidence, including swapped blocks, a wrong net amount and incorrect artifact hashes.

## Rerun the installations

```bash
bash run.sh
```

Use the reviewed local cdk-rsx 0.1.5, PocketIC executable and libraries, Node 24, and installed packages under `test` and `services/registry/test`. Keep the pinned build directories, fixture ledger, cached DFINITY 2026-03-09 release, owner-activity build logs and prior test inputs in place. The script runs offline, prints a fresh directory under `target` and compares its results against both saved runs. It leaves the saved reports untouched.

The recorded C14 build path now contains its C13 predecessor. A current-source `cdk-rsx verify` for C14 therefore fails on `src/book/mod.rs`. The rerun checks the exact archived sources, generated Wire clients, policies and original CLI verification records through the reviewed owner-activity archive verifier. It runs `cdk-rsx verify` directly for V5. All five `cdk-rsx test` calls use the original manifests. Both manifest feature lists are empty.

## Comparison with C13 and V4

All five top-level scenario digests match the previous suite, including its import wrapper. Recovery and consent keep the prior activation adapter. The replacement driver differs in exactly four substitutions, covering the pool directory, both Wasm hashes and the V5 log label. The verifier reconstructs that file byte for byte from the pinned prior source. No assertions changed.

The retired ID kept a funded creditor. After the same pair was registered on a new ID, both received staged transfers for the same owner. The new ID needed separate trust for the foreign ledger. Each pool lost a reply on each ledger and rejected the corresponding receipt from the other ID. Reconciliation and repeated requests caused no second payment. The amounts and block positions matched the prior runs.

| Asset | Retired block | Fresh block | Net of 100 atoms |
| --- | ---: | ---: | ---: |
| Pair 0 | 5 | 6 | 97 |
| Pair 1 | 14 | 15 | 98 |
| Trusted foreign | 3 | 4 | 96 |

Checks also covered creditor and vault isolation, other-owner staging, fee burns, dust below the return threshold, refusal, replay, quota and pause rules, ICRC-21 previews, and local DFINITY ledger and archive receipt reads. The replacement fault injection uses the fixture ledgers. These bounded histories leave production configuration, upgrade continuity, capacity, and authorization to decommission the retired pool open.
