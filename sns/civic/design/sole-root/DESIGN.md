# Sole root before bidding

This proposal preserves Civic's dedicated root. **Swap never controls an app.** The previous local handoff reached live governance while an operator still controlled the target. Here each listed app is already controlled exclusively by root before the first bid. Winning the sale requires no further controller changes. A cancellation or failed sale can only return the app to its pinned original controller set.

## What members and previous owners see

1. **Before transfer** the original owner or installer publishes one immutable record per app containing the canister ID, expected installed module hash and the complete original controller set. That exact set is the sole fallback. The record is part of the role-agreed launch terms. Each owner can see and verify it before giving up control. Display the principals, hash and verification status alongside sale readiness, and certify the accepted record. A canister claiming to be the original installer cannot nominate a different recipient.
2. **Before opening** root obtains replicated management evidence for every listed app. Its ID, installed hash and controller set must match the pinned target, pinned hash and exactly the dedicated root. An extra operator, a substituted hash, a missing app or an unverified owner blocks bidding. Verify the previously published original owners before handover. Never infer them from an unverified operator statement after the transfer. Recheck the launch identity, sale state and deadline after waiting on external calls.
3. **On success** leave all controllers alone. Registration, settlement and the existing governance activation proceed without waiting on any later root acknowledgment. Only a separate, valid, hash-pinned governance decision may upgrade an app. Sale completion grants the operator no continuing authority.
4. **On expiry** the swap timer or a helper records exactly one outcome against the current sale. Expiry before opening is cancellation. Expiry below the minimum after opening is abort. Both allow root to return each transferred app to the same pinned original set. Refunds proceed even if root never observes the outcome. A transfer arriving after cancellation is still eligible for return. A successful outcome never becomes a cancellation because of a missing reply, a timer or a stale request.

Example with two apps and one bidder. Both owners transfer their apps to root. The sale opens and misses its minimum. Root's return of A succeeds but the reply is lost. B can be returned separately. The buyer's refund needs no controller confirmation and no empty controller queue. A keeper observes A's exact controller set and completes its original operation. Neither the keeper nor the bidder can redirect A.

## Smallest safe implementation

* Preserve the immutable registry and use one bounded record per app. Validate unique IDs, canonical unique nonempty controller sets, accepted principal kinds, fixed 32-byte hashes, no overlap with Civic roles, and no extra or missing registry entries. Bind records to the exact launch. Store only one fallback set per app. Require every role to agree on these terms before opening. Publish bounded, certified evidence for owners and buyers.
* Capture the original controller list, module hash and change counter through a replicated management call while the app still has its original owners. Authenticate the owner’s approval of those terms. After the owner transfers to root, match the exact target, hash, sole controller set and the intervening handoff. An auditable implementation can require the expected next controller change and matching change origin. Reject missing or stale transfer evidence rather than accepting arbitrary controller history. The [replica's canister-only read](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/execution_environment/src/execution_environment.rs#L1267-L1285) returns [the current hash, controller set and recent change records](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/types/management_canister_types/src/lib.rs#L622-L652). The model abstracts the authentication and history checks as predicates. A missing history window cannot establish past ownership.
* Use a recorded Store transition for the final sale decision, one fixed read of this terminal decision per launch on root and one operation per app to return controllers. Only accept the configured swap's replicated outcome for the agreed launch. Do not copy a caller-selected controller list into a request. No successful sale needs a settings call. Never interpret a pending state, callback trap or failed read as an abort. Preserve existing sale and activation workflow ordering.
* Run root recovery separately from the [sale timer](../../src/swap/mod.rs). Give root its own bounded wake with rearming after restore, plus continuation by app ID. Reserve room for returns before taking custody. Keep payment queue and history capacity independent. Continue scanning pending transfers after cancellation, including cancelled preparations with no bids. Keep successful transfers terminal. A blocked target must not prevent servicing another. Any single-call helper can only resume the saved intent.
* A proposed Takt workflow reads the current controller set, records the fixed return, dispatches one controller-only settings update and records the result. A timeout, malformed response or trapping callback leaves a durable operation eligible for re-observation. Exact replicated evidence of the original set can establish return even after root has lost permission to issue another settings change. A denial by itself proves nothing. If the exact preimage persists, only the identical assignment may be retried. Never apply a generic settings patch. Unexpected controllers outside the pinned sets require review. The previous owners may change the app again after return, so later different observations can leave an ambiguous receipt pending.
* Keep the existing fresh sole-control and hash check before each governed upgrade. Preserve historical bids, frozen terms, original wire methods and outstanding payments on upgrade. Legacy launches lack a pre-transfer receipt. They must not be retroactively labeled verified. Require a separate staged transition for any legacy app and rerun populated KEEP and rollback trials.
* Establish who controls root, swap and governance themselves. A bootstrap controller able to replace root’s code could bypass any application-level guard. This design assumes trusted immutable roles, funded canisters and no subnet admins. Those assumptions need independent validation before any real custody.

## Reference and scope

[SNS-W](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/nns/sns-wasm/src/sns_wasm.rs#L837-L877) records original controllers before deployment. [SNS pre-sale custody](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/nns/sns-wasm/src/sns_wasm.rs#L993-L1005) involves two roots. [SNS finalization](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/swap/src/swap.rs#L1574-L1624) can use a separate abort fallback and attempt sole control after activation. Civic uses one trusted root from the start and the previously verified original set for both return branches. These deliberate simplifications remove a post-sale authority change and any opportunity to choose a new controller at refund time.

## Installed checks required after implementation

| Journey | Model witnesses | PocketIC verification |
| --- | --- | --- |
| Owner handoff | RejectedOwner, Extra, Hash, Target, Bid | Use two apps with distinct original sets, then 32 apps. Check mismatched owner, hash, extra controller, missing target and stale transfer history at the sale boundary. Correct the valid fixture and open. |
| Sale wins | Live, Refused, OutcomeLock | Activate while the root outcome call is unavailable. Check every controller list and treasury entry. Replay old abort and cancellation messages. Require both to be rejected, then exercise a valid governed upgrade. |
| Never opened | LateHandoff, PartialRollback | Let expiry win against an in-flight opening. Complete a delayed owner handoff and restore only the original set. Recover an unsolicited pre-sale deposit separately. |
| Below minimum | Due, RefundFirst, RestoreFirst, Aborted | Block all management calls, then block only one. Confirm each bidder's refund and eventual independent controller return. Reverse the order while the ledger is unavailable. |
| Uncertain return | Denied, AfterTrap, Recovery, Retried, LateDuplicate, Mismatch | Inject a consumed trapping callback and a lost reply. Verify exact evidence, reject a stale launch and wrong target, and check one fixed assignment even if a duplicate arrives later. |
| Recovery across versions | Outside projection | Rehearse a populated upgrade with an unresolved return, old client readbacks, retained receipts, queue pressure and a rejected transition. Verify certified history and timers resume. |

## Bounded results

[CDK RSX 0.1.5 with TLC 1.7.4](../../target/civic-custody/solemodels/report.json) completed all 22 checks with no skips. [The model](proof/SoleRoot.tla) loads ICRules and ICManagement. It uses their dispatch, local commit and controller checks, plus explicit app rules for handoff, management settings, delayed delivery and recovery. Each of the following three searches reached the same 8,144 distinct states and emptied the search queue. The counts overlap.

| Property | Reachable examples checked | What was established |
| --- | ---: | --- |
| SoleSafe | 20 | No opening on incomplete or mismatched custody evidence. The successful sale retains root. Pending controller work cannot remove refund eligibility. |
| MemberProgress | 3 | Fair time, closing wakes or helpers and successful ledger, registration and activation service suffice for closure and member progress. No successful controller read or write is required. |
| ControllerProgress | 2 | For controller return, also require eventual observation of the closed outcome, delivery of submitted handoffs, fair service per app, timeout recovery and eventual success of a repeatedly enabled settings operation. |

The plan detected 15 deliberately faulty safety rules. Four temporal controls showed that removing successful [deadline service](target/result/stallednowake/Safety.log), [independent refunds](target/result/stalledwithhold/Safety.log), [independent settlement](target/result/stalledwaitreceipt/Safety.log) or [controller service](target/result/stalledcontroller/Safety.log) can block the corresponding outcome. In one failed design both apps had already been restored, but the reply for one was still unresolved. The bidder's ICP remained held because that design waited for every controller receipt. The corrected design allows the refund to complete before either controller status is known.

This is a finite design check with two apps, two bids, one sampled deadline and up to one delayed settings request at a time. The deadline abstracts a timer or manual close opportunity. The fairness assumptions do not guarantee that any real deadline will be serviced. The model samples one rejected owner proof, one substituted hash, a wrong registration target and a residual original co-controller. Original-owner consent and controller history are abstract checks. Sale pricing, raw deposits, partial refunds, upgrades, capacity, controller changes made by restored owners and ledger arithmetic require separate evidence. No installed-Wasm equivalence or production readiness follows from these results.

With the matching CLI and pinned TLC_JAR in the environment, run from this directory.

```sh
cdk-rsx proof doctor --design-only
run=$(mktemp -d)/custody
cdk-rsx proof check --offline --design-only --out-dir "$run"
python3 audit.py "$run"
```

The audit verifies input and report digests, loaded modules, complete state searches, witness actions and counterexamples. A changed receipt digest was rejected. An initial model run found an undefined name for the wrong controller set. The published plan uses the corrected definition.
