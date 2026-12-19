# Verify the original RSX builds locally

A [clean build](evidence.json) reproduced both the installed pool Wasm and raw Wasm byte for byte. Of 19 declared outputs, 18 were identical. The build descriptor recorded 183.045198397 seconds instead of 155.006677207. This also changed the manifest's elapsed time and the descriptor's checksum. The [comparison](verify.py) checks every output's path, length and hash, checks the build descriptor against its manifest, then allows only elapsed time and its effect on that descriptor's hash and size. A [second independent rebuild](target/run-5i8tjlad/verify.log) passed the same comparison. The original reviewed inputs and approval hashes remain the reference.

| File | SHA-256 |
| --- | --- |
| [Approved pool manifest](../../../target/candidate14/rangeswap.manifest.json) | `98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a` |
| [Clean build manifest](target/run-h5tf96_4/build/rangeswap.manifest.json) | `3243fd49119e221ff9b0e2d13bbd81ce91d86ac30f17b22f111900ded5b3a1d3` |
| Installed Wasm in either build | `ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369` |
| Raw Wasm in either build | `cee94523bf426c72d8f3f00692aa09000ab5b569c58306f42d8ed4dcf5d455fc` |

## Why the directories matter

The pinned RSX release uses absolute path remapping options in the compiler identity. The [relocated build](../rebuild/README.md) verified independently but failed the upgrade preflight. It has different generated paths and module contents. Keep it outside the approved release set.

The pool upgrade used the predecessor's staging path `target/src-candidate13`. The fee receiver used `services/fees`. Both had their historical inputs restored after the builds. Direct verification in the restored workspace sees different source files. [The offline helper](offline.py) uses a private, network-isolated Bubblewrap process to show the CLI the [pool inputs](../../owner-activity/target/build-a663kpx2/candidate/) and [fee inputs](../../fees-v4/target/rehearsal/service/) under the original absolute paths. The original workspace is mounted read-only. Registry V5 and catalog V2 verify at their current paths. The helper checks all four services and all five [pool upgrade images](../../../REGISTRY14.md). Each upgrade uses the same archived pool sources at its own compiler path. All nine CLI verifications and all five C13 to C14 preflights must reproduce the archived CLI receipts.

## Offline commands

From `rangeswap/services/journeys14/exact` inspect both Python programs and the compiler inputs. Use this prepared Linux workspace with its original absolute paths, pinned Bubblewrap binary, local user namespaces, CLI, toolchains and cached dependencies. No downloads or mounts in the host workspace are required.

```sh
set -euo pipefail
python3 -I -B offline.py
python3 -I -B verify.py | cmp - evidence.json
```

For an optional fresh build, the script checks all 584 project inputs, copies them to a new run directory and uses empty output directories. It exposes only that run's source copy and build output as writable project directories. The rest of the 1,300 recorded inputs come from the toolchain and dependencies. Keep the approved artifacts for the installed journeys.

```sh
set -euo pipefail
out=$(python3 -I -B offline.py --rebuild | tail -n 1)
python3 -I -B verify.py "$out" | cmp - evidence.json
```

The second command checks the fresh run against the same approved artifact, then prints the saved run's summary for comparison. Timings are local observations. Identical artifacts establish reproducibility under these pinned inputs. They confer no deployment authority or guarantee of safe execution.
