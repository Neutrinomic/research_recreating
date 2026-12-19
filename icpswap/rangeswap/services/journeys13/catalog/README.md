# Build 13 catalog qualification

[The pinned receipt](evidence.json) covers four independent local PocketIC installations. Every run installs the retained catalog `ec2c1463`, V4 registry `c4037ffa`, Build 13 pool `b0138e92` and two instances of the test ledger `cfbd117c`. The three RSX application manifests have empty feature lists. Pool activation goes through registry approval, controller verification, funding, passcodes and competing creation requests. The scenarios check the installed module hashes. The local chunked installation adapter preserves the prepared Wasm bytes.

| Journey | Installed checks | RSX result |
| --- | --- | --- |
| J1 | Reject a wrong registry, resolve a reversed pair, match the creator, creation number, ledgers and liquidity, then retire and retain recovery metadata. | [Fresh registry](reports/registry.json) |
| J2 | Check catalog ICRC-10 and ICRC-21 via Candid. Exercise signed and anonymous previews, malformed requests, three display formats, unchanged state and absence of ICRC-28. The integrated scenario also previews actual pool deposit and swap requests. | [Fresh consent](reports/consent.json) |
| J12 | Read authoritative holdings with missing, stale or unavailable catalog data. Reject a mixed revision during transfer and invalid cursors. Rediscover a replacement pair and recover the original LP holdings by creation number. | [Fresh discovery](reports/discovery.json) |
| J12 and J20 | Restart an unfinished scan after LP transfer, reconcile immutable swap fills against transaction details, test independent acknowledgements and resume a populated catalog after KEEP. | [KEEP](reports/reactor.json) and [observations](reports/reactor.log) |

[The integrated scenario](reactor.mjs) performs two ICRC-2 deposits, two LP mints, one transfer and four direct swaps. It checks all nine settled private transaction records. The third swap leaves 9,031 input atoms unused. The catalog pulls the fills separately and checks both directions, gross outputs and fees against the actual quotes. The producer pushes a three-fill Reactor batch to a dedicated second Build 13 instance with dispatch paused. A fourth swap commits before application of that batch. The consumer still has zero applied fills when both other feeds have acknowledged their data. After dispatch resumes it confirms exactly three, then receives the fourth via the singleton route. The scenario compares all four records and rechecks balances, positions, metadata and ledger balances.

## Reproduce with the retained workspace

Run from `rangeswap` on the same host. The manifests bind the absolute paths recorded at build time. Node.js 24 and the retained build outputs suffice for the read-only verification.

```sh
node services/journeys13/catalog/verify.mjs
```

This checks the receipt digest, all declared RSX outputs, the ledger fixture, scenario and helper sources, dependency locks, the four reports and logs, and the KEEP preflight and result. It tests rejection of a failed KEEP stage and of every altered result field in memory. The `inputs` digest covers the sorted JSON object mapping the relative paths named in the verifier to their SHA-256 values.

To repeat all four runs use the reviewed local RSX CLI 0.1.5, the pinned PocketIC binary and the installed packages in `test`, `services/index/test` and `services/registry/test`. Each uses `@dfinity/pic` 0.16.1 and `@icp-sdk/core` 6.1.0. Review the scenario imports and [verifier](verify.mjs) before executing. The verifier installs no dependencies.

```sh
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export RSX_BIN="$HOME/.local/bin/cdk-rsx"
node services/journeys13/catalog/verify.mjs --replay
```

Replay verifies all three manifests with `cdk-rsx verify`, then runs three `cdk-rsx test` scenarios and one `cdk-rsx upgrade rehearse`. It reuses the catalog test dependencies through a local symlink. Each replay writes only new reports and logs in a fresh `target/replay-*` directory here. The original reports stay unchanged. Counts of submitted ticks in the receipt describe the saved runs only.

## Scope

These are local functional tests with a simulated offline catalog read, disposable ICRC ledger fixtures and an in-memory copy of exported transactions. Only the catalog undergoes same-image KEEP. The pool in consumer mode is a separate Reactor peer. The catalog uses its own authenticated pull path. This exercise does not assess live ledger quirks, durable external storage, hostile networks, mainnet capacity, cross-version migration or production security.
