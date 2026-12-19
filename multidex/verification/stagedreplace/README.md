# Reviewing staged replacement on local ICP

Use the [customer and API guide](API.md) to interpret a two-part decision. See the [upstream comparison](REFERENCE.md), [price admission research](../priceadmission/REFERENCE.md) and [parity register](../../PARITY.md) for the differences that remain. The only installation target for these tests is a disposable local PocketIC instance with test principals and five valueless ICRC ledger fixtures.

## Replay the retained evidence

Run from the workspace root with the pinned checkout and local tools. These commands read the current files and the retained release. They send no messages to a canister.

```bash
export CARGO_NET_OFFLINE=true
python3 -B verification/stagedreplace/review.py --current
python3 -B verification/stagedreplace/baseline.py --check
python3 -B verification/stagedreplace/test_baseline.py
python3 -B verification/stagedreplace/restage_rollback.py --check results/staged-replace-restage-traps.json
python3 -B verification/stagedreplace/rule.py --check results/staged-replace-rule.json
python3 -B verification/accessibility/check.py --check
python3 -B coverage/check.py
```

Omit `--current` when comparing a historical release against its archived application and receipts after subsequent development. The [baseline verifier](baseline.py) separately checks v12, including the original rule probe, comparison build and nine rollback families. The [offline reviewer](review.py) holds the v13 release digest outside the release inventory.

## Rehearse locally

Use the [pinned CLI and test dependencies](../../exchange/README.md), including the local TLC JAR, PocketIC, Chromium and cached ledger Wasm. Keep every predecessor artifact used for KEEP. The commands below use the retained v13 manifest. Each installed scenario starts with fresh local state.

```bash
export CARGO_NET_OFFLINE=true
bash verification/stagedreplace/model/rehearse.sh
bash verification/stagedreplace/phase/rehearse.sh
bash verification/stagedreplace/exit/rehearse.sh
python3 -B verification/sellbounds/check.py --check
bash exchange/check.sh artifacts/staged-replace/exchange.manifest.json
bash verification/paths.sh artifacts/staged-replace/exchange.manifest.json
```

[The model](model/README.md) checks queue order and atomic outcomes. [The phase checks](phase/README.md) distinguish private sequence and public ticket IDs. [The exit checks](exit/README.md) allow an independently reviewed payment while the original command remains uncertain. Each has explicit witness and fault schedules. The checked implementation also runs the queue projection on RSX Store maps, fee tests and browser and upgrade rehearsals. These are separate sources of evidence. A bounded design check does not establish a general proof that Rust implements TLA+.

The [separate keyboard and speech test](../accessibility/README.md) uses three fresh installations. It requires an isolated AT-SPI bus and offline speech synthesis. The release gate checks those receipts against the same candidate and simulator used above.

## Read the timing and cost evidence

The [recovery scenario](../stage-replace-browser.mjs) advances local replica time in fixed steps, checks committed timestamps, moves past the initial commitment and separately exercises a hard expiry and refund. Browser approval timers still use elapsed browser time. This isolates order deadlines from the duration of a Chromium restart on a busy machine. The normal desk advances the replica clock by elapsed time.

The [cost checker](cost.py) rebuilds the exact sequence of owners, queue positions, balances and revisions. Pass it the path to the `stage-replace-capacity.log` printed by the local runner. It checks execution and page charges, timers, sends and accounting for each window and tests rejection of changed evidence. The separate [workload](../../results/staged-replace-workload.json) covers general performance. Neither measurement predicts subnet capacity.
