---
name: cdk-rsx-profile
description: Profile and optimize CDK RSX apps with RSX Profiler in local PocketIC. Measure latency, throughput, instruction and memory costs under growth, compare changes and show interactive profiles in chat.
---

# Profile a CDK RSX application

During design, agree on the user operation that must stay fast, expected
volume and growth. Reuse targets from the brief. If scale is unclear, offer
a plausible launch case and a busy case as explicit assumptions. Once the
approved feature works end to end and passes its checks, measure it locally.
For a profiling-only request, diagnose and report before proposing changes.
Use `cdk-rsx docs cdk-rsx docs/profiling.md` for setup and capture commands.

## Establish a baseline

1. Build and install the exact prepared Wasm. Drive the generated client
   against populated state. Repeat at a larger population and under a burst
   with contended keys. Hold the input mix and limits fixed within each pair.
   Record the seed, app and profiler hashes, environment and run settings.
   Measure ordinary runs with detailed tracing off. Time submission through
   the promised result, including async completion. Report p50 and p95 with
   sample counts, completions per second, refusals, timeouts and backlog.
   Compare instructions per completed operation, heap and stable growth and
   measured cycle charges when available. Keep query and update costs separate.
2. Run `pocket-ic explain` on the RSX profiler binary you will launch. Read
   its `profiling_tools` section and use `explain --rule RULE_ID` for one charge.
   The viewer's `/llms.txt` describes its JSON routes and MCP tools at `/mcp`.
   Run `pocket-ic profile explain` for whole-system capture definitions.
3. Use a canister instruction profile for Wasm, system API and memory charges.
   Use page tracing for accessed and dirty regions. Add byte masks or
   before-and-after snapshots when the exact memory range matters. Use a
   separate whole-system profile for host CPU, memory, or scheduler activity.
   Select the actual instance, principal, and a bounded execution window.
4. Read the capture summary first. Check coverage, drops, truncation, and
   whether callbacks or timers fell outside the window. Save raw evidence
   locally. Attribute hot code with the exact installed Wasm and the canonical
   `cdk-rsx build --debug-artifacts` output. See **Rank charges and resolve source**
   in the linked SDK measurement guide.

## Optimize and verify each pass

When optimizing, plan a few short passes. Start with the largest measured
cost, then revisit the operation that degrades most with growth or contention.
Change one cause at a time. Replay matched runs against the prior winner
and compare the final result with the original. Rerun affected proofs,
native and installed tests with `cdk-rsx-app-test`. Preserve the same
business outcomes, recording, replay protection, indexes, retries and
maintenance. Rehearse supported KEEP with `cdk-rsx-app-evolution` for a
retained contract. Bring changes to approved behavior back to design.

Keep gains that survive repeated ordinary runs and the agreed tradeoffs.
Stop when the target is met, differences are within run variation or the
next change needs a product decision. Report regressions and untested scale.

## Show the user where the work went

Use `cdk-rsx profile view TRACE.json.gz --output FRESH.html` on an exported
trace. Open the tab that answers the question. Use `--tab compute` for
charges, `--tab executions --focus N` for a specific turn counting from
one, `--tab memory` for pages or `--tab functions` on a symbolized export
for hot functions. Use `--baseline BASE.json.gz --tab compare` for matched
work. For host costs, use `--system --tab overview` or `--tab components`
with a `.icprofile`. For scheduler pressure, use `--system --tab rounds`
with retained round details. See **Whole-system resources** in the profiling
guide. Show the relevant interactive view alongside your conclusion and
the next measurement to make. Check labels and coverage before
sharing. In T3 Code, pass the absolute HTML path to `html_preview`, then to
`html_render` with a descriptive title and the preview's `contentHeight`
as the height. If preview is unavailable, see **Show workflows and
profiles in chat** in the consumer guide for fallbacks. No viewer server
is needed for the snapshot. Give latency, throughput and cycle costs from the workload
measurements separately. A trace alone cannot establish them.
