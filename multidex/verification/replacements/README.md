# Review replacement evidence locally

The [customer contract](API.md) describes the two outcomes. The first durable replacement index is in root v12 and venue v10. [Earlier characterization](../replacement/README.md) applies to root v11. Keep that evidence because the migration cannot supply missing refusal terms.

## Recheck the retained installation

Run from the workspace root with the pinned [local tools](../../exchange/README.md) and original checkout available. These commands do not install canisters.

```bash
export CARGO_NET_OFFLINE=true
python3 -B verification/replacements/review.py --current
python3 -B verification/replacements/rule.py --check results/replacements-rule.json
python3 -B verification/replacements/replace_rollback.py --check results/replacements-replace-traps.json
python3 -B verification/replacementwake/check.py --check
python3 -B coverage/check.py
```

The [offline reviewer](review.py) checks the source archive, manifest, generated files, simulator and individual test receipts against the retained release digest. Omit `--current` to inspect a historical report after the working tree moves on. A digest records integrity within this checkout. It cannot certify who approved a build.

## Run fresh checks

Use PocketIC, the local ledger fixtures and Chromium only. Use the existing CLI version from [the application lockfile](../../exchange/Cargo.lock). Set `TLC_JAR`, `POCKET_IC_BIN` and `CHROMIUM_PATH` to local tools.

```bash
export CARGO_NET_OFFLINE=true
bash verification/replacementic/rehearse.sh
(cd exchange && cargo test --locked --lib)
bash exchange/check.sh artifacts/replacements/exchange.manifest.json
bash verification/paths.sh artifacts/replacements/exchange.manifest.json
bash verification/pools/recovery-quota.sh artifacts/replacements/exchange.manifest.json
```

Each scenario writes into a fresh directory under `exchange/target`. New hashes can differ with timestamps, request keys and output paths. For a new local candidate, keep new reports separate from the retained archive. The instrumented checks are disposable builds. The [rule exercise](rule.py) uses a separate compiler-matched pair for the changed tick. Its direct cross-path controls must fail installation and retain the prior obligations. Its ordinary release control must upgrade twice.

## Scope of the checks

* [Recovery after restart](../replace-browser.mjs) verifies two lost replies using saved browser state and the original owner. It does not cover recovery after storage loss or a change of identity provider.
* [Rechain and ICP](../replacementic/README.md) check finite schedules. [Timing obligations](../replacementwake/README.md) assume a working timer registration. Neither establishes unconditional correspondence to the Wasm.
* [The cost comparison](prior.py) checks the entire retained approval sequence and includes any following timer work. Use that comparison for the scoped optimization. Use the separate workload report for message batches. Local results do not give a subnet capacity guarantee.
* [The journey register](../../PARITY.md) records work still required for the rest of the exchange. Its strict gate must continue to fail until every case has supporting evidence.
