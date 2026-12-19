# J17 owner activity bounds

This supplement checks the arithmetic behind [owner_activity](../../src/book/owner_activity.rs) for [resuming from activity](../../../SPEC.md#8-track-settlement-and-recover-interrupted-work). It covers owner isolation, the order of ordinary and renewed withdrawals, bounded filtering, stable membership across appends and safe continuation at numeric limits.

**Follow a nonempty `next` even if `rows` is empty. Stop when `next` is empty.** A new call with empty `through` starts again from the newest admissions. Reuse a cursor only with the same pool, owner and filter. The cursor fixes remaining request membership under append-only admission. A later page can show a newly settled row or skip it in pending-only mode. Restart for newly admitted operations or refreshed payment status.

## Contract and example

The [query](../../src/book/owner_activity.rs) takes `through: Vec<u64>`, `limit: u8` and `pending_only: bool`. It uses the message caller. An anonymous or management principal, an uninitialized pool, a length other than zero or three, or a limit outside 1–32 returns `None`. A valid caller without an account gets an empty scan. Empty input defaults to three inclusive `u64::MAX` values. Explicit `[0,0,0]` selects nothing. The three cursors in order belong to ordinary requests, renewal with `zero_for_one = true`, and renewal with `zero_for_one = false`.

Suppose the caller's newest four physical transactions are as follows. Other owners may occupy the omitted slots.

| Transaction | Lane | Request | Settled |
| ---: | --- | ---: | --- |
| 102 | Renewal false | 1 | Yes |
| 101 | Renewal true | 2 | No |
| 100 | Ordinary | 991 | Yes |
| 98 | Renewal true | 1 | Yes |

For a pending-only limit of one, the first scan examines transaction 102, emits nothing and returns `[991,2,0]`. The next scan emits 101 and returns `[991,1,0]`. A newly appended false renewal 2 stays outside that continuation. A new query with no cursor can include it. Ordering uses physical slots even when IDs coincide, jump or reach `u64::MAX`. Each emitted item includes `transaction = slot + 1` and the existing [OperationEntry](../../src/owner_history.rs).

## Evidence

The [RSX design run](target/final-design/report.json) and [full proof run](target/checked/report.json) both passed. The full local report SHA-256 was `02b0b868ad6bbda163d348a671d2a6c7e2f34954f8f15f9adc519c7bf853725e`. Run metadata can vary. The Z3 transcript SHA-256 was `4ff2085fca5a3241e763c9d774805e4a707e5a886df24103711bd5f8b16ff2dc`.

* [Activity.tla](proof/Activity.tla) checks one owner or visitor per scan against an independent descending slot selection. There are nine initial rows, two optional appends between pages, ordinary gaps, repeated IDs across all three lanes, one or two inspections per valid page and fixed settlement flags. TLC reached **636 distinct states** and eight witnesses. Eight deliberate faults each violated `BoundedMerge`. They leak an owner, choose by ID, repeat a skipped row, end on an empty page, charge only visible rows, carry raw caps through an append, expose zero-based slots, or accept invalid input.
* [Activity.smt2](Activity.smt2) uses quantifier-free linear integer arithmetic with explicit type bounds. The [transcript](results.txt) has **46 unsatisfiable negations of safety properties, 11 satisfiable witnesses and 20 satisfiable fault controls**. [check.py](check.py) recomputes it, checks the exact labels and results, and rejects truncated, duplicated, unknown or reversed results.
* [walk.py](walk.py) checks two implementations of the arithmetic against a direct scan of physical slots. One advances by the selected ID minus one. The second uses cached reverse iterators over inclusive base ranges as in Rust. Both agreed on **2,304 walks and 9,710 pages**, including **3,500 empty pages with a continuation**. Every valid limit, both filters, neighboring users, an empty owner, a new lane after the first page, sparse cursors and maximum IDs are included. Seven malformed requests were refused. Fixtures are synthetic ordered indexes. Their funding and renewal prerequisites are outside this comparison.
* [Source hashes](proof/sources.sha256) bind the reviewed query, owner projection, admission paths and capacity constants. This directory performs local modeling, hash checks and calculations. It does not execute the Rust tests, install a canister, call a ledger or make a claim about a deployed image.

## Arithmetic and correspondence

**P01–P09 and P41–P44.** The [ordinary key](../../src/book/index.rs) uses an unsigned 16-bit user index shifted by 64 and the request ID in the low bits. [Renewals](../../src/book/renewal.rs) add bit 127 and use bit 80 for the false lane. No fields overlap. Even allowing every u16 user, keys stay below `TOTAL = 2^128 − 2` and `USED = 2^128 − 1`. Every positive ID is in exactly one owner's lane. The proof assumes a stable one-to-one mapping from caller principals to user indices and a consistent append-only index. A cursor confers no authority.

The Rust reverse iterators cover `base..=base | cap`. [Ordinary](../../src/book/mod.rs), [liquidity](../../src/book/lp.rs) and [renewal](../../src/book/renewal.rs) admission reserve ID zero. Under this invariant, including the base is equivalent to scanning positive IDs through the cap. A zero cap yields nothing. Counterexample C19 shows why admitting zero would break the equivalence. There is no need to evaluate `cap + 1`.

**P10–P13.** The [ordinary limit](../../src/book/capacity.rs) is 1,000,000 ordinary rows plus 10,000 live-position exits and 2 × 4,096 × 8 withdrawal rows, or 1,075,536. Renewals add 2 × 4,096 × 8 protected rows and 65,536 shared rows. A single renewal sequence can use at most 65,544 IDs. The physical limit is **1,206,608 rows** with at most 1,206,610 request-index entries including the counters. Valid slots are 0 through 1,206,607. Their one-based transaction numbers fit u32. The maximum is a global ceiling, irrespective of how much one owner can actually use.

**P14–P29.** Lane IDs grow strictly with admission slot. Gaps are allowed. The greatest ID under each cap therefore also has the largest remaining slot in that lane. Physical slots are unique. Selecting the largest of the three heads gives the newest remaining admission. Removing that one via reverse iteration is equivalent to reducing its cap to `id − 1` even when filtered. Only positive IDs are consumed, so this subtraction is safe. Every other retained candidate remains eligible. The next maximum transaction strictly decreases. Induction over the number examined gives descending, duplicate-free coverage of the original cut.

At a page boundary normalize every cap to the ID of its actual remaining head, or zero when absent. Untouched lanes also need normalization. Every older remaining ID is no greater than this head. Later appends have IDs greater than the original lane high and cannot enter a normalized continuation. The [CarryRaw trace](target/checked/bad-CarryRaw/Safety.log) demonstrates a previously empty lane gaining an operation between calls when raw caps are retained.

**P30–P40 and P45–P46.** One iteration examines one row. The [settlement predicate](../../src/book/memory/v1.rs) requires the decision and absence of reserved, sent, fee-held or disputed legs. Pending-only filtering changes emissions without changing inspection cost. For a stable cut with `r` rows, the page consumes `min(r, limit)` and returns three normalized IDs exactly when work remains. Across the physical ceiling at limit 32, at most **37,707** calls can examine rows. With any legal limits, each nonterminal page reduces the remaining count by at least one.

The query can make up to 99 calls to `peek` across three iterators, including the final heads. Cached peeks, including cached end-of-range results, require at most three initial underlying probes and one replacement per inspection, or **35 underlying probes**. This counts logical iterator advances and exhaustion checks. Tree-node visits, serialization, workflow lookups, instruction consumption, network behavior, certified responses and payment correctness require separate evidence. TLC and Z3 establish the stated model properties under the listed assumptions. General implementation correspondence remains unproven.

## Reproduce locally

The [RSX plan](proof/verification.toml) uses cdk-rsx-cli 0.1.5, Java 21, TLC 1.7.4, Python 3.12.16, GNU sha256sum and Z3 4.15.4. From the repository root with these local dependencies and the pinned Rust sources available, run the following. Omitted proof output directories default to fresh local paths.

```sh
cd rangeswap/verification/owner_activity_bounds
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The full plan runs these checks as well. They can be repeated independently from this directory.

```sh
sha256sum --check proof/sources.sha256
python3 -I -B check.py
python3 -I -B walk.py
```
