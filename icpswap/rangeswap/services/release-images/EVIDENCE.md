# Evidence for the release image service

The [operator workflow](README.md) was exercised locally in PocketIC. The release service, factory role, installer role and registry handoff all used the same release service Wasm. Registry and pool binaries came from the [pinned fixture list](proof/dependencies.sha256). No existing canister was changed.

## Exact artifacts

Paths are relative to this directory. Reports and build products stay in local target directories. The two build manifests have distinct source archives because the second includes the comparison harness. Both build the same application code with the same dependencies.

| Retained file | SHA-256 |
|---|---|
| `target/reviewed/build/releases.wasm` and `steps/target/attempt/build/releases.wasm` | `d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b` |
| `target/reviewed/report.json` | `409991a3e7722163576d957f674ec4698f190588f6838ca49da523eb0d7bf735` |
| `target/reviewed/build/releases.manifest.json` | `5416b8e189a9acead5f764bbf904d670a92bb197c8b26b2506b0dae67439854c` |
| `target/reviewed/factory.json` | `cd0d3178a8f795d8c9ddb5b3675957aa975c9c7b486275aba242f706edf4f08c` |
| `target/reviewed/installer.json` | `e4196fc3ece6aeb2c76ca5d02591a08fc17834627b365f49f4064667c0ee3e51` |
| `steps/target/attempt/report.json` | `fa0539f6f530fd64ff0be4cadeed4f575570db5977228273651e62013d10cfd8` |
| `steps/target/attempt/build/releases.manifest.json` | `b6675dde36ad75a98ec722187b661dad2bc8a79ff34233928e1a4de19530d203` |

## What passed

The [application plan](proof/verification.toml) passed 14 checks including formatting, Clippy, four native tests, five reader tests, the model and its controls, build verification, fresh installation and same-image KEEP. The original plan by itself lacked the correspondence evidence needed for SDK qualification. The [separate comparison plan](steps/proof/verification.toml) passed all 11 checks with `qualified=true` for `SafeImages` under `installed-steps`. No checks were skipped in either plan.

* [Model](proof/Images.tla) explored 81 states with two sessions and two pages, including lost replies. Nine requested witnesses were reached. Six deliberate faults broke the expected invariant, covering mixed uploaders, hash mismatch, stale state, cleanup, erasure and authority.
* [Native comparison](steps/graph.rs) used the application's release decision and apply functions. All 792 transitions in the 33-state by 24-action [bounded graph](steps/proof/Rules.tla) matched, including 36 commits and 756 refusals. The [installed scenario](steps/test/graph.mjs) matched 25 public updates on one trace, with 11 commits and 14 refusals. The harness also reads and checks retained bytes.
* [Induction](steps/proof/images.smt2) passed 59 obligations for setup, start, append, seal, clear, publish and refusal. This establishes properties of the abstract state transition relation under its assumptions. It covers session numbers up to the unsigned 64-bit limit, up to eight pages and 16 approvals. The abstract state tracks the first and current approvals, page counts, and digest match. It omits arbitrary byte content, intermediate release slots, registry internals and upgrade behavior.
* The [step mapping](steps/proof/project.py) checked all 817 sampled rows without exclusions or stutters. A [deliberately wrong actor](steps/bad_projection.py) for an approver clear was rejected at installed row 13. Removing the seal-state comparison in the clear rule failed the expected successor check. [Repeating these two controls](steps/challenge.py) produced both expected failures again.

These comparisons cover the recorded actions. They do not prove equivalence of every possible public call, the full Wasm implementation or the entire registry installation protocol. They assume an accurate digest comparison, role binding and atomic local writes.

## End-to-end recovery

The [installer test](test/rehearse.mjs) uploaded, sealed, reviewed and activated the actual 3,322,887-byte pool from candidate 10. Its SHA-256 was `562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1`. The registry at SHA-256 `37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e` accepted seven independently checked parts from the active release.

Clearing a separate upload while the registry received these parts left the job intact. Stopping the target after installation and before registry confirmation left the registry in phase 4. The release service underwent same-image KEEP while an active image, another sealed upload and the uncertain external job coexisted. The old and new clients read both images. Clearing the sealed upload preserved the active release. The registry refused a duplicate install. Recovery confirmed the pinned target and reached phase 5. The activated market started with zero inventory. The release service never clears the management canister's chunk store.

## Local measurements

The [factory test](test/factory.mjs) uploaded 16 different inert 4 MiB images, alternating uploaders. It refused a seventeenth upload and a stale clear, then verified all 67,108,864 retained bytes. The synthetic modules were never executed. One local run recorded these elapsed times, with the nearest-rank p95 equal to the maximum of 16 observations.

| Operation | p50 ms | p95 ms |
|---|---:|---:|
| Eight parts and seal | 151.50 | 175.54 |
| Read and verify staging | 67.07 | 89.24 |
| Publish | 7.91 | 11.54 |
| Read and verify active | 66.79 | 76.20 |

Wasm memory was 31,522,816 bytes after a failed image was cleared and after the first approval, 52,494,336 bytes at eight approvals and 86,048,768 bytes at sixteen. Stable memory remained zero. The service cycle balance decreased by 147,419,969,368 cycles between those empty and full snapshots, about 9.21 billion per maximum-size approval including the surrounding calls. This is a local observation with client and simulator overhead. The trial sets no mainnet cost estimate, capacity target, service latency guarantee or steady-state throughput claim.

## Recheck locally

With the original artifacts present, the [archive audit](steps/audit.py) checks both report hashes, build products, archived source contents, current application inputs, simulator pins, comparison rows, installed test evidence and the two extra fault receipts. The [earlier checker](verify.py) independently verifies the initial `target/checked` archive, fixture pins and current application proof inputs.

```sh
python3 -I -B verify.py
python3 -I -B steps/audit.py
cdk-rsx verify target/reviewed/build/releases.manifest.json
cdk-rsx verify steps/target/attempt/build/releases.manifest.json
```

For fresh runs, use the [prerequisites and application commands](README.md#local-verification) with a clean copy of the sources before building the nested comparison package. Keep generated caches and earlier receipts separate. For the comparison plan also use the reviewed Z3 binary. Inspect the scripts and both lockfiles before running. The fault script checks its pinned inputs and expects the exact release Wasm shown above.

```sh
cd steps
export CARGO_NET_OFFLINE=true
npm ci --offline --ignore-scripts --prefix test --no-audit --no-fund
mkdir -p target
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor
cdk-rsx proof check --offline --qualify --out-dir "$run/qualified"
cdk-rsx verify "$run/qualified/build/releases.manifest.json"
python3 -I -B challenge.py
```

## Remaining limits

The release service is an independent canister with a fixed roster, public sealed and approved bytes, a single uploader at a time, and room for 16 approved images. It retains only the latest clear marker. A reviewed migration and external audit trail are needed for continued operation at capacity. Registry authorization, deployment, independent review of Wasm semantics, trusted controller management and authenticated client bindings remain separate requirements. There was no live deployment, production key ceremony, cross-subnet trial or independent security audit.
