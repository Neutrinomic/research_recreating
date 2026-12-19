# Candidate 12 with the strict V2 registry and official ICRC ledgers

The [plain pool](../../../target/candidate12/rangeswap.manifest.json), [strict V2 registry](../../../target/reg11-strict/release/build/registry.manifest.json) and pinned DFINITY ledger modules ran together in local PocketIC. Each test starts from a fresh installation. The registry admits the pool by module hash and controller pair, then creates the market through a paid ticket. The creation fee uses the local ledger fixture.

| Test | Result |
|---|---|
| [Official tokens](official.mjs) · [report](target/official.json) · [log](target/official.log) | J3 and J8 passed. Both vaults start empty. A maker stages 2,999 atoms, sweeps 2,996 after fees and opens a one-sided range. Funding uses ICRC-1 staging and ICRC-2 allowances. A 4,000-atom swap spends 3,015. The wallet receives 2,992 output atoms and 983 back. A prior withdrawal to the same subaccount cannot release a later 198-atom hold. |
| [Archived receipts](receipts.mjs) · [report](target/receipts.json) · [log](target/receipts.log) | J18 passed for the tested cases. The official-token journey runs again. A real ledger commit precedes a simulated timeout during archive creation. The client checks a certified tip, archive history and checkpoint across a disconnect. Block 5 credits 100 once. Replay leaves balances unchanged. All 22 deliberate failures leave the original checkpoint in place. |
| [Funding route](route.mjs) · [report](target/route.json) · [log](target/route.log) | J3 passed for the route change. A staged 98 atoms and a pull of 100 produce 198 available. A lost admission reply resolves without resubmission. An independent 70-atom withdrawal remains reserved on the fixture asset. |

The first two reports name the pool as the primary installed module. Both scenarios install and verify the strict registry. The third names the registry and independently installs and verifies the pool. The first pair uses the two published 9 March and 2 February 2026 DFINITY releases. The third uses the March release with the fixture asset. The [binding record](../../../evidence/registered12.json) stores separate scenario, report and log digests, pinned manifests and the selected local inputs. The checker verifies that only the pool pins and path differ from the [reviewed previous scenarios](../registered/README.md).

## Recheck locally

From the RangeSwap application directory, the first command verifies the saved evidence without executing a scenario. The second runs seven controls against changed copies in memory. The third runs nine ICRC-3 value and checkpoint tests. The final command runs all three installed scenarios in a new directory and checks their results. It requires the existing pinned binaries, generated clients, local Node modules and previously downloaded [ledger inputs](../../../test/official/README.md). It installs no packages and downloads nothing.

```sh
python3 -I -B tools/registered_ledgers12.py
python3 -I -B services/receipts/registered12/controls.py
node --test services/receipts/value.test.mjs
python3 -I -B tools/registered_ledgers12.py --run
```

The recorded host used Node 24.22.3, CDK RSX CLI 0.1.5 and PocketIC 16.1.0. Set `POCKET_IC_BIN` to the local executable if it is outside the search path and keep the simulator's local library path configured. The [independent repeat](target/repeat-l7u8pto5/bindings.json) passed with the same three report digests and submitted tick counts of 225, 284 and 101. The [seven evidence controls](target/controls.log) and [nine value tests](target/value-tests.log) also passed.

These results cover the recorded paths through [J3, J8 and J18](../../../../SPEC.md). They provide local interoperability evidence for a single subnet. They do not establish mainnet delegation, key custody, real archive availability, sustained load capacity or recovery from every uncertain transfer. A missing receipt leaves the claim unresolved.
