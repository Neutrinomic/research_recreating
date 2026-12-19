# Candidate 12 and the final strict V3 registry

These tests install the [plain C12 pool](../../../target/candidate12/rangeswap.manifest.json), [final strict V3 registry](../../../target/reg12-strict/final/build/registry.manifest.json) and pinned DFINITY ledger modules on local PocketIC. The [binding record](../../../evidence/registered12v3.json) identifies each scenario, report, log, Wasm, manifest and reviewed input. The [previous V2 evidence](../../../evidence/registered12.json) remains independently verifiable. The only scenario changes are the registry directory and the two registry hashes.

| Test | Locally verified outcome |
|---|---|
| [J3 and J8](official.mjs) · [report](target/official.json) · [log](target/official.log) | The registry admits the empty pool through a paid ticket. Both vaults start with zero. The maker supplies 2,996 atoms through a staged deposit. The trader funds through staging and allowance, then receives 2,992 output atoms and a 983-atom refund on a partial swap. An unrelated archived payment leaves a separate 198 reserved. |
| [J18](receipts.mjs) · [report](target/receipts.json) · [log](target/receipts.log) | After the same pool setup and swap, a ledger transfer commits before its reply times out. The wallet verifies the certificate and archive chain. Block 5 credits 100 once after a simulated disconnect. Replay has no effect. All 22 deliberate error cases were rejected. |
| [J3 route change](route.mjs) · [report](target/route.json) · [log](target/route.log) | Staging credits 98 and the allowance pull credits 100. A dropped admission response resolves without resubmission. An independent 70-atom withdrawal remains reserved on the fixture token. |

The primary RSX artifact is the pool for the first two scenarios and the registry for the third. The tests verify the other module's installed hash and log the joined identities. A [fresh repeat](target/repeat-su1izkzo/bindings.json) produced identical scenario and report digests and the same submitted tick counts of 225, 284 and 101. The [nine evidence controls](target/controls.log) include substituting a V2 primary artifact and a V2 secondary peer log. Both substitutions fail verification.

## Recheck locally

From the RangeSwap application directory, the first two commands only read existing evidence or exercise altered copies in memory. The final command runs all three local tests in a fresh output directory. It uses the same [local prerequisites](../registered12/README.md) as the previous tests and does not download any packages or modules.

```sh
python3 -I -B tools/registered_ledgers12v3.py
python3 -I -B services/receipts/registered12v3/controls.py
python3 -I -B tools/registered_ledgers12v3.py --run
```

The [official ledger pins](../../../test/official/release.mjs) cover the March and February DFINITY releases. The creation fee uses the local fixture ledger. The route test pairs the March release with that fixture. The three tests cover fresh installation on one local subnet. They do not test a V2 to V3 upgrade, public IC delegation, sustained load, live key custody or guaranteed resolution of all uncertain transfers.
