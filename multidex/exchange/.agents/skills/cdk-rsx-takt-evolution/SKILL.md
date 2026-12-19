---
name: cdk-rsx-takt-evolution
description: Evolve a Takt workflow definition or rehearse KEEP with admitted work still pending.
---

# Evolve a Takt workflow

Use `cdk-rsx docs cdk-rsx-takt docs/evolution.md` to find the app's resolved
guide. To see the root binding and a populated same-image KEEP, generate the
venue desk with `cdk-rsx new venue-desk --example takt` and use its README.
For a prototype with multiple routes and a typed refusal, see **Branch with
ordered Choice selectors** in `cdk-rsx docs cdk-rsx-takt docs/authoring.md`.
For pending work, choose a supported checkpoint from the evolution guide.
For a timed `Wait`, use `cdk-rsx docs cdk-rsx-takt docs/timed-wait.md`
to run the venue starter with eight pending deadlines through KEEP.
The guide includes a patch for fresh projects and explains how to bind the
driver. In an existing app preserve the installed contracts.
For addressed Reactor calls, follow **Keep a queued Reactor reply** in
the evolution guide.

Walk the user through the affected step in the old and proposed graphs.
Use `cdk-rsx takt view FLOW.takt.json --guide GUIDE.json --focus STATE
--output FRESH.html` for each. Generate missing guides with `--write-guide
NEW.json`. Write each step in the user's language using its inputs, routes,
handlers and peer behavior. Explain who acts, what changes, what happens
next and what could remain uncertain. Review both guides even if only
the Rust code changed. Show active work, retry and recovery decisions in the context
of the design change in `cdk-rsx-app-evolution`. A graph describes allowed
routes. Use `--report` with the matching workflow proof for observed
checkpoints. Use `--recording SNAPSHOT.json` on its own with the export's
guide for actual visits and attempts. See **Show workflows and profiles in chat** in the consumer
guide for interactive hosts.

Trace each effect from JSON to its actual Rust binding. See **Call a
thunk from a local step** and **Resume after a peer call** in the Takt
authoring guide. Preserve any authority, version, business key and deadline
carried across a wait. Rebuild service views in the new frame. Recheck
mutable facts before dispatch. Include the thunk, selectors, action
construction and owner rules when reviewing compatibility.

Confirm the app phase using the app evolution workflow. Inspect each saved
execution's definition, task, wait or address. Choose which existing
executions finish on their installed definition and which have a supported
conversion checkpoint. Pin the old code and owner contract accordingly.

Rehearse a populated KEEP at the supported boundary. Check that existing
execution IDs and deadlines survive, that new starts use the new definition,
and that physical-callback refusal and failed admission preserve the old
installation. Use the installed root's `set_dispatch_paused` switch as
described in the resolved `cdk-rsx` package's `docs/dispatch.md`. Check that
an eligible queued request is sent once and a known saved reply is consumed
without a resend after automatic resume. When the app uses Reactor delivery,
test its separately supported transport boundary and the exact request bytes.

For a recorded action, also use `cdk-rsx-rechain-evolution`. Check the
original action payload, business state, block count and Takt status
separately. Exercise a stale request, a refusal and a full history.

For every `Local` step with effects, check the largest success and error.
A `StorageLimit` block can follow a committed write. Follow **Recover a
Local result** in the authoring guide. Authenticate recovery, establish
the outcome from durable evidence and verify each required successor
effect. For a retained child notice, drive the parent to `AwaitEvent`
and use that visit's key with `resume_for_visit`. Check acceptance
before declaring success. Never schedule a second child to recover a notice.

For older engines follow **Inspect an older storage limit block** in the
evolution guide. A reported success may have skipped a required step.
Compare the frozen graph with actual writes. Rehearse KEEP rejection for
blocked work and for a resolved Local reply awaiting consumption. Verify
the predecessor still serves the original state after each rejection.

For an unknown peer outcome, try a delayed duplicate and verify the
receiver's deduplication or expiry rule.

For changed peer methods, keep Wire budgets comfortably above expected traffic
and test proposed tighter limits with the largest legal envelopes. Use
**Limits and owned values** in the resolved Wire guide.
