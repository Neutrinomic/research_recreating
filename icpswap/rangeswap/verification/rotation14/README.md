# J21 registry rotation through build 14

This local proof covers the registry's decision to **record** an already completed pool upgrade. The five reviewed terminal edges admit **15 histories**, because a pool may first have enrolled at any image up to and including the immediate predecessor. This directory does not install code, change permissions, contact a network, or execute a pool or registry binary.

## Exact paths

The middle column lists prior pool images in chronological order. A valid history starts at one of those images and follows every remaining step through the right-hand terminal. Each terminal accepts only the last image in its own row as the current pin.

| Branch | Eligible enrollment images and subsequent prior deployments | Build 14 target | Histories |
| --- | --- | --- | ---: |
| 13 | `candidate13` | `upgrade1314` | 1 |
| 12 | `candidate12 → upgrade1213` | `upgrade121314` | 2 |
| 11 | `candidate11 → upgrade1112 → upgrade111213` | `upgrade11121314` | 3 |
| 10 | `candidate10 → upgrade1011 → upgrade101112 → upgrade10111213` | `upgrade1011121314` | 4 |
| 9 | `candidate9 → upgrade910 → upgrade911 → upgrade91112 → upgrade9111213` | `upgrade911121314` | 5 |

`candidate14` and `upgrade1314` share Wasm SHA-256 `ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369`. The registry can use one digest label for the two identical byte sequences. The fresh build and KEEP receipts are distinct. Only the latter links to the `candidate13` manifest. Management evidence must still identify a governance-issued upgrade from that pin. The digest alone cannot distinguish fresh installation, reinstallation or upgrade.

The [source and artifact checks](graph.py) read the [reviewed graph](../../services/registry/src/observation.rs), [reverse anchors](../../services/registry/src/book/rotation.rs), [event parser](../../services/registry/src/rotation.rs) and [action layout](../../services/registry/src/book/mod.rs) as text. For each of the 21 prepared artifacts, the checker recomputes the Wasm digest and verifies manifest output length and digest. For each of the 15 successive build pairs it also recomputes the predecessor manifest length and SHA-256 against the successor's `compatibility.upgrade_from`. The [artifact list](artifacts.sha256) binds all files checked. These comparisons rely on trusted local receipts and require the specific prepared builds. They do not authenticate the build environment.

## Reverse walk and limits

The [management adapter](../../services/registry/src/rotation.rs) checks the active creation and current approval, then reads status, recent changes, activation and status again. Each observation can fail. The final decision must still match authority, revision, approved target, pool, active creation and unlocked state. The target must have the registry and governance controllers, an uninterrupted reviewed upgrade path, and the expected activation. A stale local approval or version change cannot be repaired by having a supported history decoder.

Count `d` as prior upgrades strictly after enrollment and before the latest upgrade. On the longest branch, starting at `candidate9`, the newest-to-oldest rows are the terminal image, `upgrade9111213`, `upgrade91112`, `upgrade911`, `upgrade910`, and the admission anchor `candidate9`. The immediate predecessor is already in the evidence and link. The remaining three middle hops are stored newest first.

| d | Action position | Retained evidence |
| ---: | ---: | --- |
| 0 | 13 | Direct evidence, predecessor predates enrollment |
| 1 | 14 | Evidence and link |
| 2 | 16 | Evidence, link and one hop |
| 3 | 19 | Evidence, link and two hops |
| 4 | 20 | Evidence, link and three hops |

For each pair the reverse anchor gives the exact next older image. The direct build-13 branch has no older authorized anchor. A missing, swapped, repeated, crossed or wrongly issued event must fail closed. Only controller setup strictly before enrollment may be skipped. At depth four, six deployment records consume six of the 20 requested changes. At most 14 intervening pre-admission setup events fit. The actual IC response may contain less. Truncation does not authorize assuming an anchor or treating a post-enrollment event as an initial install.

For the linked cases, clocks strictly order the original deployment before admission, the prior upgrades after admission, and the latest deployment after all prior upgrades. Deployment versions increase strictly from a positive initial version. The direct record carries the predecessor time without a linked initial version. For every path the latest deployment version must be positive and at most `before`. The one replicated activation check requires `after = before + 1` with checked arithmetic. When `before = u64::MAX`, no successor version is admissible. A successful record can advance a revision from 4,095 to 4,096. A stale repeat cannot reuse that edit.

## Mechanical evidence

The [final RSX report](target/checked-tests/report.json) passed against all [five pinned registry sources](sources.sha256) and 42 local manifest and Wasm files. Its SHA-256 is `34e4b449ab2e81b58a8abe582c2777b063fe5ddcdf61b5c98225d1ebd260331b`. The [release graph check](target/checked-tests/release-graph.log) matched 23 supported history images, 18 live edges and ten reverse anchors, including all five new terminal edges. Local run metadata may differ between directories.

The [earlier report](target/checked/report.json) and [original source pins](target/initial-sources.sha256) precede one added Rust test. Omitting that test in memory reproduced the exact earlier hash of the registry's rotation module. The model, arithmetic and graph logs match across the two runs. This proof stamps the source containing the test. Execution of native Rust tests is a separate check.

1. [Rotation.tla](proof/Rotation.tla) checks one attempt, all suffix lengths, local invalidation before the final commit, remote refusal and a duplicate after commit. A successful attempt changes the pin and advances the revision once. The [first design report](target/design/report.json) passed before registry implementation. It explored **2,040 distinct states**, ten reachability witnesses and eleven expected fault controls. The [longest witness](target/design/rotate/NeverFourth.log) commits the fifth upgrade and refuses a repeat. The [old-size fault](target/design/bad-Cap3/Safety.log) demonstrates why a two-hop middle array cannot represent this path.
2. [Rotation.smt2](Rotation.smt2) independently compares an unrolled inverse walk against all 15 explicit histories. The labels follow the [earlier registry model](../../services/registry/proof/DigestRotation.tla), with 21–25 in table order for the new terminals. [Z3 results](results.txt) include 20 unsatisfiable negations of safety obligations, one satisfiable witness per history plus one at full u64 limits, and 12 satisfiable weakened controls. [check.py](check.py) reruns the solver and refuses unknown, reversed, duplicated or truncated results.
3. [graph.py](graph.py) checks the named source tables and literal action shapes against an independent forward graph. The 230 inverse-table controls delete each anchor or redirect it to another supported image. A cycle, extra history or lost history fails the comparison. The source check is deliberately syntax-sensitive. It checks declared literals and selected call sites, without interpreting arbitrary Rust.

The model assumes truthful, bounded management observations and controllers that preserve observed facts through commit. The labels represent exact releases, without modeling cryptography. Remote reply validation, races and authority are abstracted to guard outcomes. The proof does not establish scheduling, live controller behavior, installed action encoding, replay interoperability, stable-memory compatibility, or universal implementation correspondence. Those require separate evidence on the actual images.

## Reproduce

Run from the repository root with the pinned builds and sources available. This run used cdk-rsx-cli 0.1.5, Java 21, TLC 1.7.4, Python 3.12.16, GNU sha256sum and Z3 4.15.4. The CLI chooses fresh proof output directories by default.

```sh
cd rangeswap/verification/rotation14
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The following checks also run independently from this directory. The Z3 check requires only the solver, Python and the local proof files.

```sh
sha256sum --check artifacts.sha256 sources.sha256
python3 -I -B check.py
python3 -I -B graph.py
```
