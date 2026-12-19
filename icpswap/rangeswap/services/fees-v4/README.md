# Collecting protocol revenue across 128 pools

The [V4 fee receiver](target/exact/build/fees.manifest.json) works with the [existing pool](../../target/candidate13/rangeswap.manifest.json) and [V4 registry](../../target/reg13-strict/final/build/registry.manifest.json) in disposable PocketIC installations. The [V3 receiver](../fees-v3/README.md) refused a 33rd identity. This release can retain **128 pool identities and 512 completed commands**. It preserves all 27 previous Wire methods and adds the public query `route_cursor() -> u16`. The checked release uses the same package version string as its predecessor. Use the manifest and Wasm hashes in the [receipt](evidence.json) to select the client and image.

## Operator guide

1. Confirm the trusted registry, ledgers, receiver and governance address. Consult `route_capacity()` as a controller. The table counts lifetime identities. Disabled, retired, manual and previously bound routes consume slots. Retirement never renumbers an existing route.
2. Start a due collection with `start(false)`. Phase 6 reads active pools. Use `advance()` to progress manually. By default automatic scheduling, conversion to ICS and onward governance transfer are off. When enabled the serial timer checks every minute. A new automatic run needs a due daily check and the collection interval.
3. Check `ready`, `last_success` and `last_sync_code` together. While discovery is unavailable, `tokens()` is empty and conversion is blocked. `routes()` still identifies previous pools for claims or recovery. A zero token list alone cannot establish that the account is empty.
4. During claims, `route_cursor()` is the next token-side offset. The final side is 255 and its exclusive endpoint is 256. Legacy `status().cursor` reads 255 at both. Follow `status().active` for unresolved work. A scan reaching its end does not prove a payout.
5. For completed work, read `info().earliest_log` then page `logs` or `events` by the last returned ID, at most 32 per page. Retain your own durable history before old receipts age out. A lost reply keeps the command open. Confirm the exact original block and command ID with `confirm_transfer`. An adjacent payment, a timeout and a missing record cannot release a reserve.

| Sync code | Operator action |
| --- | --- |
| 0 | Read `ready` and the current phase before continuing. |
| 4 | Verify registry, Wire schema, active entries, ledger order and fee tiers. A malformed response prevents publication. |
| 5 | Check peer availability and its V4 revision interface. Retry a fresh scan after service resumes. |
| 7 | Compare stored identities with available slots. Preserve historical routes for exits. Repeated retries cannot create capacity. |
| 9 | An obsolete worker returned. Read the current generation. Its reply cannot replace the last sync result. |
| 10 | The registry changed during a scan. Discard the partial list and start again at the first page when the registry settles. |

The [reader](src/peers/listing.rs) accepts a short first page in one observation. For a full page it restarts at creation zero between two equal, nonzero `growth_capacity().records` values. It reads up to four pages of 32 and probes after the last creation if all four pages are full. A full listing needs a registry with the pinned V4 response shape and monotonic Rechain count. This check is conservative. An unrelated journal append also invalidates the scan. Publication is a point-in-time observation. Later updates may make it stale. Each call waits at most 25 seconds under the 240-second worker lease. Scheduling delays can still cause expiry. The generation guard remains in force.

## What was exercised locally

- [Populated upgrade](target/checked/upgrade_large.log) and [repeat](target/repeat-large.log). With 32 saved pools, 98 atoms of pool credit and a failed refresh, the original client retried pool 33 after KEEP. Both clients read 128 paid activations, 128 distinct ledger IDs and the same 385 commands. The history includes the first deposit, 256 claims, 126 empty conversion attempts, a second deposit and an exit. Only one claim in the scan had funds. After retiring both endpoints, route 127 still paid 96 atoms from its original pool. The receiver ended with 192 atoms. [Separate settlement](target/checked/settlement.log) covered actual conversion, two lost replies and 1,177 net atoms received by governance. A payment alone cannot establish a burn.
- [Concurrent refresh](target/checked/scan_race.log). On two local subnets a registry write with unchanged membership and a retirement both returned code 10. The next complete scan showed 32 listed identities and one retained retirement. [Overflow](target/checked/overflow.log) checked a table filled with disabled addresses and confirmed a historical exit.
- [History migration](target/checked/upgrade_ring.log). KEEP preserved prior IDs 13–140. ID 141 had executed without a reply. Only ledger block 132 settled it. At command 653 the visible window was 142–653. Evicting the receipt left the replay guard intact. There were 615 transfers, 38 dust decisions and 8,592 gross atoms. [Reverse upgrade](target/checked/upgrade_reject.json) rejected the older root while keeping 128 keys, audit and pending payment. Recovery and a new command succeeded on the retained V4 instance. A downgrade is unsupported.
- [Combined verification](target/checked/report.json). All 55 checks passed, including 16 installed scenarios, 32 native tests, nine finite TLA+ models, 44 witnesses and 25 deliberate faults. Eleven outcomes were compared with the V3 logs, accounting for the new cursor. [Additional arithmetic and frame checks](../../verification/routes14/README.md) cover the full scan bounds, 50 Z3 safety obligations and the generated Wire encodings. These bounded exercises leave universal implementation correspondence unresolved.

## Cost and scheduling

The [paired local benchmark](../../target/routes14/cost/results.json) used two fresh applications per image. It measured only receiver debits during `start(false)` and `advance()` on an unchanged listing. Pool, registry and ledger execution costs are excluded.

| Active pools | V3 cycles | V4 cycles |
| --- | ---: | ---: |
| 1 | 23,375,780 | 23,481,478 |
| 31 | 27,402,430 | 29,379,746 |
| 32 | 33,975,836 | 59,465,486 |
| 33 | Refused | 59,079,492 |

The extra reads at 32 increase cost by 75.02%. V4 makes five registry calls there and V3 made two. A governance transfer at 32 cost 37,977,920 cycles on V4, up 32 cycles. The separate 128-pool upgrade exercise observed 111,975,448 receiver cycles for the full refresh including balance sampling overhead. These are local observations. No live throughput or production cost target follows from them.

The [timing calculation](../../verification/routes14/README.md) permits 384 automatic selections from one V4 registry or 385 with manual routes. On an idealized full manual schedule the first bridge sample can reach submission with only 300 seconds remaining. Six extra one-minute polls can make the sample stale. Obtain a fresh protected quote if needed. Keep the age, deviation and minimum-output checks enabled.

## Recheck without a network

From this directory use the pinned CLI 0.1.5, cached Rust, Node 24, Python 3.11+, TLC 1.7.4 and PocketIC 16.1. Review the [plan](proof/verification.toml) and local scripts before running. The first three commands recheck the retained evidence without starting a replica.

```sh
python3 -I -B recheck.py
python3 -I -B test_evidence.py
(cd ../../target/routes14/cost && python3 -I -B check.py | cmp - results.json)
```

The historical compiler policy includes the original source and Cargo paths. A normal sibling build had a different policy. The [staged build](target/rehearsal/stage.py) exchanged both directories temporarily and verified restoration. [Verification](target/exact/verified.log) and [preflight](target/exact/preflight.log) succeeded at those paths. A subsequent standalone `cdk-rsx verify` can see the earlier source tree and report missing files. The [archive checker](verify_archive.py) compares both embedded source sets, compiler policy, outputs, generated clients and restored successor files. No compatibility override was used.

For an independent repeat, set `TLC_JAR`, `POCKET_IC_BIN` and the local library path. Reuse the prepared manifests on this host and keep reports separate.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../target/reg13-strict/final/build)"
export RANGESWAP_CATALOG_DIR="$(realpath ../../target/index/catalog-growth-v1/build)"
export CARGO_TARGET_DIR="$PWD/target/cargo"
cdk-rsx proof doctor
run="$(mktemp -d "$PWD/target/repeat.XXXXXXXX")"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$run/checked"
python3 -I -B recheck.py --run "$run/checked"
```
