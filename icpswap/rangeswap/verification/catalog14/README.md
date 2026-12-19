# Catalog growth through 128 pool generations

[Discovery, position lookup and export](../../../SPEC.md) share a catalog that keeps entries after retirement. This design covers registration and paging as the pool limit grows from 64 to 128. A catalog entry is a discovery hint. Confirm ownership and any withdrawal against the original pool.

## Behavior to preserve

* KEEP must retain the old pool keys, published and staged position data, preferences, fill sequence and saved prefix. A new generation gets a distinct pool principal. The historical pool remains directly addressable.
* The commit turn rechecks the pool count, principal uniqueness and live pair plus tier. Two in-flight registrations can have valid initial observations. A race for the final slot can commit only one. Duplicate principal and duplicate live pair races still need refusal even with space for two.
* Retirement stops live pair resolution and leaves the original position snapshot available. A replacement with the same pair and fee requires a different principal. The retired principal still consumes a catalog slot.
* Hiding changes presentation only. Checked removal needs an empty ownership response for the caller and a matching preference version. A later preference supersedes the pending request. A removal through revision 8 suppresses the retained revision 7 hint. A newly published revision 9 carrying ownership can show it again. Publication, ownership or transfer availability on a live or retired pool is governed separately.
* For `owner_pools_page(owner, after, limit)`, an invalid principal or limit outside 1–64 yields no page. With a valid request, examine up to the limit of keys strictly after the cursor in principal order, then filter those keys for the owner. Return a continuation equal to the last examined key exactly when greater keys remain. **An empty visible page can have a continuation.** Stop only when it is absent. If the catalog or preferences change while paging, a new walk is needed for a fresh view.

For example, with 128 registered pools and the owner's memberships only in the second half, a limit of 64 yields an empty first result with the 64th principal as the continuation. The next call returns the other 64 pools and has no continuation. A principal key is distinct from a count or array index.

## Model coverage

The [expanded design report](target/complete/report.json) passed with **17 reachability witnesses and 18 expected fault detections**. Its SHA-256 is `89219f457f2d57d37c2198d8e1853ac7fa86010e52481c3145ae09cd1aff254d`. The [registration model](target/complete/catalog.log) checked 125 distinct states. The [full paging model](target/complete/pages.log) checked 8,144 distinct states. The [last-slot](target/complete/bad-Last/Safety.log), [duplicate principal](target/complete/bad-Duplicate/Safety.log) and [duplicate pair](target/complete/bad-Pair/Safety.log) counterexamples all fail in the second callback, after a competing registration has committed.

The [RSX plan](proof/verification.toml) uses two TLA+ models. Both model a stable listing during an individual traversal. Neither assumes every network call eventually returns.

1. [Catalog.tla](proof/Catalog.tla) scales two old entries to four total entries. Principal labels 32, 64, 65, 90, 110 and 128 stand for distinct ordered keys. Keys 32 and 65 share one pair and tier. Keys 90 and 110 compete for another. Both callbacks of each race begin from the same observation. Either distinct callback can finish first. The second commit uses the SDK's ICRules commit operation. The model retains a representative position, a staged row, a hidden membership, two fills and one saved receipt. It exercises a full refusal, races, retirement, replacement, hiding, checked removal, superseded removal, republishing and pagination.
2. [Pages.tla](proof/Pages.tla) uses **128 actual ordered keys** with a gap after key 64. It explores all 64 valid limits plus 0 and 65, four visibility patterns, an invalid caller and four starting cursors. The starts cover the beginning, key 64, the gap and the end. An independent cumulative count checks each selected rank interval. The smaller model also checks the exact ordered row sequence. The terminal zero in the large model represents absence of a continuation.

The [pre-implementation design report](target/design2/report.json) passed before the service change. Its SHA-256 is `6eed0635527d69bb47d1e828eebc6afd8d0bfe094c118cc09c8cbae349ad206f`. The [initial model inputs](target/pre-implementation/proof/verification.toml) are preserved. That run checked 125 states, 11 witnesses and 11 faults. The expanded plan forces stale capacity and duplicate controls to fail specifically at the second callback. It adds direct controls for overfilling a full V2 catalog, replacing an active pair, recycling a retired key, removing a nonempty membership, and invalid or truncated pagination.

## Limits

This is design evidence only. Authority, identity checks, canonical pair formation, trustworthy registry records and consistent external ownership responses are assumed. The models abstract ledger and pool calls, IC time, late data beyond the preference version race, source observation monotonicity, resource exhaustion, and concurrent edits during a multi-call read. A fixture represents the retained export prefix without reimplementing [feed accounting](../../services/index/proof/Feed.tla), [snapshot publication](../../services/index/proof/Snapshot.tla) or [fill admission](../../services/index/proof/Growth.tla). The intended fixed allowances remain 65,536 preferences, 10,000 indexed positions per pool, 32,768 protected fill rows per pool and 967,232 shared rows. Separate arithmetic, storage and installed checks must cover those limits. No deployment, upstream code, or service test scripts run here.

## Reproduce locally

The reviewed plan uses cdk-rsx-cli 0.1.5, Java 21 and TLC 1.7.4. Run from the repository root with these local dependencies. Output directories must be fresh. Omitting `--out-dir` selects a new local directory.

```sh
cd rangeswap/verification/catalog14
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
```

To repeat the initial scaled-only design, run those two RSX commands from `target/pre-implementation` with the same environment. The doctor checks prerequisites. The design check runs only the two models and their deliberate faults in the expanded plan. A fault passes only when the expected invariant violation is reached.
