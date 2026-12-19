# J21 registry upgrade evidence

This check covers the local V4 registry in `target/reg13-strict/final/build` and its V5 successor in `target/reg14-strict/final/build`. The [report](archive.json) includes the exact manifest, Wasm, source archive, Wire, policy and build log digests. Both registry manifests name absolute paths in this workspace.

The pinned builds passed this offline comparison and all 14 rejection controls. The [V5 manifest](../../../target/reg14-strict/final/build/registry.manifest.json) has SHA-256 `4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1`.

| Measurement | V4 | V5 |
|---|---:|---:|
| Verified archived source records | 771 | 788 |
| Verified prepared outputs | 19 | 19 |
| Wasm bytes | 2,784,553 | 2,792,982 |
| Static data end | 1,331,233 | 1,331,361 |
| Heap base | 1,331,248 | 1,331,376 |
| Startup reset bytes | 249,889 | 250,017 |
| Initial linear memory bytes | 31,522,816 | 31,522,816 |
| Supported pool digests | 18 | 23 |
| Permitted upgrade edges | 13 | 18 |
| Linked deployment anchors | 6 | 10 |

The 128 extra static bytes fit in the original memory allocation. The release build uses the same `target/registry` Cargo directory as V4. An earlier attempt with an alternate cache path failed the compiler check. The original build path reproduced V4’s compiler identity without aliases. The [successful preflight](../../../target/reg14-strict/final/preflight.log) covers this specific pair.

## Recheck without a build

Review [verify.py](verify.py), then run these commands from this directory with Python 3.11 or later.

```sh
sha256sum --check SHA256SUMS
python -I -B verify.py | cmp archive.json -
```

The check reads the prepared registry artifacts, pinned pool manifests and modules, current registry inputs, the original and repeated V4 verification receipts, and the V5 build, verify and preflight logs. It uses Python’s standard library. It streams the two private source archives, checks the length and SHA-256 of every decoded file against the pinned manifests, and compares paths and source order against the original RSX snapshot. It never writes out archived source material or executes it. It also checks the current project files included in the V5 inputs. A later source edit to one of these files is expected to invalidate this exact workspace check.

## Compatibility boundary

* The V5 predecessor reference must match the [V4 manifest](../../../target/reg13-strict/final/build/registry.manifest.json) by path, size and digest. Its SHA-256 is `3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915`. The successor must embed the exact predecessor manifest, checksum list and 19 output files. This includes the original V4 source archive. The [strict V4 verification](../verify_v4.py) ran separately against the frozen V4 source. Its receipt must be identical to V4’s original CLI result. Rechecking this report does not exchange source directories.
* The complete Wire schema, unit constructor, 26 queries, 33 updates and generated clients must be byte-identical across builds. The policy files, compiler identity and build recipe must match. The recipe comparison excludes elapsed build time, output directory, source count, raw Wasm digest and predecessor reference. Each predecessor and module is checked separately.
* Both builds use wasm64 KEEP. The memory comparison permits changes only to the end of static data, the corresponding aligned heap base and reset span. It checks the arithmetic, memory bounds and every remaining layout field, including the typed-root handoff. The stored declarations stay identical in the root, book, all three versions of each memory module, the upgrade module, the journal and the runtime.
* The script requires the old action declaration through tag 19 and checks the authority, admin and rotation payload declarations. It ignores full-line Rust comments in these comparisons. Tag 20 adds `RecordChainUpgrade` with three intermediate hops. Tag 19 retains two. The 42-row V4 replay fixture must preserve the previous 40 rows, then append an approval and a tag-19 rotation. The [native replay test](../../registry/src/book/rotation14_tests.rs) checks the encoded actions and intermediate projections separately.
* The archived source comparison permits seven changed Rust files, two new local test inputs and fifteen external scenario files. It retains the shared ledger codec, fixture, IDL and chunked installer. The report lists each digest and unchanged source count. The CLI’s build-time source list and archived entries must agree exactly.

## Pool identity checks

The verifier compares the exact `supports`, `live_pair` and `anchor` declarations in the two archived Rust sources with the installed and successor digests for five reviewed routes. The [separate pool checks](../pool/verify.py) cover those pool builds in depth.

| Installed build | Permitted successor |
|---|---|
| candidate13 | upgrade1314 |
| upgrade1213 | upgrade121314 |
| upgrade111213 | upgrade11121314 |
| upgrade10111213 | upgrade1011121314 |
| upgrade9111213 | upgrade911121314 |

The fresh build 14 has the same installed Wasm digest as `upgrade1314`. Its sole incoming edge is from `candidate13`. The other four successors have distinct digests. The registry must retain every older pair and add the four matching intermediate anchors.

## Limits

The verifier changes copies in memory to exercise rejection of a missing scenario helper, lockfile drift, wrong predecessor, missing embedded module, modified Wire requests and replies, policy drift, layout drift, changed retained state, widened historical payload, altered rotation fields, crossed pool pair and incorrect intermediate anchor. These controls check the evidence reader. They do not execute the Wasm. Matching declarations and build receipts cannot establish runtime behavior, custody safety, retained-state replay or release readiness on their own. Those need the independent model, replay and populated upgrade checks.
