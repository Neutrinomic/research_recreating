# Enabling the local test price guard

The [v14 plan](../PLAN.md) lets a controller enable one fixed, local test conversion of synthetic USD ticks to ckUSDC ticks. A customer who replaced an order on v13 can still recover that decision after activation. A customer with an open order needs a fresh review for a new replacement once the rule takes effect. If a valid review fails the price band, the old order stays cancelled. If the publication or approval fails preflight, this replacement leaves the old order alone. The [price admission model](../../priceadmission/model/README.md) treats the integer bands, deadlines and reservation arithmetic separately.

**Result.** RSX checked [GuardActivationSafety](GuardActivation.tla) over 347 distinct states, 2,641 generated states, 20 reachable witnesses and 15 deliberate faults on the IC target. All faults produced a counterexample to that invariant. The [reviewed traces](summary.json) include the specific action order of every witness and control. This is a finite design result. Rust correspondence, physical KEEP compatibility and deployment readiness remain unresolved by this check.

## How to reproduce

From the repository root with the cached 0.1.5 CLI and pinned local TLC JAR, run

    bash verification/guard/activation/rehearse.sh

The runner builds each single-fault configuration by substituting the fault name from the [plan](verification.toml) in [GuardActivation.cfg](GuardActivation.cfg). The script runs RSX proof doctor and proof check in design-only mode in a new temporary directory. [check.py](check.py) verifies the source and configuration digests, loaded SDK modules, target, queue exhaustion, logs, witness and control traces. It compares the result with the retained summary. No network, canister calls or credentials are required.

## Histories explored

Starting from a populated v13 projection, a controller invokes KEEP into v14. The first receipt is already committed with rule 1. The model interleaves a repeated KEEP, post-upgrade traps, activation requests, customer updates and publisher changes. A second key can commit either before or after activation. Publication vectors advance in the following order. Calls and upgrades can interleave between advances.

| Phase | Local observation at the turn | Required outcome |
|---|---|---|
| 1 | Three fresh markets, fourth absent | Activation refused |
| 2 | Three fresh markets, fourth aged 181 seconds | Activation refused |
| 3 | Epoch 1, all four aged 180 seconds | Controller can enable. A reviewed bid at 1,052 with mark 1,001 and no opposite can rest. |
| 4 | Same publications aged 181 seconds | Activation stays in force. New guarded replacement stops before cancellation. |
| 5 | Epoch 2, no publications | Activation stays in force. Legacy calls can replay earlier decisions. |
| 6 | Epoch 2, all four fresh | Controller can enable if still off. A reviewed bid at 1,052 crosses 1,000 outside the band around 999. Cancellation alone commits and replays. |

The initial v13 receipt and any rule 1 receipt created before activation remain recoverable. A new guarded request before activation and a new legacy request after activation both fail. Using a different rule or round with an occupied key conflicts. A changed touch on a new guarded key requires a new review. The time and state of the peer price owner can advance independently of retained action replay.

## IC and RSX assumptions

- ICManagement supplies the controller set. ICInstall applies an initial installation and KEEP requests using the Spec profile and private persistence markers. A failed post hook attempts to discard the heap and traps. The entire prior image must survive. Page counts are symbolic and the resources predicate always passes.
- ICClock fixes the local time of a turn. ICIngress admits each call as a fresh ingress ID and forgets its terminal response. ICRules handles rollback of a trapped activation. A separate history capacity refusal also leaves no activation behind.
- Rechain dispatches a single venue projection and reconstructs every retained prefix from recorded actions alone. The safety monitor checks the exact expected image and reply after each call, including the parent, saved terms, revision and complete projected journal. A repeated activation returns success without another record.
- Authority, accepted readings, review terms and caller identity are symbolic. Nonzero observations assume positive accepted publications, valid source and ordered application times. Activation checks all four markets. The replacement uses the first market. The model has one customer, fixed limit and quantity, one eligible unexpired parent, one key beyond the seed and no unrelated journal writes. Business outcomes are abstract. The model excludes independent expiry and refunds, byte-level conversion, public exchange rates, fills, fees, matching, unreviewed admission paths and ledger transfers. It claims no scheduling progress.
