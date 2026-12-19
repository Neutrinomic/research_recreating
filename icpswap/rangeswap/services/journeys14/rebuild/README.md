# C14 relocated build negative control

**Do not install this image or use it for wallet scenarios.** A clean, offline
build verified against its own permanent source tree twice. The pinned RSX CLI
rejected the C14-to-relocated preflight with exit 1 and
`compiler-policy-mismatch`. The two builds have different Wasm and raw Wasm.
The release reference remains `rangeswap/target/candidate14`.

| Measurement | C14 | Relocated |
| --- | ---: | ---: |
| Installed-format Wasm bytes | 3,781,589 | 3,781,749 |
| Raw Wasm bytes | 4,317,895 | 4,318,055 |
| Initial memory bytes | 31,522,816 | 31,522,816 |
| Static data end | 1,453,825 | 1,453,985 |
| Heap base | 1,453,840 | 1,454,000 |
| Startup reset bytes | 372,481 | 372,641 |
| Wire methods | 106 | 106 |

## Why the comparison fails

The source archives contain the same 584 project inputs after translating
the project root, and the same 716 external inputs. Both include the explicit
ledger and trusted cycles fixtures. Features are empty, the pool has no
`configure` method and the recipe selects a fresh build. The Wire schema,
constructor, codecs, SDK inputs, toolchain, Takt workflow hashes, compatibility
context and all 25 noncompiler policies match.

Two literal `--remap-path-prefix` arguments differ. They map the absolute
project and Cargo target directories to `/workspace` and `/build`.
`cdk-rsx-memory-abi` 0.1.5 includes the encoded flags in the compiler
fingerprint. The verifier reproduces both observed fingerprints from the
same installed compiler, Rust sources, SDK files and target settings by
varying only those arguments. It checks the hash of the SDK fingerprint
recipe before applying an independent Python implementation.

There is also a separate path difference. The external Cargo build directory
is outside the target remap. Two generated Takt paths ending in
`out/payment.rs` and `out/swap.rs` appear as absolute paths in each
relocated module and start with `/build/` in C14. These strings are 158
bytes longer in total. The data section grew by 160 bytes. Global, code and
custom sections also changed. The installed-format module has the same
operator counts and code section size, but 2,284 of 3,953 function bodies
differ bytewise. No behavioral equivalence is inferred. Reproducing C14
requires preserving its recorded build paths and generated-source remaps.
Keep the policy checks enabled.

## Verify the saved comparison

From `rangeswap/services/journeys14/rebuild` on this prepared host, run

```sh
sha256sum --check SHA256SUMS
python3 -I -B verify.py | cmp - evidence.json
export CARGO_NET_OFFLINE=true
cdk-rsx verify "$PWD/target/build/rangeswap.manifest.json" | cmp - target/verify.log
```

The Python check reads the pinned manifests, all 19 outputs per build,
checksums, both source archives, original approved copy, relocated source
tree, installed toolchain and local CLI receipts. It executes no archive
contents. It uses the original source path `target/src-candidate13` only
as a recorded label. It needs no source exchange. Full digests, changed
sections and literal flags are in [evidence.json](evidence.json).

To repeat the rejection, the following command is expected to exit 1.

```sh
CARGO_NET_OFFLINE=true cdk-rsx upgrade preflight \
  --baseline "$PWD/../../../target/candidate14/rangeswap.manifest.json" \
  --candidate "$PWD/target/build/rangeswap.manifest.json"
```

## Build provenance

[build.py](build.py) records the one-time build. It checks the original
manifest, recipe, CLI and project file hashes before copying from
`services/owner-activity/target/build-a663kpx2/candidate`. It never runs
the historical recipe. It uses the locked offline RSX build with source
archiving and two explicit fixture files. The new project lives in
`target/source`. The new Cargo target is `target/source/target`, initially
containing only those fixtures. The initially empty Cargo build directory
is `target/intermediate`. The separate RSX output is `target/build`.

The one-time command was `python3 -I -B build.py`. It refuses an existing
`target` to preserve this run. Use the saved comparison for verification.
Build times and absolute paths are present in the pinned manifests.
A separate experiment under another path will need its own evidence.
All work here was offline. No install, wallet run, runtime test or
deployment was performed in this directory.
