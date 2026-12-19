# Full catalog pressure rehearsal

The [local PocketIC run](target/run.MK1YoVUi/report.json) passed a KEEP upgrade from a disposable fixture to the prepared V2 catalog. The release read the full catalog, published 10,000 staged positions from one pool, and restarted a different full staging map after a revision change. The installed release had none of the three population methods.

## State at handoff

| Retained data | Count |
|---|---:|
| Registered pool principals | 128 |
| Public fills | 5,161,536 |
| Published positions | 1,280,000 |
| Staged positions awaiting a terminal page | 1,280,000 |
| Preference keys | 65,536 |

The [fixture build](../build_pressure.py) copies the reviewed measurement sources into their own isolated directory. It adds [positions_seed.rs](positions_seed.rs) only there. The ordinary catalog sources stay unchanged. These hooks accept only controllers and belong exclusively in this disposable local test image. [The scenario](scenario.mjs) verifies denial to a noncontroller and checks that the counts and first membership are unchanged.

Each synthetic pool is registered through the public controller method against a distinct ledger pair. The read-only ledger modules answer name, symbol and decimals calls. The pool modules answer exact IC Wire requests for the terminal and restarted position pages. A controller-only update advances each synthetic peer's revision. The scenario compiles these WAT modules locally, verifies installed hashes and checks the pinned pool codec before importing it. No external registry, live ledger or user funds participate.

The first fill page is imported through ordinary inter-canister reads. The existing [growth fixture](../../index/test/growth_seed.rs) appends the remaining contiguous eight-row batches through the same admission checks. One source fills its million rows and 127 others fill their protected 32,768 slots. The position fixture calls the production `commit_page` method in batches of eight. Each fixture invocation processes 5,000 deterministic positions. It publishes the first 10,000 under the original owner, then stages 10,000 under a different owner. A terminal empty page is deliberately left outstanding for every source. The fixture calls the real `follow` transition for 512 distinct principals per pool.

## Release assertions

- The prepared release retains both pool-list pages, the published revision and staging cursor for every source. Staged membership is invisible. The original owner has 128 visible memberships. The staged owner has none.
- For every pool, counts, saved sequence, token totals, first and last fill, zero remaining capacity and the shared ceiling agree with the seeded values. These checks run before KEEP, after KEEP and after both refresh cases. A repeated acknowledgement succeeds and a gap fails. A caught-up poll succeeds while an additional fill on a full protected source is refused without changing its totals.
- The complete membership lists for all 512 preference owners are checked at each of those three boundaries. A new key fails at capacity. An existing owner can hide and restore one membership. Hiding does not free a key for another caller.
- Four bounded walks check every field of 10,000 rows each through 313 owner-index pages, with strict cursors, end-of-list and maximum-ID checks. These cover the original published map before and after KEEP, its completed replacement, and an unrelated map while a restarted scan remains unfinished.
- The first source requires an exact terminal request after ID 10,000 at revision 1,000,001. Publication replaces the 10,000-row visible map. Old revision reads fail and the previously staged owner gains exactly one pool.
- The second source advances from revision 1,000,001 to 1,000,002 while all 10,000 staged rows are present. Its WAT peer requires a restart from zero with a one-row limit. The older published map stays visible until a final empty page after ID 10,001 publishes that one new position. No superseded rows leak through. The remaining 126 pools retain their original publication and pending cursor.

## Measurements

The [raw observations](target/run.MK1YoVUi/profile.log), [checked summary](target/run.MK1YoVUi/verified.json) and [checksums](target/run.MK1YoVUi/checksums) accompany the report. The runner submitted 2,466 ticks. Figures below come from the simulated catalog's management `canister_status` response.

| Sample | Wasm heap bytes |
|---|---:|
| Empty fixture | 31,522,816 |
| 1 pool | 200,605,696 |
| 32 pools | 601,161,728 |
| 64 pools | 1,015,218,176 |
| 96 pools | 1,428,946,944 |
| 128 pools before KEEP | 1,842,872,320 |
| Restored release | 1,842,872,320 |
| After publication and revision restart | 1,842,872,320 |

The release reported 1,844,035,470 total memory bytes, zero stable bytes and 47,975,493,547 modeled idle cycles per day at the final sample. Catalog cycle balance decreased by 58,653,482 during the terminal page call and 65,965,374 during the revision restart call. The second interval includes fetching one position. These single observations include local execution and calls in the measured interval. They omit the other canisters' costs. Freeing the old maps did not shrink the observed Wasm heap.

This run combines all fixed row limits from the [arithmetic checks](../../../verification/catalog14_bounds/BOUNDS.md). Insertion is sequential and deterministic, owner keys have a particular distribution, policy history is empty and no unrelated requests contend for memory. Population accelerates repeated reducer calls. It cannot establish sustained network throughput, arbitrary allocator behavior, worst-case transient usage or a safe mainnet cycle reserve. The [separate continuity rehearsal](../continuity/README.md) covers an earlier real catalog upgrade with funded LP activity and retirement.

## Reproduce locally

Use this directory, the previously prepared artifacts and local binaries only. Inspect the scripts and the [isolated build procedure](../build_pressure.py) before use. The rehearsal below consumes already built images. It needs Node.js with native TypeScript support, WABT, cdk-rsx 0.1.5, PocketIC, the reviewed index test dependencies and the local generated `target/expanded8` pool codec.

```sh
set -eu
export CARGO_NET_OFFLINE=true
export POCKET_IC_BIN="$(command -v pocket-ic)" POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export PRESSURE14_FIXTURE=a62cafb58158cc04fab9827c3c5a256102763b2d43828fc1c6a9e4ee769dae11
idx="$(cd ../../../target/index && pwd)"
fixture="$idx/catalog-growth-v2-pressure"
release="$idx/catalog-growth-v2/build"
printf '%s  %s\n' \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" \
  2273d262bb67dc4273f8464ddbc4e7b518af9be90d0fab445f0bd4e2320ad9fd "$(command -v wat2wasm)" \
  6ca3268e7ed6a457c4696030d8d8ec49162bc49f8c0b68a932d10542a9bce0d5 positions_seed.rs \
  dfa445f8e6400ac23a3ab526e2444388967bd6f7611bad52a271149520c20800 scenario.mjs \
  548de1c11f16076f7c7810907451a08300e89af84a39bdbfcccf0880e96e0daf "$fixture/catalog.manifest.json" \
  "$PRESSURE14_FIXTURE" "$fixture/catalog.wasm" \
  86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a "$release/catalog.manifest.json" \
  4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161 "$release/catalog.wasm" \
  | sha256sum --check
test -e node_modules || ln -s ../../index/test/node_modules node_modules
test "$(realpath node_modules)" = "$(realpath ../../index/test/node_modules)"
mkdir -p target
out=$(mktemp -d "$PWD/target/run.XXXXXXXX")
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
printf '%s\n' "$out"
cdk-rsx upgrade rehearse \
  --baseline "$fixture/catalog.manifest.json" \
  --candidate "$release/catalog.manifest.json" \
  --scenario "$PWD/scenario.mjs" --pocket-ic "$POCKET_IC_BIN" --output "$out/report.json" \
  >"$out/profile.log" 2>&1
```

Expect `status = PASS`, a matching compiler policy, one verified KEEP stage and the final `PRESSURE14_FILLS` and `PRESSURE14_PREFERENCES` checks in the log. The scenario checks both installed module hashes. The recorded report SHA-256 is `86ea030bbc88d05e875dd867f0ef41447a38d12fe84f0d4af8ee03b62df799fa`.
