---
name: cdk-rsx-app-create
description: Help a user turn an idea or specification into an agreed CDK RSX app design. Explore it in TLA+, get approval, implement, verify and test it, then measure and improve performance with RSX Profiler.
---

# Create a CDK RSX application

Start in prototype mode. Treat product design as part of the task even when
the user only says “build it”. For changes to an existing app also use
`cdk-rsx-app-evolution`. Respect a narrower request such as design only.

## Understand the idea together

Read the brief, previous decisions and existing app materials first.
Restate what a person should be able to accomplish. Walk one example
through to a visible result. Ask about decisions that change that result.

- **Rough idea.** Ask a few connected questions at a time. Who acts, who
  decides and what counts as finished? Offer two or three concrete options,
  recommend one and explain the consequences. Use the user's words.
  Challenge contradictions with a specific story. If two people want the
  last seat, does a reservation hold it, or does the first payment win?
  What if a confirmation arrives after the hold expires?
- **Detailed spec.** Reuse the stated rules and examples. Surface only
  material gaps or conflicts. If the answers are present, go straight to
  modeling. Choose reversible technical details yourself.
- Ask about scale in product terms. Pick a launch load and a growth case,
  the slowest acceptable journey, and the cost or capacity constraint that
  matters. Offer provisional targets if the user has no numbers yet.

## Design the product before implementing it

Use `cdk-rsx new PATH --agent codex` or `--agent claude` for a workspace
if needed. Its starter is scaffolding. Leave feature code untouched during
design. Start with one canister and add peers for distinct authorities or
delivery boundaries. See `--example ashroot`, `takt`, `rechain` and
`settlement`. Open the guide from `cdk-rsx docs cdk-rsx docs/consumer.md`.

1. Turn the agreed stories into a small executable design. Record actors,
   what each can see, state owners, allowed actions, deadlines, permissions,
   outcomes and recovery. Include desirable behavior. A model that refuses
   every booking can never overbook. Make it demonstrate that a booking
   succeeds, a cancellation frees the seat and another visitor can take it.
2. Follow **Check a user safety property** in `cdk-rsx-app-test`. Reuse
   `proof/verification.toml` or run `cdk-rsx proof init`. The IC starter
   models a lost reply and recovery. Use `--target portable` for independent
   rules or `--manifest-only` for existing models. You can start before
   creating a Rust project. Replace samples with app-owned
   TLA+ rules. Model competing actors, atomic writes, async boundaries,
   traps, missed replies and retries where relevant. Separate what the
   caller knows from what the peer committed. Identify stuck states and
   the conditions for eventual progress. See **Model a peer you depend on**
   and **Check the ticket provider** in the consumer guide.
3. Check Python, Java and the pinned TLC JAR with
   `cdk-rsx proof doctor --design-only`, then run
   `cdk-rsx proof check --design-only`. Check the modules the model
   actually loaded, especially where you rely on IC behavior. Require witnesses for the
   promised paths, refusals and recovery, then challenge each claim with
   a deliberate fault. Replay a surprising schedule in plain language.
   Ask the user to decide a policy conflict, fix the design and recheck.
   Distinguish reachable examples, safety within bounds and progress
   requiring fairness. State omissions if a tool is unavailable, the user
   opts out or a simple display change has no model behavior.
4. Keep a short, editable design in the app alongside the model. Include
   decisions, unresolved questions, examples and the acceptance checks
   they imply. Before a graph exists, label any sketch as proposed.
5. For Takt, write the step explanations yourself before showing the graph.
   Start with `cdk-rsx takt view FLOW.takt.json --write-guide NEW.json`
   or review the starter's `workflow-guide.json`. Read each operation's
   inputs, branches, retry rules and the design. Check the handlers and
   peer contracts when available. Give each step a short title and tell
   the user who acts, what changes for them, what happens next and what
   can still go wrong. Keep raw fields and binding names out of the story.
   Separate intended behavior from recorded outcomes. Show the decision
   with `cdk-rsx takt view FLOW.takt.json --guide NEW.json --focus STATE
   --output FRESH.html`. Follow **Show workflows and profiles in chat**
   in the consumer guide. Revisit the wording as you implement the design.

## Agree on the first implementation

Check that the journeys fit together, including who can recover, what a
user sees while waiting and how the work stays bounded as the app grows.
Do not bury conflicting rules, unreachable outcomes or failing checks in
assumptions. Resolve them or agree to narrow scope. Summarize the proposed
slice, one concrete walkthrough, what the model checked, remaining limits,
deferred features and the plan for testing and performance.

Ask **“Should I implement this design, or would you change anything?”**
Wait for the user's answer before implementing. A request to build an idea
alone does not approve later design choices. Honor explicit prior approval
of this design or instructions to proceed autonomously. Record the decision
in the handoff. Revisit approval only for material changes to agreed
behavior, risk or scope. Approval includes local verification, testing and
performance work within scope. Live operations need separate authorization.

## Implement the action

See **Route an action through private owners** in the consumer guide.

- Use an ordinary application function (a thunk) for policy. Authenticate,
  read selectors across modules, choose actions, coordinate workflows and
  assemble the reply. Bind trusted inputs into the action.
- A private service can bind its own reducer with
  `cdk_rsx_store::reducer::pure(view, decide, apply)`. Decide from the
  action and that owner's data alone. Use native searches and iterators.
  Return an owned change or typed refusal. Apply only that change.
- Compose distinct owners as `(parent, (child, index))` with a common action
  and refusal type. Use one Store `reducer::dispatch(&action, &tree)` for a
  local joint update. For recorded actions, wrap the private tree once with
  `cdk_rsx_rechain::reducer::recorded::<Chain, _>(tree)` inside the authorized
  service and pass it to the chain's dispatch. History stores the action
  representation. Plans are temporary.
- Specialized owners such as a private Ashroot directory can implement
  Store's `Prepare` and `Commit` directly. Propagate every commit error.
  Keep the database slot and key private to the directory.
- A Takt `Local` handler can call a thunk using its existing write scope.
  Keep sequencing in workflow JSON. Carry owned input across waits,
  recheck authority and current state, and reconcile uncertain effects.
  When sharing Reactor with Rechain, attach a Takt driver on install
  and restore. Return the admitted ID and expose a status query.
  Even a local graph can yield before its first step.
  Bound success and error payloads before writing. A `StorageLimit`
  block can follow a committed write or an admitted child. Keep enough
  evidence under the operation key to reconstruct the exact outcome.
  See **Call a thunk from a local step** and **Recover a Local result**
  in `cdk-rsx docs cdk-rsx-takt docs/authoring.md`.

## Verify the implementation and test the user journey

1. Start from the generated typed root. Keep its `arguments` type in
   sync with the install function. A tuple is one Wire argument.
   In the Store authoring
   guide, use **Declare the record** for the derive's direct
   dependencies and **Bind services once, borrow access per call** for read and write scopes.
   For scratch, providers or timers, see **Bind transient service fields**
   in `cdk-rsx docs cdk-rsx-store docs/authoring.md`.
   For stable data see **Attach the Hylix arena** there. For client cursors
   see **Continue a read-only page after a text key** in
   `cdk-rsx docs cdk-rsx-collections docs/guide.md`. Quickstart omits
   collections. If you need them, add `cdk-rsx-collections` using the
   same exact version as the other SDK crates, run `cdk-rsx lock` and
   review the lockfile before looking up that guide.
   Follow the owner-folder conventions for versioned constructors and exact
   child slots. Use the smallest set of SDK components the feature needs.
2. Default to bounded IC Wire for app and peer methods. Set business bounds
   within the default 2 MiB encoded frame in each direction. Leave room
   for signed ingress overhead and cross-subnet method names. Test any
   tighter request or reply limits in a realistic populated simulation.
   See **Limits and owned values** in the Wire guide.
   For a peer retry, use **Save the bytes of a typed peer request** there
   and bind the operation ID to its caller, payload and result.
   For raw or typed guards, see Endpoint guards in the facade README.
3. Run `cdk-rsx build` and install the prepared Wasm locally. Use the
   generated client and its matching runtime to exercise the flow, the refusal,
   and retained readback. Seed realistic data that exercises the largest legal
   request and reply. Include full pages and populated optional fields when
   the app exposes them. When a job needs several log entries to finish,
   test admission near capacity with other jobs already in progress.
   Register checks against real code for each modeled claim. Run
   `cdk-rsx proof check` with `cdk-rsx-app-test` and explain what was
   checked in the model, in native code and on installed Wasm separately.
   For installed safety claims use `--qualify` and inspect the evidence
   and projections for each claim. Check temporal plans with ordinary
   `proof check`. Explain which fairness assumptions eventual progress needs.
   Name unresolved risks and assumptions. Give the user a rerun command.
   For a rehearsal, keep notes from the first attempt, including commands,
   surprising failures, fixes and gaps in the supplied guidance.

## Measure and improve the working app

Once the approved slice works end to end, use `cdk-rsx-profile`. Measure
launch and growth loads, then try a few focused passes where the data
justifies them. Compare completed work, tail latency, throughput, instruction
cost and memory. Recheck user outcomes, proofs and installed tests on the
chosen build. Report tradeoffs and the next scaling limit. If profiling
is unavailable, report the gap and keep independent checks moving.

Change prototype contracts in place and reinstall disposable state. Use
`cdk-rsx-app-evolution` when planning a supported baseline or working with
an existing deployment. The typed root already generates the controller
dispatch switch documented in the facade's `docs/dispatch.md`.
