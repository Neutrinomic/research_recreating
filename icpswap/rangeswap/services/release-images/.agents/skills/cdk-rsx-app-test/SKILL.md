---
name: cdk-rsx-app-test
description: Design and rerun a CDK RSX proof plan before and after implementing a feature. Check TLA+ properties, native reducers, workflows, replay and installed Wasm through generated IC Wire clients in PocketIC.
---

# Test a CDK RSX application

Open the guide printed by `cdk-rsx docs cdk-rsx docs/consumer.md`.

For a new design, first work through the user's examples and decisions
with `cdk-rsx-app-create`. Check what must be possible as well as what
must never happen. Trace each promised outcome to a witness and a later
acceptance test. Inspect dead ends and distinguish a reachable recovery
from guaranteed completion. Return design findings to the user for
approval before feature implementation. An existing test request can
proceed independently.

## Check a user safety property

1. Read the user journey and `proof/verification.toml`. Review the plan
   and its scripts before executing them. For a new design run
   `cdk-rsx proof init`. For existing models without a plan, use
   `cdk-rsx proof init --manifest-only` and fill in the plan. The
   consumer guide's **Read the settlement plan** shows `[[check]]`
   entries for a model, control, build and installed test.
2. Before implementing, give each claim a plain-language property,
   assumptions and its own model check. Name the claim after the TLA+
   operator or map it with `invariant`. Require a witness that reaches
   the behavior at risk. Add a `control` after the positive check.
   Introduce a plausible bug and set `violation` to that same operator.
   Set `TLC_JAR` and run `cdk-rsx proof doctor --design-only`, then
   `cdk-rsx proof check --design-only`. Inspect the trace and the loaded
   modules. Verify that success and refusal are both reachable.
3. Add evidence against the actual code for every claim. Use the options
   below to choose a native comparison, workflow, installed test or step
   check. App-specific commands and models belong in the app. Review
   what a custom checker asserts and force it to reject a broken case.
   Include sources, dependencies, models, helpers and scenarios in
   `inputs`. Keep reports outside those paths.
4. Run `cdk-rsx proof doctor` then `cdk-rsx proof check` from the app root
   with `POCKET_IC_BIN` for installed tests. Use `--qualify` for stronger
   installed claims. Check `qualifiedEvidence` for each claim. Match an
   installed workflow path to ordered checkpoints or check native and
   installed steps against the inductive relation. Keep the exact build
   in this run. Add a `mapping` to a workflow check with a different
   operator or to a steps check whose guarantees omit the design operator.
   Review the formulas even when names match. Run temporal plans with
   ordinary `proof check`. Report fairness assumptions and unresolved
   implementation progress separately from the finite histories.
   Review inferred transitions and excluded rows. Keep app-specific
   checks even when they fall outside these two paths. Resolve failures
   and rerun the whole plan on the
   final inputs. Read `report.json`. Distinguish `design-checked` from
   `checks-passed`. The general implementation claim remains `unresolved`.
   Never count a skipped check or a build as evidence of app behavior.
   Report the tested histories and limits for each claim. State which
   checks were skipped by request or unavailable and why.
5. For a Takt trace, use `cdk-rsx takt view FLOW.takt.json --guide GUIDE.json
   --report RUN/report.json --tab timeline --output FRESH.html` on the
   workflow proof report. For an Inspector export instead, use
   `cdk-rsx takt view --recording SNAPSHOT.json --guide GUIDE.json
   --focus STEP --output FRESH.html`. Write or review every explanation
   against the actual operations first. Explain the effect on the user,
   including any uncertainty after a missing reply.
   Explain the matched checkpoints separately from possible model steps.
   See **Show workflows and profiles in chat** in the consumer guide.
   For an approved feature, hand the verified workload to `cdk-rsx-profile`.
   Run this plan again after optimizing.

## Choose evidence for the claim

- **Read the settlement plan** also shows how to check SDK assumptions
  with `cdk-rsx proof contracts --build-manifest PATH --require takt --out-dir FRESH`.
  Select the relevant families. Report exactly which native SDK scenarios
  ran and which assumptions about the application and its peers remain.
  For Store and Collections, try `--require owner-index` for a nested
  Map and Set example. Review its small native domain, Z3 relation and
  caller obligations before applying it to your own owner.
- **Choose a proof target** with `cdk-rsx model targets --json`. Pass
  `--target portable` on each `model init`, `model check`, `model compare` or `model export`
  for shared rules, custom host models and native graphs. If a trap
  discards a dispatch in your model, verify that the host rolls back
  all writes and history together. Use `--target ic` (the default) for
  canister behavior, ICRC, build comparisons and `cdk-rsx prove`. Check
  `target` in model and graph results and `inputs.proofTarget` in proof reports.
- **Design before building** shows how to check a TLA+ model. Require a
  reachable witness. Include interleavings, refusal and recovery. Use
  `cdk-rsx model export --target ic kit` for canister examples under
  `kit/verification/targets/ic/examples/`.
- **Use collection laws and induction** covers `OwnerOrdered`,
  `OwnerSequences`, `OwnerIndexes` and `model induct`. Try an app-owned
  comparator, receipt expiry policy or foreign key. Include a mutation
  and a reachable witness. Separate induction over the SMT model from
  native or installed evidence. An invariant-state cover can be unreachable.
  For multiple owners, check the same `Next` with repeated `--component`
  and `--case`. Include independent peer effects and delayed callbacks.
  Use `--guarantee` for obligations such as crediting the correct user
  and `--path` for one continuous recovery history from initialization.
  Replay the hash-checked `witness.values` states and actions against
  real code. Keep amounts exact and identify unobservable steps.
  Try omitting a case and changing a recipient without changing totals.
  Supply an independent input domain with `--enabled Enabled` and, for
  deterministic steps, an expected outcome with `--successor Expected`.
  Delete one legal amount from `Next` and check that coverage fails.
  See `proofs/induction/Custody.smt2` in the exported verification kit.
  To check observed transitions against the inductive rule, use
  `cdk-rsx model steps --help`. Review the app's `project(row)` adapter
  against the native and installed readings. Require the relevant cases
  and exercise a wrong mapping. Report omitted state and unobserved steps.
- **Compose workflows and shared owners** uses `prove --compose N`.
  Start with one execution, add two contending for the same key, then
  test nested joins and competing callbacks. Use `OwnerTurns` for thunk
  selectors, multiple dispatches and host commit. Add `--module` for app
  rules and `--interleave` for independently scheduled actions. Require
  `--progress` under explicit fairness and try removing the premise.
  Record every cutoff. `--compose-window` limits siblings. A separate
  `--compose-fault-limit` can hide multi-step recovery failures. Remove
  it and check a storage block followed by an explicit refusal.
- **Model a peer you depend on** uses `model check --model … --module …`.
  Keep peer rules in the app. Both check and compare find sibling
  modules. Pass each external file with `--module`. Check the actual
  provider version and configuration. Verify `loadedModules` in both
  results. Require a successful effect and a missed reply, then break
  the retry identity and require a failure.
  Model committed peer effects, caller knowledge and recovery separately.
  For attached cycles use `ICCycles`. Distinguish same-message rollback,
  acceptance before suspension, fees and unconfirmed refunds after
  `SYS_UNKNOWN`. Compare those predictions with installed observations.
- **Export model transitions** adds `--edges Projection` to `model check`
  with JDK 21. Define a TLA+ state or action operator with no arguments.
  Include the choices and expected readings you need in its result.
  Verify `summary.json` and the digest and counts for `edges.ndjson`.
  The exported `tools/edge-path.mjs` checks connected paths. Supply one
  predicate per modeled step. Test a pair of individually plausible
  readings from incompatible histories. Keep paths, codecs, clocks
  and principals in the app. Report unobserved steps explicitly.
- **Model IC services** uses the `ic` target. Track siblings with
  `ICContext` after a reply or callback trap. Accept cycles before replying.
  Exercise stop, restart and timeout with `ICManagement`. For inbound HTTP
  use `ICHttpGateway` and recheck authority on upgrade. For outbound HTTPS
  use `ICHttpOutcall`. Test duplicate delivery of a single replicated
  POST, transform failure and a late effect. Verify the provider's actual
  deduplication and receipt checks separately.
- **Model IC execution and recovery** maps IC assumptions to kit examples.
  Check the relevant import context with `ICSystemAPI`. Explore both
  profiles where the replica and spec differ. Exercise a query, timer
  or code change between dispatch and response when relevant. Try
  `SnapshotDesk` and `ClockDesk` for retries. Restore only one participant,
  preserve the original expiry, and check duplicate suppression through
  the receiver's cutoff. Verify the app's own recovery path on installed
  Wasm. Keep unresolved methods and symbolic inputs explicit.
- **Choose a token standard** shows how to opt into ICRC-1 and ICRC-2
  transfers and allowances, and ICRC-3 history.
  Run `cdk-rsx model export --target ic kit --standard icrc`. Choose an example
  under `kit/verification/standards/icrc/examples/`. Pass the same
  `--standard icrc` to `model check` or `model compare`. Check the
  provider's exact fees, caller identity, expiry and deduplication.
  Exercise retries after lost replies. Declare the trust boundary
  for certification. Keep custom standards in the app via `--module`.
- **Check the ticket provider** reuses the app's TLA+ rules with a Rust
  implementation. Adapt the finite actions, reply and observations.
  A native match needs a zero exit and `report.json` with `final = true`,
  `status = bounded`, `phase = native` and `native.status = matched`.
- **Compare the reducer with the model** runs the Rechain starter's
  native comparison through the root's recorded dispatch. Compare the
  returned index and history length as well as business state. Read back
  through independent selectors and include unchanged neighbors and indexes.
  Require relevant outcomes. Deliberately break a write or rejection check,
  require the first divergent action, then restore and rerun.
  For a native offline run use `-- cargo test --offline --locked …`.
- **Try alternate histories** adapts `graph::check_prefixes` from the
  Rechain starter's `proof/notices.rs`. Vary a caller, receipt or prior
  append while keeping a projected total equal. Try the same next action
  from both histories and compare outcome, reply and successor. Keep the
  differing prefixes, fix missing state and replay the case on Wasm.
- **Compare an installed path** runs the same graph on a fresh PocketIC
  installation with `--build-manifest` and `--installed-scenario`. Include
  the model, modules, native inputs, scenario and imported helpers in
  the build inventory. Adapt `test/graph.mjs` to check one completed
  public update per action, starting at installation. Require commits
  and refusals where appropriate. Test concurrent updates separately.
  Require a zero exit and top-level `report.json` with `final = true`,
  `status = bounded`, `phase = installed` and both `native.status` and
  `installed.status` equal to `matched`. A `PASS` in `installed-test.json`
  only means observations were collected. Read the failure phase and
  counterexample. Report installed coverage separately from native coverage.
  To compare the same edges against another model, use **Reuse matched
  transitions**. Verify the file digests and row counts in `matchedEdges`.
  Recheck every affected Rust branch after a model or implementation change.
  For nested owners, compose typed snapshots with `Owners` and check both
  private predicates and cross-owner invariants. Include a mutation that
  breaks the relationship while leaving each child locally valid.
  Use `OwnerLaws.tla`, `Ordered.smt2` and `RecoveryDesk.tla` from the kit
  for owner frames, price-time ordering and uncertain peer outcomes.
- **Check a workflow or installed business rule** covers `cdk-rsx prove`.
  Include the property, configuration, scenario and any owner law in
  the build inputs. For Takt, require a witness for the selected route
  and inspect the compiled participant. Check the actual thunk separately.
  Repeat `--witness` for success, recovery and refusal. When `prove`
  checks multiple claims, assign paths explicitly, e.g.
  `--witness Paid=NeverPaid --witness Refund=NeverRefund`.
  Share a path only if it exercises each named trigger. Require the
  expected peer writes explicitly. An accepted result can skip dispatch.
  **Track application state across Takt steps** shows how to model
  handler-specific state with `--operations` and when to use
  `WorkflowParallel`. Exercise actual peer calls with PocketIC. One tick
  can deliver several callbacks. Gate a reply or use a bounded timer
  when you need an update between two awaits. Check logical work and
  outstanding physical calls separately, including after timeout.
- **Match an installed execution to a workflow** shows how to use
  `--trace-scenario` with `WorkflowComposed`, `WorkflowLifecycle`, `WorkflowParallel` or
  `WorkflowOperations`. Attach the queried execution ID to each observation.
  Tag competing replies with distinct payloads. The current attempt number
  can differ from the winning attempt. Check a deliberate mapping error
  that requires two incompatible observations on the same path. Report
  which calls, payloads and writes the mapping leaves out.
- **Check an independent rule on the installed counter** shows how to
  write a TLA+ law over actual calls and query results. Keep the law
  independent of expected patches and require it to catch a lost write.

## Test the installation

**Try the generated client locally** explains how to select PocketIC.
Start from the closest packaged example's test in **Runnable examples**.
Use the linked fixtures for larger lifecycle or old-client rehearsals.
For a second canister, follow `cdk-rsx docs cdk-rsx docs/peer-testing.md`.
Check the installed module hash for each canister. The CLI report covers
the primary image. The peer guide checks the other image in the scenario.
If the caller retains a request, compare its bytes to the generated peer
method's `encodeRequest(args)`. For an admitted retry check the same
identity, bytes and a single effect. Otherwise verify retry is denied.
For competing requests on one or more canisters, see **Submit competing
Wire updates** in `cdk-rsx docs cdk-rsx docs/peer-testing.md`. Submit both
before advancing PocketIC. Check
observable effects and replies. A single tick can already include a peer
write. Use an explicit pause if a particular intermediate state matters.

1. Install the prepared Wasm for the intended target with the generated
   constructor codec. Use the generated client, its matching runtime, and
   explicit caller principals. Assert the test roles and the runner's
   controller `sender` are distinct where required, using `.toText()`.
   Exercise an update and read back its effect.
   Include a realistic refusal and check which state must stay unchanged.
   A workflow may retain a refusal while the business owners stay unchanged.
2. Populate state through normal app operations. For changed requests or
   replies, check the largest legal values and a full page with a follow-up
   cursor when applicable. Assert decoded values as well as successful calls.
   For key-based cursors, also delete the last row of the previous page
   and continue the scan from its saved key.
   Send a raw test frame to the local canister when the generated client
   would refuse it before sending. Use an authorized caller to reach the
   decoder. See **Test a rejected Wire request** and **Rehearse a maximum-size
   reply** in `cdk-rsx docs cdk-rsx-wire docs/guide.md`.
3. Use a fresh local install for disposable prototypes. For a supported KEEP
   or an explicit rehearsal, freeze the original prepared image, receipts,
   and client. Populate that image before installing the candidate with KEEP.
   Check supported original-client reads, fresh writes, and rollback of a
   rejected upgrade. For a paused dispatcher, check automatic resume after
   success and the saved pause on rejection. Read a status query backed
   by `cdk_rsx::dispatch::is_paused()` before manually resuming dispatch. Follow **Build a supported KEEP candidate** in the
   consumer guide and use `cdk-rsx-app-evolution` for the affected contracts.
4. Record the artifact and PocketIC identities and which cases passed.
   Use one driver for PocketIC rounds. For slow installations check the
   report's asynchronous and completed tick counts in the consumer guide.
   Use focused native tests for pure logic and host tests for codecs.
   When changing the SDK itself, use the checkout's `docs/testing.md` to
   select affected suites with `python3 tools/test.py`.

## Exercise the boundaries the app uses

- For nested owners, make the final child refuse. Read all affected owners
  through the parent, including Ashroot indexes. Retry the corrected action.
  Inject a late write failure locally and verify rollback by fresh queries
  after a canister trap. A native panic alone cannot establish rollback.
- For Rechain, check the exact accepted action representation and block count.
  Check no append on refusal. Replay actual records from a clean state with a
  different unlogged preference and compare the replayable state. See
  **Replay into a second installation** in
  `cdk-rsx docs cdk-rsx-rechain docs/verify-history.md`.
- For a Takt `Local` handler that dispatches, check admission separately
  from completion. Even a local graph can yield on a shared scheduler.
  Poll the admitted ID for success or failure with a bounded number of
  PocketIC ticks. Compare the outcome with business state and any record.
  Exercise the largest success and refusal. Force a `StorageLimit` block
  after a write. Reject unauthorized recovery and a plausible but wrong
  payload at the app boundary. Verify the original write once, the exact
  successor effect once and the terminal result. A resolved refusal can
  trigger retry or catch. Check for duplicate effects on both paths.
- For `ScheduleWorkflow`, deliver a child notice while the parent is
  blocked. After verified recovery, drive the parent to `AwaitEvent`.
  Test `resume_for_visit` with the wrong visit and then the waiting key.
  Verify one accepted notice from the intended producer and one child
  execution. See **Recover a Local result** in
  `cdk-rsx docs cdk-rsx-takt docs/authoring.md`.
- For a `Wait`, interleave another update and deliver the old deadline.
  Confirm which operation still owns the resource before releasing it.
- For a peer call, test a lost or malformed reply after an effect, a
  duplicate and recovery. For expiring requests check the deadline itself
  and delayed delivery after receipt eviction. A later refusal cannot rule
  out an earlier effect.

For a rehearsal, keep the brief, exact commands and inputs, first failures,
workarounds, help needed and a proposed guide correction. Report model bounds,
reachable outcomes, trusted adapters, installed observations and open
assumptions separately. Keep changing notes outside the build inputs.
