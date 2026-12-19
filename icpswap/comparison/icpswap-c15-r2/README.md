# ICPSwap and RangeSwap · verification review

[Open the formal evidence](../../info/index.html#cmp-formal) · [Audit all twelve scores](../../info/index.html#cmp-audit) · [Original judgments](../../info/index.html#cmp-scores) · [Reusable scoring guide](../../info/RSX-SCORING.md)

This is a retrospective review of [R1](../icpswap-c15-r1/README.md) using the same two products and local observations. The [R2 plan](plan.json) identifies the original plan digest in `planSHA256`. The digest of R2 itself is `19c8ff0c89c4ff8a3eeb21d45e6356f6eff8c753d91b86a14869ebc46cd21b54`. The report keeps the first three reviewers’ submissions and measurements intact. R2 gives no replacement overall percentage.

The [review records](assessments) preserve the R2 level pairs and public comments, edited for length and scope. Astra, Fable and Neon agreed on five of seven claims. Each recorded zero for all seven on the pinned ICPSwap tree. For RangeSwap they agreed on payout induction and bounded checks for a price step, record delivery, claim history and registry rotation. Two claims have no combined RangeSwap level. The report preserves all original submissions alongside later checks. This review covers local artifacts only.

## Why the first verification score looked high

All three reviewers recorded `11100` for ICPSwap and `11110` for RangeSwap. R1 asked about the availability of artifacts. The first point was for repository fixtures, the second for a local installation receipt and the third for paired state checks. The comparison produced the latter two for both products. RangeSwap earned a fourth point for detecting a deliberate error in a formal model. No point was available specifically for induction. Neither side earned the fifth point for qualified implementation evidence.

The original arithmetic reproduces. These are the contributions from the two sets of median scores, before dividing by 96 and scaling to 100.

| Basis of rating | R1 criteria | Weight | ICPSwap earned | RangeSwap earned |
|---|---|---:|---:|---:|
| Design and API | C01, C03, C06, C07, C08, C12 | 54 | 39 | 54 |
| Artifact availability | C04, C05 | 20 | 12 | 18 |
| Scored directly from paired runs | C02, C09, C10 | 22 | 17 | 19 |
| Unmeasured scale and rollover | C11 | 4 | U | U |

Neon flagged the checklist weight. Checklists account for 86 points by format. Of those, 74 come from design and artifacts and 12 come from the C02 trade fixture. Numeric thresholds for latency and cycles account for another ten points. This explains why 22 points in the table depend on paired measurements. The original C04 masks confirm that nobody awarded the exact-build qualification point.

The original index is 70.8 and 94.8. The 24.0-point difference includes 15.6 points from source and API judgments. The paired outcomes cover six of 22 journeys. Two more appear during setup and 14 lack paired outcomes. These are three different quantities. See [the scope of each criterion](scope.json), [the local runs](../icpswap-c15-r1/runs.jsonl) and [the paired adapter](../icpswap-c15-r1/bench/active.mjs).

## What was formally checked

The [results](results.json) are reduced from local solver and TLC output. They include input hashes, solver outcomes, witnesses, fault actions and two traces of the same competing spend. The customer-facing text appears in [scope.json](scope.json). Level numbers are per-property evidence labels. Mathematical generality and implementation coverage are separate dimensions. No averaging across claims is meaningful.

| Claim | Reproducible evidence in RangeSwap | Boundary |
|---|---|---|
| Payout | [Z3 induction](../../rangeswap/math/Payout.smt2), early timeout release refuted | One gross leg, truthful evidence, fixed fee and one dispatch |
| Vault | [Z3 induction](../../rangeswap/math/Vault.smt2), preservation fails on a faulty spend | Two owners, one token. The control attacks the spender’s own hold. The original model separately checks that the other account stays unchanged. |
| Swap step | [1,080 states](../../rangeswap/proof/PriceStep.tla), five witnesses, one control | One step at scale 16, fee 1/10 |
| Delivery | [50 states](../../rangeswap/services/journeys15/proof/IndependentDelivery.tla), six witnesses, eight controls | Starts after settlement |
| Claim history | [176 states](../../rangeswap/services/protocol-claims/proof/ProtocolClaims.tla), 11 witnesses, 13 controls | A credit and a public entry can precede a ledger transfer |
| Pool KEEP with bound receiver | [526 states](../../rangeswap/services/collector15/proof/Collector.tla), 15 witnesses, 20 controls | The model preserves credit and creates a hold after KEEP. A hold already pending at KEEP is a stronger statement. |
| Registry rotation | [2,308 states](../../rangeswap/services/protocol-claims/registry/proof/Rotation.tla), 14 witnesses, 13 controls | One active creation and truthful bounded observations |

For the vault, both solver paths use funding of 4,000, a fill of 3,015, an available balance of zero and a new one-atom spend. The correct guard blocks it. The altered guard moves one atom from the reserved refund into inventory, leaving 984 held. Aggregate balances still reconcile. Other unconstrained balances can differ between solver witnesses. [The control runner](../../rangeswap/tools/check_vault.py) checks for an invariant violation and a separate reachable trace.

For the upgrade, [the installed protocol-claims scenario](../../rangeswap/services/protocol-claims/README.md) did carry seven reserved atoms across KEEP. [The separate collector rehearsal](../../rangeswap/services/collector15/README.md) had a case with only receiver confirmation outstanding. Neither observation adds the missing formal transition. Trace qualification on seven build 13 paths is historical. Each current model plan leaves full implementation correspondence unresolved.

### Two disputed claims and the checks added after review

| RangeSwap claim | Astra | Fable | Neon | Why there is no combined level |
|---|---:|---:|---:|---|
| Vault isolation | 3 | 3 | 1 | The induction covers both owners. The original negative control leaves the other owner untouched. |
| Upgrade hold | U | 2 | 0 | The original collector model carries credit through a pool upgrade, then reserves a payment. A receiver canister upgrade is a different transition. |

[The new records](followup/results.json) have a separate digest. They were unavailable to the reviewers. They leave the R2 plan, original results and votes intact.

- **Vault.** The [new runner](followup/recheck.py) appends a witness to a temporary copy of the original model and changes only the fallback transition in a second copy. Ada spends one atom with zero available while Bo has seven reserved. The guard keeps Bo at seven. The altered transition leaves him six, increases inventory by one and leaves Ada’s hold at 985. Totals balance in both cases. Both preservation and the cross-owner guarantee `Frame` fail for the mutation. The path `Partial → Other → Cross` reaches it from initial funding.
- **Upgrade.** [The additional TLA+ model](followup/proof/HoldAcrossKeep.tla) follows a pool C14 → C15 KEEP with the same bound receiver after a definitive BadFee. TLC visited 25 states, found five witnesses and detected all four mutations. The controls drop the hold, change the owner, pay twice or release on timeout. One payment of seven with a fee of three delivers four. A lost reply can leave the reserve held indefinitely. This model excludes a live call crossing KEEP, replacement of the receiver canister, eventual delivery guarantees and a proof about Wasm.

### Original revision

The [pinned source](https://github.com/ICPSwap-Labs/icpswap-v3-service/tree/5975bb2b3467c08d3e6efff057cc0582ca0342f8) includes Motoko tests and shell fixtures. The [May 2025 audit](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/audits/ICPswap_202505301636.pdf) and [November 2025 audit](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/audits/ICPswap_202511121336.pdf) describe formal verification in their methodology on page 12. Neither cites the reviewed commit. The difference from `9a8dc8c7` is 157 commits and 40 changed files under `src/`. The tracked tree supplies no reproducible formal results for these seven claims at `5975bb2`. This finding is restricted to that tree. Delivery and registry mechanisms differ across products.

## Local reproduction

From the repository root with Python 3.11 or later, inspect the scripts and run the offline consistency checks.

```sh
python3 -IB tools/check_evidence.py
python3 -IB comparison/icpswap-c15-r2/build.py
```

The builder rechecks the R1 measurements, masks, weights and historical HTML digest in memory. It verifies the R2 inputs and compares the rebuilt report byte for byte with [the current HTML](../../info/index.html). Use `--write` to replace that HTML after a reviewed change. Original records remain in their own directory.

To rerun the model checks from source, review the [replay script](formal.py), the five linked proof plans and the [payout](../../rangeswap/tools/check_arithmetic.py) and [vault](../../rangeswap/tools/check_vault.py) helpers. Use CDK RSX 0.1.5, Java 21, TLC 1.7.4 and 64-bit Z3 4.15.4. Set `TLC_JAR` to the absolute path of the JAR with SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.

```sh
python3 -IB comparison/icpswap-c15-r2/formal.py
python3 -IB comparison/icpswap-c15-r2/followup/recheck.py
```

The first replay uses temporary copies, design-only RSX plans and app-specific inductions. It checks every model and control in those plans, then compares the selected seven records with the saved results. It skips the journey plan’s two custom commands, which cover observations and an installed exercise. The second command replays the separate post-review vault and pool KEEP checks. Neither command installs a canister or establishes Wasm correspondence.

For the [offline interface checks](test.mjs), set `PLAYWRIGHT_CORE` to an absolute path to the Playwright Core ESM entry point and `CHROME` to a local Chromium executable. Run `node comparison/icpswap-c15-r2/test.mjs`. The test opens only the local file, checks six viewport widths and exercises both versions of the vault guard, navigation, reviewer filters and print layout.
