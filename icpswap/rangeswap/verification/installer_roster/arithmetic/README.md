# Installer limits and session continuity

[The model](Roster.smt2) independently checks the [installer roster design](../DESIGN.md) by integer and array reasoning. The [saved Z3 output](results.txt) contains 54 results. Each named line is followed by the expected solver verdict.

| Labels | Expected | Meaning |
|---|---|---|
| P01–P09 | `unsat` | No counterexample to the constructive run steps |
| S01–S25 | `unsat` | No counterexample to an initialization, induction or safety claim |
| W01–W10 | `sat` | A boundary case is possible from a state satisfying the scalar invariant |
| C01–C10 | `sat` | A deliberately weakened check admits the displayed error |

## What is proved

The first run starts with a configured, empty installer. The owner uploads a single 8-byte image, seals it and obtains a separate approval. This sequence advances any version below 16 by exactly one. Starting at version 16, an authorized controller can alternate the second uploader through all 65,536 changes while retaining every approval. Every original request still matches its own receipt at this boundary. A separate run pairs a new upload with an exact clear. For any prior high water mark below the largest unsigned 64-bit integer, this advances the session once without taking an approval slot. At that maximum a further upload cannot wrap the counter.

These are mathematical inductions over a free index. They do not execute billions of simulated calls. Unused array entries stand for inaccessible storage. Each new append uses the next free index. The comparison of the two arrays in P05 uses an arbitrary index, covering every element. Validity of linked receipts and retained versions in S04–S06 likewise uses an arbitrary occupied index. The actor check, exact observation including pending state, preserved receipts and blocked approval of a revoked owner's image all have separate obligations. An exact approver clear remains possible with a full roster history provided dispatch is running. It still needs an authorized caller to act.

Boundary examples and fault controls need only a predecessor satisfying the stated invariant. They do not establish reachability from the empty state. A weakened check is local to the specified error in each control. No implementation was deliberately changed.

## Scope

The model projects each approved image to its session ID. It represents the target, registry and approver together as a fixed deployment identity. It assumes authenticated actors, valid principal classification, matching bytes and digests, atomic writes, and correct storage access. It permits an abstract owner append or seal when the arithmetic allows it. Real checks on exact chunk data and digests belong to the service. Refusals and exact replays leave the modeled state unchanged. Their numeric response codes and Wire encodings need installed tests.

The 64 MiB image bound covers 16 logical payloads of at most 4 MiB including any pending image. It excludes receipts, metadata, unused allocation capacity, temporary copies and runtime overhead. Exhaustion of the 65,536-entry history prevents **new** roster changes, including a further revocation. Plan migration before that boundary. The model establishes no availability guarantee or physical memory, latency or cycle budget.

## Recheck locally

Run from this directory after inspecting the SMT file. Z3 4.15.4 produced the recorded output.

```sh
set -euo pipefail
z3 Roster.smt2 | cmp - results.txt
sha256sum Roster.smt2 results.txt
```

| File | SHA-256 |
|---|---|
| `Roster.smt2` | `7d399e8b89d78e751540d3ff478cdd660668b68b53ca9dc5e05f8483bcdcca71` |
| `results.txt` | `0ad8abbb37e950d3f63cb0bdd4aebc36d360351ecfb7bff1ac4dbfa44970b359` |
