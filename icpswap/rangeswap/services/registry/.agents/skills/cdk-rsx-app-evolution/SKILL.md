---
name: cdk-rsx-app-evolution
description: Change a CDK RSX app, plan a first production release, or rehearse a supported KEEP upgrade.
---

# Maintain and evolve a CDK RSX application

## Decide the phase first

- **Disposable prototype.** Keep the standard owner layout and replace
  superseded memory, table, and Wire definitions in place. Reinstall local
  state that can be discarded. Rehearse an upgrade when explicitly asked.
- **Deployed on ICP.** Ask if it is in production when the status is unclear.
  Preserve its state while you wait. Obtain authorization for the specific
  live operation separately.
- **User-declared production.** Freeze the installed prepared Wasm, source and
  build receipts, exact owner declarations, and supported generated clients
  with their runtimes and codecs. Start from those baselines.

When moving to 0.1.5, read `cdk-rsx docs cdk-rsx docs/migrating-0.1.5.md`
from the candidate checkout. Port the app in place. Keep the existing
history, action encoding, owner declarations and supported clients through
the rehearsal. Separate optional refactors from the source port.

## Design the change with the user

Start from the agreed design, current behavior and pending operations.
Use **Understand the idea together** in `cdk-rsx-app-create` for missing
decisions. Show one before-and-after journey, including what happens to
someone already in progress. For Takt show both workflow versions with
`cdk-rsx takt view` in separate views. Use a reviewed `--guide` for
each version. Explain the change from the user's point of view, including
what can happen to work already underway. Recheck the text when handlers
change even if the graph is unchanged. Preserve the supported baseline.
Distinguish a policy change from a fix that restores agreed behavior.

## Trace the change

Use `cdk-rsx docs cdk-rsx docs/consumer.md` to find the app's matching
guides. **Runnable examples** points to original-client Wire checks,
Ashroot migrations, and an SDK package qualification suite.

Start with the users and claims affected by the change. Review
`proof/verification.toml`, its commands and any existing counterexamples.
Preserve the old checks for supported behavior. When policy changes, explain
which assumptions or guarantees change for existing users and pending
operations. Model the new behavior and a deliberate fault first, then run
`cdk-rsx proof check --design-only`. For consequential features without a
plan follow **Check a user safety property** in `cdk-rsx-app-test`.
Resolve contradictions, demonstrate the intended new paths and report
limits. For new behavior, changed risk or scope, use **Agree on the first
implementation** in `cdk-rsx-app-create` and wait for approval of the
change before implementing it. Reuse approval already given for this design.
Routine checks and fixes within the agreed behavior can proceed.

1. Identify affected contracts separately. Read the Wire evolution guide for
   client or peer messages, Store upgrades for owner and root admission,
   and `cdk-rsx-ashroot-evolution` or the Ashroot authoring guide for table or
   index changes. Treat the SDK and
   compiler as a separate compatibility input.
2. Inspect pending work and retained interpretation. Use
   `cdk-rsx-takt-evolution` for active workflow definitions or the Takt
   evolution guide directly. Use `cdk-rsx-rechain-evolution` for history
   changes or the Rechain history evolution guide directly. Rehearse saved
   archive routing and both certification branches when the app uses them.
   For a changed thunk or reducer, replay previous action payloads through
   the supported rules. Compare affected owners and indexes against retained
   state with different local preferences. A compatible Wire shape can still
   change a refusal or the meaning of an old action. For pending Takt work
   check the saved caller, operation identity, exact bytes and expiry.
   If the installed engine could lose a `Local` continuation on overflow,
   audit the follow-up effects even for completed executions. Follow
   **Inspect an older storage limit block** in
   `cdk-rsx docs cdk-rsx-takt docs/evolution.md` before attempting KEEP.
3. Before freezing a baseline or shipping a Wire change, test actual DTOs,
   largest legal requests, and populated full replies on the intended Wasm
   target. Leave generous headroom above expected traffic. Test the proposed
   smaller limits before tightening. Older clients keep their published
   caps after a service adopts the 2 MiB default. Paginate as needed.
   Follow **Rehearse a maximum-size reply**
   in the Wire guide and run supported original clients on populated candidate
   replies under their published limits.
4. For KEEP, use `cdk-rsx upgrade preflight` on the original receipts.
   Follow **Build a supported KEEP candidate** in the consumer guide.
   Populate the exact installed baseline locally.
   Follow the resolved facade's `docs/dispatch.md` for the generated controller
   switch, callback counts and owner checks. Rehearse manual resume, failed KEEP
   preserving the pause, and automatic resume after success where dispatch
   matters. Check retained state, changed behavior, and a fresh write. Exercise
   rejection or rollback for memory changes. For an expected rejection,
   use `context.expectedRejection` in `seed` to choose a conflicting population.
   In `rollback`, check the original client can still read and write.

Update the plan's inputs and implementation checks for changed owners,
adapters, workflows, scenarios and SDK dependencies. Rerun
`cdk-rsx proof check` on the final sources. Include the populated transition
in installed checks when preserving state. Record which properties held,
the bounds, any skips and the remaining assumptions. Retain the identity
of each tested build. Once the changed journey works, use `cdk-rsx-profile`
for matched launch and growth loads. Rerun affected proofs, installed
checks and upgrade cases after optimizing.

When delegating a rehearsal, name the supported baseline and the contracts
under test. Keep production obligations within that rehearsal. Record the
source and artifact identities and what actually ran.
