---
name: cdk-rsx-rechain-evolution
description: Extend Rechain records and reducers while preserving certified history and supported old readers.
---

# Evolve a Rechain history

Use `cdk-rsx docs cdk-rsx-rechain docs/history-evolution.md` to find the
resolved guide. For a standalone tagged-payload rehearsal, generate the
road closure register in the guide. For mixed archive history, follow
the Rechain archive reader fixture linked from the same guide.
For a complete local certificate, witness and block verification example,
see `cdk-rsx docs cdk-rsx-rechain docs/verify-history.md`.
For custom apps, follow **Pin your own record contract** in that guide.
Check the chain, genesis, schema and hook IDs against the app's configuration.
Locate its test module with `cdk-rsx docs cdk-rsx-rechain docs/verify-history.mjs`.
For direct stable recording on a fresh owner, see **Attach the Hylix arena**
in `cdk-rsx docs cdk-rsx-store docs/authoring.md`. Preserve the existing
owner's storage mode when rehearsing an upgrade.

Confirm the app phase using the app evolution workflow. Identify the public
record format, archive/read policy, supported projections and authoritative
reducers before changing a payload. Decide which projections can safely
continue through an unfamiliar action.

Trace the live path in the resolved package's README under **What goes
into history**. The thunk selects and authorizes an action. Each private
owner computes its plan from that action and its own state. Wrap the
complete Store tree with `recorded::<Chain, _>(tree)` once and dispatch
through history. Propagate child commit failures so Rechain can trap.
Check the effect of a late refusal and a post-write trap on every owner
and on the next block index.

Freeze the original bytes and the interpretation of each supported
action. The default `Chain::record` encodes the action. A custom hook
can store an envelope or a reduced payload. The plan is temporary.
Replay old and new records on a fresh projection, using the applicable
rules for each version. Compare owner selectors and indexes. Vary local
preferences and verify replay stays independent of them. Do not rerun
the thunk or Takt side effects. Test duplicate workflow delivery as a
separate business identity check.

Freeze a real old client for the rehearsal. Read original bytes across the
archive boundary and check all links through the certified tip. Exercise a
present tagged addition, an unfamiliar action, a later familiar action, and
a refusal where the projection depends on unavailable semantics. Fill a page
with mixed records and read it through the old client's published limits.
Keep generous reply headroom and test proposed tighter limits on the largest
supported page. See **Limits and owned values** in the Wire guide.
For source KEEP, use the resolved `cdk-rsx` package's `docs/dispatch.md` and
the source's owner-specific transport and archive checks.
