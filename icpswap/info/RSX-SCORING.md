# Evidence and scoring for an RSX rewrite

Use this supplement with the [original comparison protocol](RSX-COMPARISON.md). It applies to a DEX, a DAO, a treasury, a registry or another canister service. The [RangeSwap example](../comparison/icpswap-c15-r2/README.md) applies it retrospectively. The original weights, thresholds and votes remain frozen.

## 1. Ask one question per result

Show four distinct kinds of information for each user-facing behavior.

| Question | Count or report | Example |
|---|---|---|
| What does the product provide? | Source, design or API checklist with the exact capability named | A holder can reopen a request by its ID |
| What did the comparison run? | Matched outcomes, input set, binaries, finality, sample size and exclusions | A DAO executes its approved transfer once after a duplicate trigger |
| What can a reviewer reproduce formally? | Claim, assumptions, model, proof method, witnesses and negative controls | An approval cannot be counted twice, or a spend cannot consume a reserved refund |
| What connects the evidence to the release? | Exact binary mapping, scope of qualified traces, external review, migration and open gates | A reviewed step relation covers the actual transfer callback of the specified build |

An installation and paired assertions created by the comparison harness describe that experiment. Keep these records separate from the verification supplied by either repository. Preserve an independently audited version and its findings under the revision actually examined. A report that mentions formal methods can document a review even when its model or solver log is unavailable.

## 2. Choose claims before asking for grades

1. Inventory the user losses that matter on both sides. Examples include paying the wrong recipient, counting a revoked vote, spending a reserve twice, accepting a stale authorization or losing a claim during migration.
2. Write each claim as a transition or temporal statement. Include the starting condition, the event, the expected state and the failure to detect. Specify the service that upgrades and whether money is available, reserved, delivered or awaiting local confirmation.
3. Identify the counterparts in both designs. Record a mechanism unique to one stack as a separate observation. Avoid penalizing the other application for having no matching component. Exclude genuinely inapplicable questions from a paired judgment.
4. Freeze the claims, product revisions, evidence cut-off, disqualifiers and scale in a versioned plan. Have Astra, Fable and Neon inspect both trees separately. Ask for the strongest demonstrated evidence, an objection and a source locator for each result. Keep the submissions and any later correction distinct.

## 3. Record formal evidence by property

The following codes describe the R2 example. Keep the label visible beside a number. For other projects retain the two dimensions of **mathematical scope** and **implementation correspondence** as separate fields. A bounded proof with a trace match can coexist with a more general mathematical argument that lacks a trace match.

| Code | Evidence | Required record |
|---|---|---|
| 0 | No reproducible result found | Searched tree, revision, property, exclusions and any older external review |
| 1 | Checked specification | Executable property and its successful result |
| 2 | Challenged model | The checked property, a reachable example and a deliberate fault that violates that property |
| 3 | Inductive model | Solver-checked base and preservation for arbitrary modeled steps, assumptions, reachable examples and a failed control |
| 4 | Qualified implementation observations | A checked model and reviewed trace or step correspondence for the exact executable, with scope and exclusions |
| 5 | Executable proof | Machine-checked relation covering every allowed executable behavior for the named property under the stated assumptions |
| U | Undetermined | Missing access, disputed scope or insufficient evidence to answer the exact question |

A zero describes the evidence available to the review. It does not establish a product defect. An older model, SDK example or unrelated audit cannot substitute for an application-specific result. The codes have no meaningful sum, average or percentage interpretation.

For TLA+ record the invariant, configuration, finite bounds, states visited, witnesses and the action sequence that breaks the faulted copy. Keep fairness and conditional progress separate from safety. For induction, record every solver query, its expected direction and actual result. A satisfiable reachability query demonstrates an example. A satisfiable preservation violation refutes induction. Show a separate path from the initial state when claiming a counterexample is reachable.

**Check that the fault targets the exact claim.** Identify the actor, affected owner, obligation, lifecycle stage and component being changed. For cross-owner isolation, require a competing action by one actor that changes another actor’s protected value in the faulty copy. A same-owner overdraft tests a separate rule. For an upgrade, show the obligation already exists before the change, survives on the named component and cannot be applied twice afterward. Distinguish an outstanding ledger call from a transfer refused before the upgrade. In a DAO apply the same test to an approved proposal whose execution is still pending.

When a reviewer finds a mismatch, publish any new tests under a separate digest with their assumptions and results. Keep the original votes, disputed claim and dated correction visible. The new evidence can inform a later assessment.

## 4. Audit every other score

- **Behavior and recovery.** Distinguish a source check from an observed outcome. Track both retention of a disputed amount and completion of the owner’s exit. Keep an untested recovery deadline unknown.
- **Arithmetic.** Record the numerical range, rounding, input directions and granularity of assertions. Equality after a batch is weaker evidence than checking every intermediate transition against an independent oracle.
- **Evolution.** State the exact predecessor, canister, preserved obligations, client compatibility and refusals. Assess the seven RSX evolution concerns individually. An upgrade within a product cannot establish migration from the original application.
- **Coverage and usability.** Count capabilities, paired outcomes, setup-only journeys, historical method inventory and human task completion separately. A consent endpoint alone has no browser-usability result.
- **Operations and authority.** Distinguish an available diagnostic or policy guard from a timed restore or a populated unauthorized-action test.
- **Performance and costs.** Show finality boundaries, repeat variation, instructions, active cycles, idle cycles, memory and peer costs. Keep burst throughput separate from a sustained ceiling or safe rollover. Include dimensions where the rewrite performed worse.

## 5. Reconcile and publish

Recompute every checklist and threshold from the raw evidence. Classify each row by the basis that actually earns its points. For a legacy weighted checklist show the original weight and earned contribution of each group. Compute the contribution as the sum of each row’s weight multiplied by its score and divided by five. Display the unmeasured weight separately. For new comparisons, lead with paired outcomes, an evidence matrix and open gates. Any composite belongs in a separate view with its assumptions and sensitivity.

Resolve disputes by inspecting the evidence. Withhold a combined result if a submission is missing, the reviewers rated different properties or the scope is still contested. For a complete, comparable set of ordinal judgments show the individual positions and median. Never use a vote to decide whether a solver ran or an asset was delivered.

Generate the report from the reviewed data. Provide an evidence-only filter, visible reviewer attribution, versioned scopes, raw measurements, source digests and an offline validation command. Test each result against a changed copy, check small screens and verify that the print view exposes every claim. Keep historical results available when publishing a revised view.
