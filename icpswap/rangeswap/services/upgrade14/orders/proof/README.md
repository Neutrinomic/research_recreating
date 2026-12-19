# Resting orders during registered upgrades

These two local TLA+ checks extend [J13 and J14](../../../../../SPEC.md#6-attach-an-order-to-a-position) and [the registered C13 to C14 protocol](../../proof/README.md). The enclosing protocol supplies the controller checks, drain, stopped snapshot, journal, registration and verified restoration. Here a successful KEEP occurs between two stable observations. Neither model contacts a canister.

## What survives KEEP

[OrderInventory](OrderInventory.tla) joins eight resting orders to eight live positions for two owners. Four orders share each range. The book includes ties on limit and placement time, an unrelated unlocked sibling and an older canceled order with a separate receipt. The public upper list increases by limit, placement time and order ID. The lower list reverses all three. Each owner sees only their own rows on each side and a separate newest-first view ordered by time then ID. See [the projection code](../../../../src/book/projections.rs).

History consumes two owner requests per page. The first page is empty but requires continuation. Later pages contain the old terminal event, a replaced placement with no exit or current state, and every live placement exactly once. A cursor that stops early or repeats fails the check. A selected stack, a pending worker, a mixture of both, or a worker hidden in a position also prevents acceptance. Across KEEP the model compares the positions, bystander liquidity, tick and set of fully converted positions even when the new lists agree with each other.

The original placement tick is 5, below the upper range [6, 9) and above the lower range [1, 4). Keeping a stable tick of 7 inside the upper range is valid. An already converted resting order is refused at capture. An order that changes to fully converted during KEEP also blocks acceptance.

The model considers one discrepancy per trace. Some arise only after KEEP. A discrepancy in the source prevents capture. A discrepancy in the successor prevents acceptance. The fixture uses fixed illustrative edge amounts. It does not derive concentrated liquidity amounts or infer an order's original deposit from the current token mix. The real query scans up to 32 requests per page and the order lists are unpaged.

## What happens after restoration

[OrderExit](OrderExit.tla) uses one position in the range [2, 6) with limit 4. An upper order qualifies at tick 6 or higher. A lower order needs a tick strictly below 2. A swap can reverse conversion between selection and the worker's final check. A bounce restores the resting lock with no exit or payment. A later worker uses a fresh generation. The generation field models the high-water mark, while the executing state determines whether the ticket is live. Only the owner can cancel a resting order.

One terminal exit consumes the full position. For either outcome the model uses two illustrative gross amounts. Five atoms are reserved at once. A payment with a fee of two delivers three atoms once. One or two atoms of the second asset stay available as dust. See [the exit reducer](../../../../src/positions.rs), [worker selection](../../../../src/positions/orders.rs) and [reservation rule](../../../../src/book/mod.rs).

The checked ticks are 1, 2, 4, 5, 6 and 7. The fixture assumes ordinary open mode, fixed policy, valid placement, at most two worker generations and a successful ledger transfer when payment occurs. This check covers the choice of exit and ledger accounting for that example. It excludes watchdog exhaustion, emergency exits, changes to fees or roles, failed transfers, delivery liveness and correspondence to a deployed implementation.

## Local checks

Inspect [the manifest](verification.toml), models and configurations first. From the orders directory use RSX 0.1.5, Java 21 and the local TLC 1.7.4 JAR. Keep the output directory outside this proof tree.

~~~sh
set -euo pipefail
export CARGO_NET_OFFLINE=true
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
cdk-rsx proof doctor --design-only
out=$(mktemp -d "$PWD/target/review.XXXXXXXX")
cdk-rsx proof check --design-only --offline --out-dir "$out/checked"
~~~

The [combined result](../target/design-confirmed/report.json) requires both safety searches, all 25 positive scenarios and 20 deliberate fault controls. A control must violate the named safety invariant. An earlier check exposed a problem in how the test changed the position key of a sibling. The corrected input constructs the changed row explicitly. The retained [first trace](../target/inventory-ok/Safety.log) shows why the old version could accept it.
