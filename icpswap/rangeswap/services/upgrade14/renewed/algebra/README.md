# Capacity during a registered C13 to C14 KEEP

[Capacity.smt2](Capacity.smt2) checks the integer arithmetic behind the
[upgrade inventory](../DESIGN.md) and [capacity checks](../room.mjs).
The supported C13 and C14 inputs agree on this arithmetic. [sources.py](sources.py)
checks eight files against each of ten local manifests for five upgrade pairs.
Seven files match byte for byte, including [capacity.rs](../../../../src/book/capacity.rs)
and [management.rs](../../../../src/management.rs). The sole change in the
eighth, [book/mod.rs](../../../../src/book/mod.rs), adds the owner activity module.
This comparison covers those files and manifests only.

## Why normalize

A successful mode change adds one history record. A single record can take a
whole admission out of the displayed capacity. The coordinator must validate
the raw global and caller values using the actual height of each observation.
Only then may it compare capacity computed at `records − modes`.
**Never use normalized capacity to admit work.** At 1,694,979 records and one
pending row, the log can cover one more ordinary row. One more mode record
removes that last row even though normalized capacity stays positive.

The converse also matters. An extra unrelated record can disappear in the
rounding. The coordinator must independently check the expected increments in
height, mode count and epoch, the tip and parent link, and preserve the rest of
the inventory. Equal normalized capacity alone gives no such guarantee.

## Scope of the checks

The model covers every integer observation within the following bounds after
the 32,768-row prefix. It allows extra observations that may be unreachable.
A satisfying example establishes arithmetic feasibility only.

* Admissions `n` include all lanes, up to 1,206,608 physical rows. Journal
  height `h` is at most 4,524,288 and at least `n + m` for `m` committed mode
  changes. Each modeled mode step increments both `h` and `m` by one with
  `m ≤ 255`. Other inventory stays fixed. The number `p` of unsettled rows is
  between zero and `n` and includes other owners. Caller funding alone is
  insufficient. This upgrade path requires zero pending funding for every owner.
* Ordinary work uses 4,000,000 records. Each row costs at most 30 under the
  accounting assumptions in Rust. Background work, 10,000 position exits and
  65,536 protected withdrawals reserve 2,304,961 records. The model checks
  equivalence of the saturating formula to the following independent expression.

  ```text
  min(max(1,000,000 − n, 0), floor(max(1,695,039 − h − 30p, 0) / 30))
  ```

  Positive room for `q` rows requires both budgets to fit. A mode step loses
  one row exactly when room was positive and the quoted rows consumed all
  remaining record space. With `k` steps the loss is at most `ceil(k / 30)`.
  The JS tests also exercise the earlier prefix rule of `32,768 − n`.
* A new caller needs a free owner slot and starts at high zero with eight
  attempts on each asset. An existing owner needs both allowances untouched
  and ordinary high strictly below `u64::MAX − 10,016` for expanded room.
  The terminal ID check assumes the last action consumes a right. The model
  checks the residual ID reserve for outstanding exits. The projected next ID
  saturates at the unsigned maximum for both final high values, so the original
  high and each renewal sequence remain separate evidence.
* Ordinary and two renewal lanes have distinct keys for every unsigned 16-bit
  owner index and 64-bit ID. The model checks that interval scans stay within
  one lane and owner, and exclude both allocation counters. It checks the
  one-based transaction, two cursor bits and both halves of the memo slot at
  the physical row bound. Renewal next IDs are at most 65,545 including the
  exhausted sentinel, independent of ordinary ID exhaustion.

These checks assume the implementation charges, observations and state
transitions described above. They do not prove reachability, authorization,
worker progress, compiler correctness or correspondence of all executable
paths with the model. Installed-state tests must check those observations.

## Reproduce locally

Inspect the inputs and run these checks from `rangeswap/services/upgrade14/renewed`.
The first command requires the prepared C13 and C14 source trees and manifests.

```bash
set -euo pipefail
python3 -IB algebra/sources.py
z3 -smt2 algebra/Capacity.smt2 | cmp - algebra/capacity.log
node --permission --allow-fs-read="$PWD" --test --test-isolation=none room.test.mjs
```

Z3 4.15.4 produced the [86-line transcript](capacity.log). Each named check
prints its label followed by one solver result. The 20 proofs ask for a
counterexample and require `unsat`. The 11 witnesses and 12 intentional
faults require `sat`. The controls include using the physical record budget,
ignoring another owner's pending row, dropping an owner or lane and truncating
the memo slot. Node 24.22.3 ran nine [unit tests](../room.test.mjs).
