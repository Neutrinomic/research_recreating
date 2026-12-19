# J21 registered upgrades

[Approved journey](../../../../SPEC.md#9-operate-the-service) · [Local design](../DESIGN.md) · [Combined design checks](../target/design-confirmed/report.json)

An operator starts with one immutable batch. For example, two changing pools and V5 revision 4,094 leave exactly two edits. If the first registration loses its reply, the coordinator may observe the old pin while the request is still in flight. It must keep that intent unresolved. If the request later commits, the operation requires a fresh matching pin and profile at 4,095 before the second target can use that revision. An independent edit yielding 4,095 with the old pin fails the check. A later unrelated edit also prevents using the approved sequence.

| Model | What it checks | Finite domain |
| --- | --- | --- |
| [RegisteredPlan](RegisteredPlan.tla) | Match the reviewed identities, controllers, creation, order, task, source, successor, revision and active profile. Refuse overlap and changed terms. Skip equal and newer releases. | One task of a two-target plan, five paths, three starting versions, at most one differing field at a time. |
| [RegisteredMode](RegisteredMode.tla) | Preserve effective entry rights after fencing and restoring a mode. The creator exception would disappear after the first mode change. A late transition can remove allowlist privileges. | Three modes, all 256 counts, four user categories. Blocked users and role changes are outside this calculation. |
| [RegisteredSerial](RegisteredSerial.tla) | Never advance past an unresolved registration. Separate sends, V5 commits, confirmed results and external edits. Require room for the entire changing set before dispatch. Include late commits after reading the old pin. | Two changing targets in either order. Initial revisions 21, 4094, 4095 and 4096. One external edit or profile change. [Revision arithmetic](../Revisions.smt2) separately checks counts through 128. |
| [RegisteredKeep](RegisteredKeep.tla) | Retain a stopped snapshot after fencing and drain. Persist intent before KEEP and registration. Verify both inventories before recording. Use observed registration and custody before restoring access. Remove only the pinned snapshot after reopened verification. | One changing target, one external deviation, one write per operation, acknowledged, lost and uncertain no-effect outcomes. The positive recovery path loses the installation, registration and mode replies. |

The models are separate projections. [The V5 lineage model](../../../verification/rotation14/README.md) checks the history evidence behind V5's decision. Here the exact live pin and active profile are trusted observations. Checks at a journal boundary assume one writer, exclusive administration and a protected durable journal. The final authorization check and associated effect are atomic in the abstraction. Unreachable or stale services can leave a pool fenced or a task unresolved. The checks do not prove liveness, arbitrary crashes, atomicity across external services or implementation correspondence.

## Reproduce locally

From the prepared directory `rangeswap/services/upgrade14`, inspect [the manifest](verification.toml), models and configurations. Use the pinned RSX CLI 0.1.5, Python, Java 21 and the local TLC 1.7.4 JAR. Keep outputs outside `proof`. The design checks run locally with no canister calls.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
cdk-rsx proof doctor --design-only
run=$(mktemp -d "$PWD/target/design-review.XXXXXXXX")
cdk-rsx proof check --design-only --offline --out-dir "$run/checked"
```

A model succeeds when its safety check completes and TLC reaches all requested witnesses. Each control must refute that model's invariant. A parse error or a missing witness fails the run. The first local model check found an unparenthesized disjunction in the update to the admission marker. The corrected model and serial guards assign the whole Boolean expression. The original trace is preserved in [the first local run](../target/design-first/plan/Safety.log).
