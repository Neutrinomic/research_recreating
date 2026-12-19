# J19 fee receiver at 128 routes

**The maximum per uninterrupted automatic cycle is 385 commands for a manually populated desk, or 384 when all live routes come from a single V4 registry.** The 512-slot command ring can hold either entire cycle. The 385-command case can evict one predecessor receipt immediately after a KEEP of a full 128-slot V3 ring. A full table can also run close to the default reference-price deadline.

This local supplement covers [V3 storage](../../services/fees-v3/src/desk/memory/v1.rs), the [V4 desk](../../services/fees-v4/src/desk/mod.rs), its [KEEP conversion](../../services/fees-v4/src/desk/upgrade.rs) and [registry paging](../../services/fees-v4/src/peers/listing.rs). It verifies arithmetic under the assumptions below and tests the actual generated method descriptors with a local codec. It contains no installation, signing, network access, transfer, upgrade or payment simulation.

## Reproduce

Run from the repository root with the filed artifacts present. This run used cdk-rsx-cli 0.1.5, TLC 1.7.4, Z3 4.15.4, Python 3.12.16 and Node 24.22.3. The commands require Java and GNU sha256sum. The CLI chooses a fresh proof output directory when none is specified.

```sh
cd rangeswap/verification/routes14
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The full check also runs the following independently reproducible checks. The first requires the pinned local builds. The Z3 check requires only this directory, Python and Z3.

```sh
sha256sum --check proof/sources.sha256
python3 -I -B check.py
node frames.mjs
```

[Source and artifact hashes](proof/sources.sha256) record both fee builds, selected implementation files and the V4 registry. The exact Wasm digests are shown below. The checker reads the Wasm as bytes only. The V3 and V4 generated JavaScript codec files are byte-identical. [frames.mjs](frames.mjs) verifies hashes before importing the reviewed V3 codec and reads descriptors as data.

| Wasm | SHA-256 |
| --- | --- |
| Fee V3 | `41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7` |
| Fee V4 | `dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89` |
| Registry V4 | `c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4` |

The [design report](target/final-design/report.json) and [full local report](target/checked/report.json) passed. The full report SHA-256 was `150b6cfbed1de576c5177df2fe9476183f97141015386a65b65840c3e516d4d5`. Local run metadata varies across proof directories.

* [Walk.tla](proof/Walk.tla) explored 5,654 distinct states, reached all seven witnesses, and detected all five faults in [verification.toml](proof/verification.toml). Faults narrow the doubled count, forget the end marker, wrap the public byte, retain the old window, or resurrect an evicted ID. The model fixes the two full schedules below, starts with zero or 300 prior completions and allows waiting. One selection can be pending. Completing it takes one abstract step. The Rust scanner coalesces skipped offsets into the same call.
* [Routes.smt2](Routes.smt2) uses quantifier-free linear integer arithmetic with division and remainder. The [transcript](results.txt) contains 50 unsatisfiable negations of safety obligations, eight satisfiable witnesses and 20 satisfiable weakened controls. [check.py](check.py) reruns the solver and rejects an unknown, reversed result, duplicate label and truncation. Controls demonstrate errors in the weakened assumptions or arithmetic. They do not establish that the released application exhibits those errors.
* The descriptor check preserves all V3 methods, constructor and types. It detects only the new `route_cursor` query, round-trips every offset from 0 to 256 and exercises 485 list counts. Each of five maximum-length fixtures is refused on both encode and decode when its byte budget is reduced by one.

## Walk and width assumptions

Take a fixed table of `n ≤ 128` valid retained routes. Each has two different token principals, and ICP and ICS differ. A live route is both active and listed. For this walk the receiver is configured, discovery succeeds if needed, there are no cancellations, forced restarts, table changes or unrelated manual commands, and each pending command eventually reaches a terminal result. Selecting a command does not imply a positive amount or a successful payment.

* **S01–S08, S46, S50.** Count, room, listed count and route index fit a byte. Compute `end = 2 × n` in at least 16 bits. Offset `i < end` identifies route `i div 2` and side `i mod 2`. At capacity, 255 is the final side and 256 the exclusive end. The [V4 owner](../../services/fees-v4/src/desk/memory/v2.rs) stores a separate end bit and projects `min(i,255)` through the old State. Use `route_cursor()` for the exact value, and check phase and active command separately. Independent queries can observe different instants. All valid V3 cursors are at most 64.
* **S16–S22.** At most two claims are selected per live route. Phase 3 selects the first eligible 3,000 ppm X/ICP route for each X other than ICS or ICP. For any one X, the selected count stays equal to the indicator that at least one match has been seen. The route has only one eligible input side. Phase 4 selects at most one ICP to ICS bridge and phase 5 at most one ICS governance transfer. Each stops its scan at the first match. Four phases inspect at most 1,024 side offsets, excluding earlier-route comparisons, peer calls and polling.
* With `L` live routes, `X` distinct eligible other inputs, optional bridge `B` and governance transfer `G`, there are at most `2L + X + B + G ≤ 3L + 1` selections. The bridge needs a separate route from every X. If ICS occurs, it also occupies a route outside the X set. Each selected conversion or transfer consumes a distinct input identity. A registry-only schedule has at most 128 such inputs by the [registry token cap](../../services/registry/src/book/memory/v2.rs) and [admission rules](../../services/registry/src/book/mod.rs). Disabling a token preserves its slot. A manually populated table has up to `2L` separate token principals. The 128-token bound assumes authenticated listings from the specified registry and valid retained state.

| Constructive table | Distinct tokens | Claims | X conversions | Bridge | Transfer | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 127 different X/ICP pairs and one ICS/ICP, all 3,000 ppm | 129 | 256 | 127 | 1 | 1 | 385 |
| 126 different X/ICP pairs and one ICS/ICP at 3,000 ppm, plus X0/ICP at 500 ppm | 128 | 256 | 126 | 1 | 1 | 384 |
| 128 disjoint manual pairs without ICP or ICS, with other claims enabled | 256 | 256 | 0 | 0 | 0 | 256 |

Both full conversion schedules enable both optional phases. The model chooses one token ordering and places the bridge last. Reversing sides changes the matching offsets while preserving these counts. See the separate [native owner tests](../../services/fees-v4/src/root/growth.rs) for actual command slot handling.

## Registry consistency and time budget

**S09–S15, S38–S40.** The [registry](../../services/registry/src/book/mod.rs) returns the next up to 32 phase-3 entries in strictly increasing creation order after the supplied key. Gaps are allowed. Use the last key directly, including at the u64 maximum. The proof assumes a truthful complete prefix at each read, sequential calls to the same pinned registry and a nonwrapping [Rechain record count](../../services/registry/src/book/growth.rs) that increases on every relevant change. The height check alone cannot detect fabricated replies or a replaced history.

A short first page is one complete observation. A full first page is discarded and the scan restarts between two equal nonzero record counts. It may now see fewer entries. At capacity there are four full pages and a one-entry probe that must return empty. This costs up to eight calls including the compatibility read and two heights. At 25 seconds each, nominal timeouts sum to 200 seconds. Total overhead must remain below 40 seconds to fit strictly within the 240-second lease in the worst case. Scheduler and callback delays can exceed that. The generation check remains necessary on return.

A registry page count alone cannot guarantee room. With `old` retained pools, `offered` listed pools and `common` matching identities, require `old + offered − common ≤ 128`. Evaluate the sum in a wider type or compare new identities with free space. For 32 old and 128 offered, all 32 old must recur. A single missing one would need a 129th slot. Refresh stages a private copy and rejects changed identity fields, an oversized union or an invalid listing. Unlisted old routes consume space. A failed refresh leaves prior routes retained and the listing unavailable for ordinary conversions.

## Completion, migration and timing

**S23–S32, S40–S45.** Let `a` denote completed commands at KEEP and `d ≥ a` subsequent total completions. Preserve IDs in `(floor,d]`, where `floor = max(0,a−128,d−512)`. Relocate each retained ID `j` from `(j−1) mod 128` to `(j−1) mod 512`. The two mappings are injective on their respective retained intervals. A new completion overwrites a visible slot exactly when that slot is evicted. Previously gone IDs remain unavailable to log and retry lookup. Other retry guards still apply.

V3 at 32 routes selects at most 97 commands. A full V3 window plus 384 new commands fits exactly. One more advances the floor once. Read `logs` or `events` after the last returned ID. Each page contains at most 32 entries. At limit 32 a stable history takes at most 16 populated pages and possibly an empty final probe. Filtering can reduce the output. The earliest visible ID is zero for no completions and otherwise `floor+1`.

Budget 385 available completion IDs for the largest uninterrupted cycle. Each begin and successful worker take also needs generation headroom. With initial generation `g` and `t` successful takes, require `g+1+t ≤ u64::MAX` absent recovery. Recovery and invalidation can consume additional generations. Checked arithmetic prevents wrapping. Exhaustion can stop work. Phase transitions and the phase-2 wait can return false from `advance` even though the walk is unfinished.

**S47–S49 and W07–W08.** In an ideal successful path, each claim takes two [worker turns](../../services/fees-v4/src/lib.rs). Each conversion takes seven, covering wallet preparation plus submit and confirmation for deposit, swap and withdrawal. Transfer takes one. With immediate wallet results and each pool result ready on its first status check, active commands use at most 1,409 turns on the manual schedule or 1,402 on the registry schedule. Discovery, phase endings, waiting, extra polls, ambiguous receipts and recovery are separate.

A different ordering exposes a time risk. Place the bridge first so its sample is taken at the first claim. Assume exactly one automatic worker turn every 60 seconds, a 1,800-second delay, 86,400-second maximum age, both optional phases enabled and the 385-command full schedule. Automatic work and both optional phases must be explicitly enabled. After 512 claim turns, the next turn enters phase 2. Thirty intervals later conversions begin. The 127 X conversions use 889 turns, one phase-end turn enters phase 4, and three turns precede bridge swap submission. Its sample age can reach **60 × (512 + 30 + 889 + 1 + 3) = 86,100 seconds**. Only 300 seconds remain. Six extra one-minute polls would reach 86,460 seconds and fail [price protection](../../services/fees-v4/src/protection.rs). Even exactly at the age boundary the exclusive pool deadline is only one nanosecond later. A late submission can therefore fail after depositing. Check custody and the corresponding terminal receipt before considering recovery. These are conditional timing examples. No fairness, settlement, throughput or deadline guarantee follows.

## Wire budgets

**S33–S38, S42–S43, S46.** Counts include a one-byte empty root extension, plus one count byte up to 127 items or two at the larger tested counts. A principal costs up to 30 bytes including its length. The modeled maxima charge integer fields at their type widths, with the route fee bounded by 999,999 ppm. Fixtures exercise conservative encodings and can contain values that business rules would reject.

| Reply | Rows | Maximum bytes per row | Maximum reply bytes |
| --- | ---: | ---: | ---: |
| routes | 128 | 137 | 17,539 |
| tokens, manual | 256 | 30 | 7,683 |
| tokens, registry only | 128 | 30 | 3,843 |
| logs or events | 32 | 289 | 9,250 |
| registry pools, declared integer widths | 32 | 174 | 5,570 |
| registry pools, supported tiers and spacings | 32 | 168 | 5,378 |

`route_capacity` uses at most 19 bytes, `growth_capacity` 57, and `route_cursor` three. A maximum-key `pools` request uses 13 bytes. Across a successful bracketed listing with the compatibility page, conservative aggregate response bytes are at most 27,966. This is a sum across separate calls. The generated list method response limit is 2 MiB. The receiver separately caps each registry page at 16 KiB, 8,192 nodes and 256 KiB decoder allocation. A full `routes` reply can exceed that peer byte limit.

The decoder arithmetic assumes a conservative `16 + 128 × rows` nodes and `17,344 + 6,704 × rows` allocation units, reaching 231,872 units for 32 entries. The latter envelope follows the [pinned 64-bit decoder fixtures](../../services/fees-v4/src/peers/page_limits.rs) with three 10–29 byte principals of equal width, a 29-byte creator and 32-byte hash. A 128 KiB allowance can refuse this page. The JavaScript check measures wire bytes only. These calculations do not certify every possible decoder implementation, malformed response, heap use, instruction count or cycle cost. Universal correspondence between the abstract model and deployed behavior remains outside this proof.
