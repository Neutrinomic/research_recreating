# Debt-free margin pool funding

**Local design check only.** [PoolFunding.tla](PoolFunding.tla) covers the funded pool left by a failed entry in [J-05 and J-14](../../MULTIDEX.md#24-trade-manage-risk-and-earn) and the ownership part of [M-01](../../MULTIDEX.md#6-margin-pools-and-liquidation). The [installed tests](../pools/API.md) exercise the local cash feature separately. This check grants no authority to open a financed position.

## From a lost reply to a return

Two existing customers, Alice and Bo, create identically named pools in either order. The first gets ID 1. Alice chooses cross mode and Bo chooses isolated. Both use creation key 11. The owner and issuance order determine the actual ID. The custodian retains the original assignment. Other callers cannot fund or withdraw from it.

Alice reserves no additional wallet funds until she authorizes a transfer of 50 ckUSDC from her 250 available. Her 4.004 bid hold, 0.501 outbound payment lock and sell order remain untouched. After the transfer commits, 200 is available in the wallet and 50 belongs to her pool. Alice loses the reply. Several things may then happen.

* An empty read captured before the transfer arrives after a newer receipt. It cannot revoke the receipt or authorize another transfer.
* The desk switches to Bo, changes the selected market from SOL to BTC, or misses the newly created pool in its cache. It retains the original request privately. It cannot select another pool or open a trade. Returning to Alice and SOL advances the session generation. Read back the successful transfer under Alice's ID and key. Require fresh confirmation in that generation, matching the original owner, pool and selected market.
* A separately confirmed entry attempt fails. No credit exists in this design. The 50 remains in the same pool. Return any available amount to the wallet under separate authorization. A full return restores the original 250. This internal movement costs no ledger fee. Paying an external wallet is a different journey.

A trapped funding turn instead leaves 250 available and zero funded. The model keeps recovery unresolved. Losing a reply is insufficient grounds for another transfer. The safety checks do not claim eventual progress.

## Original behavior and custody changes

The reference at [087d668b](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14848-L14992) assigns lifetime pool IDs, checks ownership and uses ICPUSD balances. Here the reference's ten-unit floor is 10,000,000 ckUSDC atoms. Bo may move his entire 9,000,000 free atoms. Alice cannot move 9,999,999 while 200,000,000 remain free. Neither an outgoing payment nor a resting order contributes to the free balance. An internal return has no floor.

The exchange keeps one durable success receipt per owner and request key, including operation, pool, amount and creation terms. Exact repeats recover the original receipt before admission. A changed body under the same owner and key conflicts. A refusal never appends a success. The bounded model uses fresh keys for unrelated operations. An implementation must enforce the existing shared key namespace across orders, transfers and closures, with capacity reserved for exit receipts.

## Journal reservation

The checked window begins with 1,030 writes left out of 65,536. Of these, 1,024 are protected for existing obligations under the [exchange policy](../../exchange/src/history.rs). Let `occupied` count funded pools. Protect one additional full return per funded pool. For an ordinary write, including a partial return, require

```text
remaining before write − 1 ≥ 1,024 + occupied after write
```

Creating a pool consumes one write. Funding an empty pool needs two free records, one for that transfer and one held back. An unrelated ordinary append cannot use that second slot. A complete return consumes its own protected record. Two branches reach the boundary.

* Both pools are funded. Two records remain beyond the original 1,024. Full returns work in either order. A further partial return and an unrelated append both fail.
* Alice takes back 49,999,999 atoms, leaving one atom behind. Bo can no longer fund an empty pool. One unrelated append fits. A second fails. Alice can still return her last atom.

At the boundary every exact success receipt can be read again with no new write. The model checks the effect of a fresh full return at every funded prefix, and separately checks rollback after a trap in that return. These checks cover full returns to the internal wallet. They make no promise of an external payout from exhausted storage.

The fixed 1,024 here abstracts a window without intervening legacy recovery. Existing **protected** cancellations, timer work, payment decisions and recovery pages must still be admitted under their own rules. A production gate cannot classify these as ordinary appends or require 1,024 untouched records forever. Account for the remaining legacy obligations separately and subtract funded pool rights before considering other work. A return consuming its own reservation must remain possible when only those protected rights are left.

The separate [pool arithmetic checks](../poolbounds/check.py) use the same pre-tail admission rules and also consider a smaller remaining legacy obligation. With `R` journal records left and `N` nonempty pools, a protected write leaving obligation `P2` requires `R − N ≥ 1 + P2`. A full pool return reduces both `R` and `N` by one. It leaves the entire existing non-pool budget unchanged.

## Reproduce the local check

Use Python 3, Java 21, the cached TLA+ tools 1.7.4 JAR and CDK RSX 0.1.5. Run from the repository root.

```sh
out=$(mktemp -d "$PWD/exchange/target/pool.XXXXXXXX")
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/poolfunding/check.py "$out/run" --jobs 2 --check
```

[The runner](check.py) invokes `cdk-rsx model check --target ic` with [PoolFunding.cfg](PoolFunding.cfg). It checks the source, module and tool hashes, the search queue, witness order, raw traces, and the final action and violated property of each fault against [the reviewed result](summary.json). The search exhausted 305 distinct states with nine witnesses and 26 deliberate faults. Each fault violated `PoolSafety` after initialization. For example, read `none/NeverStale.log` for the late empty read and `none/NeverDust.log` for the protected one-atom return. In `spend/Safety.log` an ordinary append would spend a protected record.

* `ICIngress` separates accepted messages, processing, terminal results, and forgotten replies. The same ingress ID cannot execute again. Every business replay uses a fresh ingress envelope under the same application key.
* `ICRules` rolls back a failed turn, including staged receipt and history changes. `Rechain` prepares the venue, reserve and maker together, checks the frame and replays the history after each transition. A second calculation derives net amounts per owner from that history.
* Internal transfers do not require new Takt, Reactor or ledger messages. All five ledger counters are fixed. The model assumes a trusted owner read, one installation, two registered customers, one pool each and bounded session changes. It omits network ordering outside the represented actions, simultaneous fills, multi-pool selection for a single owner, migrations, live borrowing, isolated market enforcement and liquidation. The refused entry is an abstract disabled action. Connection to an installed build remains unverified.

For the [complete offline comparison](rehearse.sh) run `bash verification/poolfunding/rehearse.sh`. This also requires the pinned original checkout, Motoko and core cache described in the [original replay](../poolreference/README.md), Node and Z3. It runs both original-client and actor fixtures, the [integer checks](../poolbounds/README.md), the full IC search and a separate [SDK design plan](verification.toml) with five selected witnesses and the funding trap. The SDK report must remain design-only with implementation unresolved.
