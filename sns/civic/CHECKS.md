# Design verification

## V3 app custody

The [sole-root design](design/sole-root/DESIGN.md) models two targets, two bidders, one deadline and one delayed settings request at a time. It checks opening, preservation of sole control on success, the fixed return destination and independent refunds. Its progress properties assume clock and timer service, eventual ledger and activation service for members, and eventual observation and management service for controller return. It abstracts the authorization and the replica’s change history. The earlier `CustodySafe` claim below concerns stake withdrawals.

| Evidence | What to check |
| --- | --- |
| [Store transitions](src/upgrades/custody_tests.rs) | Refuse partial registration, mismatched owners, wrong hashes, stale handoffs and mismatched executions. Preserve separate return reservations and leave migrated jobs without invented owner evidence. |
| [Launch preflight](test/handoff.mjs) | Reject malformed records and conflicting origins. Compare the three roles, app module hash, original owners and actual controllers. Check cancellation after a failed opening. |
| [App custody](test/app-custody.mjs) | Activate with root stopped after bidding. On abort, refund with root stopped and return controllers with ICP stopped. Exercise two original owners, a stale transfer, a late transfer and a full 32-app registry. Check actual controller sets, distinct executions, balances, certified journals and released reservations. |
| [Migration](README.md#rehearse-a-local-upgrade) | Preserve the protected V2 configuration and old clients. Verify converted installations have no origin records or authority to return apps. For V3, an unresolved return must block KEEP until drained. |

The [installed return path](test/return-path.mjs) checks the reserved operation, transfer and final receipt. The [trace model](proof/ReturnPath.tla) follows one possible path to entry into Done. It cannot observe every internal Takt transition. The [negative checks](proof/ReturnControl.py) remove the abort or start, transfer control early or omit the last record. Each mutation must have no matching path. Run [the callback test](test/return-fault.sh) separately with `bash test/return-fault.sh`. This builds a disposable variant. Two replies trap after successful settings changes. Check one refund, a rejected KEEP with unchanged stable bytes, automatic recovery on the original execution, and refusal to confirm after an intervening controller change. Neither settings request may repeat.

Inspect the [return graph](src/workflows/return_app/return_app.takt.json) and [evidence rules](src/workflows/return_app/rules.rs) alongside installed traces. A controller set alone cannot distinguish the intended return from a later change back to the same principals. A claim of recovery after a lost reply needs evidence of the exact change count, module, origin and assigned set. The test controller can replace code in these local rehearsals.

## Member and migration checks

The [revised design report](design/sns/checked-results.txt) records eleven bounded projections, 34,138 distinct states summed across models, 106 reachable witnesses and 87 detected faults. The [runner](design/sns/check.py) checks reports against the model inputs. These are design results. For a particular Wasm, inspect its own reports and input digests before treating a scenario as passed.

| Coverage | What to check |
| --- | --- |
| [Neuron operations](test/sns-neurons.mjs) | Split during a roll, inherited and revoked signing authority, one critical supporter per owner, independently managed locks, competing withdrawals, separate fee collection, subaccounts, surplus and full exit. Check each amount against the CIV ledger. |
| [Rewards](test/sns-rewards.mjs) | Fixed and enabled sales, late and followed votes, empty rounds, maturity staking, multiple recipients and due dates, exact mint blocks after a lost reply and payment after exit. The local snapshot experiment restores governance while retaining ledger effects. |
| [Same-version KEEP](test/sns-keep.mjs) | Retain a counted event, late ballot, original rate schedule and two queued payments through an upgrade. Check the mint recipients, stale withdrawal generation and final exit. |
| [Cross-version KEEP](test/sns-migration.mjs) | Require rejection while work remains, a populated conversion from the exact journey catalog with the old client and fixed issuance preserved, and rollback on rejection of an older catalog. See [replay prerequisites](README.md#rehearse-a-local-upgrade). |
| [Repeat bids](test/refresh-bids.mjs) | [BuyerRefresh](proof/BuyerRefresh.tla) checks cumulative credit and cap races. Verify the [older open sale](test/sale-keep.mjs) keeps its original policy. |
| [Small balances](test/remainder.mjs) | [RemainderVote](proof/RemainderVote.tla) checks 600 states with 12 witnesses and 11 controls. [Interrupt a V7 motion](test/remainder-keep.mjs) before its initial scan, confirm the prior threshold and vote on the next one with the original client. |
| [Relative delay](test/relative.mjs) and [maturity](test/relative-maturity.mjs) | [RelativeDelay](proof/RelativeDelay.tla) checks the selected lock mode and [RefreshAge](proof/RefreshAge.tla) checks the elapsed-age rule. [Upgrade from V7](test/v7-keep.mjs) checks saved ages and ballots across the change. |
| [Target timestamp](test/timestamp.mjs) | [DissolveTarget](proof/DissolveTarget.tla) checks delay arithmetic and age. Civic has no vesting schedule. The installed case covers owner authority, child locks and maturity. |
| [Retained grants](test/guard-keep.mjs) | Keep the prior execution history, block eight protected approvals and release their reservations on expiry. |
| [Grant recipients](test/recipient-guard.mjs) | Check both assets against five service principals, unchanged history and fee holds on refusal, execution to ordinary accounts, and [the retained approval invariant](proof/Beneficiary.tla). |
| [Payout destinations](test/payout-guard.mjs) | For both stake and maturity, reject the default and nonzero subaccounts of both ledgers. Preserve the member’s payout generation, stake, free maturity, payment records and all history reservations. Pay a regular recipient and check both receipts and final supply. |
| [Payout capacity](test/sns-queue-cap.mjs) | Fill one neuron’s 16 outstanding payout slots. Check refusal of the next valid request, typed replies, exact mint receipts and release of every hold. |
| [Scale](test/sns-scale.sh) | Compare 1,000 and 10,000 seeded positions with 16 motions, reward settlement and minting on a separate profiling build. [Ordinary growth](test/growth.mjs) exercises funded seats with rewards disabled. |

The full [verification plan](proof/verification.toml) names `snsmodels`, `snsneurons`, `snsrewards`, `snskeep` and `snsmigration`. These additional checks have narrower scope than a proof that every interleaving of installed code implements the models. Profile separately using [the local commands](README.md#run-the-application-locally).

## Prior design evidence

The initial design-only run reported `design-checked` on ten bounded models. It reached 82 requested paths and caught all 11 deliberate faults. All 98 inputs matched their recorded hashes. The three Takt documents passed the matching SDK generator’s format checks before implementation. These checks cover the models, separately from any installed evidence.

The [proof plan](proof/verification.toml) separates bounded invariants, reachable examples and deliberate faults. The SDK runs each check on the IC target. See [rerun instructions](README.md#check-the-design).

| Model | Distinct states | Examples reached | What the faulty version allowed |
| --- | ---: | ---: | --- |
| [Swap](proof/Swap.tla) | 628 | 6 | Two balance callbacks both used stale capacity and accepted eight units against six. |
| [Transfer](proof/Transfer.tla) | 1,336 | 7 | A new timestamp after a lost reply paid the same memo twice. |
| [Custody](proof/Custody.tla) | 4,665 | 9 | A timed-out withdrawal became available again before the original debit landed. |
| [Stake](proof/Stake.tla) | 2,158 | 6 | A disbursement succeeded at tick zero with unlock set to tick two. |
| [Roll](proof/Roll.tla) | 583 | 4 | An increase in lock duration after submission added 13 votes to a frozen total of 30. |
| [Ballot](proof/Ballot.tla) | 175,422 | 13 | One fault used current stake for an old vote. Others adopted a critical action with exactly 67% Yes or failed to extend on a late second supporter or a motion reaching 3% of total power. |
| [Policy](proof/Policy.tla) | 154 | 5 | Two approved fee changes overwrote one another even though both specified the same predecessor. |
| [Treasury](proof/Treasury.tla) | 6,090 | 9 | A timeout freed the last unit of budget while the original transfer could still settle. |
| [Upgrade](proof/Upgrade.tla) | 18,423 | 12 | An A-to-C proposal overwrote B after an earlier A-to-B upgrade. |
| [Recorded](proof/Recorded.tla) | 284 | 13 | A hold committed even though Rechain could not record the hold and reserve a terminal receipt. |

[FairAccess](proof/FairAccess.tla) checks 70 states, twelve reachable paths and thirteen injected faults across independent bounded admission, fee, follower and deadline examples. [TopUp](proof/TopUp.tla) checks 5,245 states, 15 paths and five injected faults, including credit after a charge and rejection while a fee remains held. These projections do not cover strategic coordination between principals. [The installed fairness journey](test/fairness.mjs) checks the stake and fee arithmetic with actual ledger blocks. [The grant test](test/spend-path.mjs) checks execution order, rolling spending and receipt recovery. [GrantOrder](proof/GrantOrder.tla) checks 60 states and ten paths across two decision windows. [The installed grant journey](test/grant-order.mjs) submits a competing vote and races a newer approval against an older one. [RecoveryRoom](proof/RecoveryRoom.tla) checks 43 states at the two Funds reserve boundaries. [AppRecovery](proof/AppRecovery.tla) checks 18 states including suppression of a pause, failed resume and stale visit. Use `bash test/upgrade-fault.sh` to run a separate injected image through the two refusals and a subsequent real KEEP. Its receipts are separate from the qualification of the ordinary image.

The subsequent [sweep-order check](proof/SweepOrder.tla) reuses the 628 sale states and adds two witnesses and a control that collects ICP before registration. [The workflow model](proof/SettlementPath.tla) observes an installed buyer at three stages. The installed adapter verifies the exact account balances, neuron, operation IDs and receipts across both ledger outages. Removing the registration observation at collection must leave no matching path. This extra check covers one recovery history.

The revised sale model [LaunchGate](proof/LaunchGate.tla) puts a preflight in front of every original sale schedule. It covers 682 states with seven checks and at most one mismatch. Bypassing admission or trusting a stale quote violates the expanded invariant. The [vote reservation model](proof/VoteRoom.tla) covers 3,917 states, two proposals, three seats, two pages and 14 history slots. It catches admission that omits potential voters. The additional [queue check](proof/Queue.tla) explores three owners and two payment slots. The control traps on the third submission. This extra model runs as a checked custom command with its own fault test.

## Three schedules from the models

1. **Competing bids.** Two buyers deposit three and five units. Both start reads before either returns. The first confirms three, leaving three slots. The second can confirm only three. Verify both neuron records before activation and refund the surplus of two gross units to its owner. Also test a late confirmation and a sale that has enough ICP but too few buyers. The deliberately tiny model permits a bid of five against six for this last test. Real launch validation should preserve room for the minimum number of bids.
2. **Lost payout.** A transfer commits as block 1. The callback traps. Replay exactly the original request and obtain the duplicate receipt. Repeat with an expired request and a receipt from an earlier transfer with a different memo. Keep the reservation until the exact transaction is authenticated. Check net amounts, the fee, both ledger accounts and retained status.
3. **Two upgrades.** Register one root-controlled app at A. Approve both A-to-B and A-to-C. Lose the reply after B commits. Poll the current module hash under the same lock, confirm B without resending and refuse C as stale. Also trap the target's upgrade hook and verify the previous state survives.

## Evidence boundary

The plan names each invariant, its assumptions, witnesses, fault and invocation. All models loaded the IC turn rules. The two ledger models loaded ICRCLedger and the transfer model also loaded ICRCHistory. The upgrade model loaded ICManagement and ICInstall. Stake tracks gross entitlements, while Custody checks a withdrawal after fee resolution. The sale treats each completed movement as one verified transfer. These are separate projections. No automatic theorem connects them.

The traces use small integers, sampled times, fixed cohorts and trusted identities. The roll projection ends when the electorate is published, before the ballot reducer processes an early decision. It does not check the 24-hour build cutoff. The models do not test Candid decoding, certificates, ICP archive routing, controller changes, actual hashes, capacity, economic incentives, Sybil resistance or completion under repeated failures. An old code hash or missing block cannot by itself prove a pending operation failed.

## An admission failure before a debit

In [Recorded](proof/Recorded.tla), the history has room for seven byte units. A competing record uses three. A hold needs two and its terminal receipt needs three. Four units remain, so the correct action refuses the hold and leaves both owners unchanged. The deliberate fault commits the balance change without the matching record. This violates replay consistency after two actions.

The positive paths include a late delivery, a lost reply, duplicate delivery, wrong evidence and recovery, a trap before the final record and a blocked result after a local commit. The model uses the SDK's Rechain, TaktRemote, ICRules and Recovery definitions. It abstracts the workflow scheduler, sized payloads, certification and archives.

## Implementation checks

Run the old ledger-backed sale, abort, grant, fee, neuron and upgrade journeys through the new generated client, explicitly distinguishing admission from completion. Check both live and archived ledger evidence after losing a reply. Verify the certified Rechain tip and parent links independently, reject modified records, and show that a failed second reducer or exhausted history changes neither private owner nor history. At a full history boundary, existing holds must remain releasable. A pending transfer must survive loss of a response and a late duplicate.

Strict qualification requires matched evidence per claim. Each row describes the limited projection linked to the ordinary Wasm. Review the original TLA+ models for independent, broader safety checks.

| Claims | Evidence and limits |
| --- | --- |
| SaleSafe | [Successful sale](test/sale-refund.mjs) and [abort](test/sale-abort.mjs) each use five buyers. The adapter checks the whole book and ledger effects. The model starts with that book and matches the final Takt refund. [Handoff](test/handoff.mjs) separately exercises configuration, allocation and issuance errors. |
| SweepAfterStake | [One buyer](test/settlement-path.mjs) through two ledger outages. Registration precedes collection. |
| TransferSafe, CustodySafe, StakeSafe, RecordedSafe | [A member exit](test/exit-path.mjs) from 17 CIV, through one CIV of proposal liability and a 16 CIV gross payout. The workflow trace spans the missing receipt and verified completion. The adapter checks fees, owner, reserves and history. Earlier claim and fee actions and the alternate duplicate retry are separate assertions. The ledger and its archive are trusted peers. Civic checks the fields of the exact block through replicated calls. It does not independently validate the ledger hash chain. |
| SafeGrants | [A second grant](test/spend-path.mjs) through a missing reply, expiry and recovery with a retained budget hold. Governance-only snapshot restoration in the grant and exit scenarios is local fault injection. |
| UpgradeSafe | [One approved KEEP](test/install-path.mjs), observed at four checkpoints. The competing proposal is refused twice. Internal scheduling is inferred. Lost installation replies are modeled and tested natively. |
| RollSafe, BallotSafe, PolicySafe, VoteRoom | [Native Store decisions](proof/council.rs) and [15 installed steps](test/council-graph.mjs) use a two-seat electorate and one fixed proposal. [The projection](proof/council.py) checks steps against [the inductive relation](proof/council.smt2). It includes a lock extension during publication, duplicate and outsider votes, a stale cursor, timelock and replay. The clock labels model selected instants. The public deadline call and timer can race to finalize. The proof covers the visible outcome. The swap sender is simulated on the local replica. Other schedules and multi-page rolls are checked separately. |

Native enumeration uses fixed command IDs. An idempotent public wrapper need not submit a duplicate command to the reducer. On the installed path, each action is a generated update. The two ledgers start funded. Record counts, reserved headroom, proposer fees and every published slot are read back. The negative control checks that the relation rejects incorrect published weight, tally, reservation, revision and adopted fee. No workflow path or induction here establishes arbitrary Rust-to-Wasm equivalence or liveness.

[Refund queue](test/queue.mjs) and [exit queue](test/queue-exits.mjs) fill a 128-payment engine, require a clean refusal on the next admission, then verify balances after recovery. The exit case also checks repeated immediate surplus requests leave no read lock.

[The launch exercise](test/launch.mjs) uses 1,000 buyers and two real ledger implementations in PocketIC. [The matching abort exercise](test/abort-at-scale.mjs) misses the minimum by a single e8s, verifies 1,000 automatic refunds against wallet balances and empty escrows, and checks that no neurons or treasury proceeds were created. [The capacity test](test/capacity.mjs) and [profiler](test/profile.mjs) use a separate controller-seeded image for growth. Compare 1,000 and 10,000 neurons, 16 open motions, 128-row pages and 100 concurrent voters. Keep these timing and cost observations separate from the installed sale results.

[The progress plan](proof/progress.toml) checks temporal properties separately from installed qualification. The [runner](test/check-progress.py) requires a matching installed image for each related history and rejects a substituted digest. See [member journeys](JOURNEYS.md) for all assumptions, including the lost-wake controls and the deposit recovery routes.

## Rehearsal notes

The original single-message PocketIC install exceeded 2 MiB. The harness now uploads chunks and the runner checks the installed module digest. An early archive assertion treated Wire’s null-prototype object as a normal JavaScript object. The revised comparison preserves every field. The initial upgrade test encoded a dispatch response through a different encoder than the generated service. It now uses the service’s bounded encoding path. The full profiler origin tables exceeded the offline viewer’s expanded-size limit. The script keeps the raw captures and compares the two symbolized exports. Use [the runbook](README.md#run-the-application-locally) with fresh output directories to repeat these checks.

## Additional checks from the cross-domain review

The SDK permits one primary design per qualified claim. The [additional plan](proof/projections.toml) checks 27 more designs through [the same SDK runner](test/check-projections.py), with a separate invariant and fault configuration for each. The main plan requires this run and the implementation tests. Five cover [the approved local extensions](SNS.md#approved-local-extensions). No additional projection acquires a separate installed qualification. A matched trace for one history cannot establish every schedule in another model.

| Question | Bounded evidence | Implementation evidence |
| --- | --- | --- |
| Can a refused balance request consume Council history? | [StakeRead](proof/StakeRead.tla) interleaves one claim and two surplus requests. It detects a write on a low quote, reliance on a stale quote after a payout and consumption of an expired nonce. | [Stake reads](test/stake-read.mjs) exercise empty and unavailable balances, the exact fee, one unit below minimum and a claim competing with a refund at minimum stake. [Exit pressure](test/queue-exits.mjs) tests two refunds competing for the last queue slot. |
| Can residue or a repeated launch change proceeds twice? | [Activation](proof/Activation.tla) starts after three equal buyers settle. It checks zero residue, residue equal to the fee and a payable remainder with up to two concurrent calls. | [Activation](test/activation.mjs) restores only swap after each simulated lost reply. Governance and the ledgers retain the effect. Two different activation tuples are refused. |
| Can a resend collide with receipt recovery? | [RecoveryOrder](proof/RecoveryOrder.tla) interleaves a retry, two matching lookups and an unrelated block before and at expiry. | [Recovery order](test/recovery-order.mjs) checks the intermediate state after Funds records the debit and before Council applies it. A different payment with no block remains held. |
| What if a proposal is unfinished at 24 hours? | [RollDeadline](proof/RollDeadline.tla) models a 128-seat page and one final seat, cancellation, stale calls and a replacement. | [Roll deadline](test/roll-deadline.mjs) checks ordinary 129-buyer governance, cancellation at the boundary, replacement publication one second earlier, voting, fees and certified records. |
| Can an earlier permit authorize an expired install? | [UpgradeGate](proof/UpgradeGate.tla) separates pause, permit and dispatch. A late outcome can settle an earlier dispatch. A fresh dispatch after expiry is forbidden. | [Upgrade gate](test/upgrade-gate.mjs) observes shared-control refusal, expiry after pause before the permit, safe resumption and a later successful KEEP. Expiry between permit and dispatch is model-only. |
| Do two-stage payments keep their own slots? | [Paired](proof/Paired.tla) checks two owners competing with another payment with seven or eight slots left. An under-reservation and a cross-owner assignment each violate the invariant. | [Recorded Funds tests](src/funds/tests.rs) reserve other capacity synthetically and use real Store dispatch. They compare owner keys, operation IDs, receipts, record tags and deltas. |
| Can the same headcount lead to different spending decisions? | [LaunchVote](proof/LaunchVote.tla) checks three unequal accepted bids, a different registration order, a delay edit and a grant. | [Two launches](test/launch-vote.mjs) accept 5, 3 and 1 ICP. With 5 and 1 backing the grant it fails the strict 67% rule. With 5 and 3 it passes. Only the second treasury pays, exactly once. |
| Can packing ballots lose an ineligible seat or change a prior vote? | [Compact](proof/Compact.tla) separates an absent cell from a saved zero. Faults use the current links, discard zero or alias historical pages. | [The 129-seat test](test/roll-deadline.mjs) restores a member’s eligibility before the first page is built. That page stays empty, the last seat decides, and an [earlier client](test/original-client.mjs) still reads both polls and verifies the certified prefix. [The density workload](test/density.mjs) checks 8,192 ordered reverse edges on one page. |
| Can the timer skip a committed buyer when a queue fills? | [SettleBatch](proof/SettleBatch.tla) checks four buyers, a two-start tick and three pending slots. Dropping an unadmitted rank and exceeding the limit both violate the invariant. | [Timer launch](test/timer-launch.mjs) uses no manual settlement calls. It checks each group of 16, the final eight and all 2,000 transfer receipts. The first timer turn closes the sale and the turn after final settlement activates governance. |
| Can Civic retain a blocked exit and an independent motion across an attempted upgrade? | [CivicKeep](proof/CivicKeep.tla) requires rejection with the hold intact, then a confirmed payment before successful restoration. | [Same-image KEEP](test/civic-keep.mjs) pauses after a ledger outage, observes an upgrade refusal and manual resume, recovers one payment, then performs a successful KEEP. It checks dispatch by actual balance calls, compares the retained poll and receipts, and casts an old-client vote afterward. Cross-version migrations are covered separately. |
| Can an aborted buyer receive two first refunds? | [AutoSale](proof/AutoSale.tla) explores competing reads, stale admissions, unavailable capacity and a missing receipt. | [Automatic sale](test/auto-sale.mjs) checks closure, allocation, residue, activation, failed balance reads, competing manual requests, unconfirmed deposits and subsequent refunds. |
| Can active stake be credited twice or retroactively change an election? | [TopUp](proof/TopUp.tla) models changed balances, holds, concurrent credits and diluted age. | [Top-up](test/top-up.mjs) checks new balances, retained voting weight and certified history. |
| Can a former motion key exercise new authority? | [MotionKey](proof/MotionKey.tla) checks the signer, revision, owner, shared ballot, exit and protected methods. | [Key rotation](test/motion-key.mjs) exercises authorization, revocation, voting and exit cleanup. |
| Does history pressure prevent existing obligations from completing? | [Runway](proof/Runway.tla) checks independent record and seat limits. | [Stable history](test/stable-history.mjs) checks stable allocation, an old client and populated same-image KEEP. The [seeded capacity scenario](test/capacity.mjs) exhausts the lifetime seat budget. |

[Full growth](test/growth.mjs) exercises 1,000 buyers, 100 exits, 9,100 deposits and stake claims, and 10,000 ballots on ordinary Wasm, including the proposer’s automatic Yes. It independently computes every ballot’s weight and compares it with the tally before executing a fee change once. It then checks 16 concurrent proposals, another withdrawal and ordinary writes crossing the previous 200,000-entry admission limit. The plan also runs [a second full round of grants](test/journey-scale.mjs) to completion. The [journey notes](JOURNEYS.md) separate temporal model checking from finite installed histories. [The retention workload](test/retention.mjs) measures 100 proposals with one million retained slots on the separate seeded build.

[Settlement queue](test/queue-settlements.mjs) fills all 128 buyer workflows during a CIV outage, checks that buyer 129 retains escrow without admission, then verifies each payment, neuron and final sale balance after recovery.

The primary [fee policy model](proof/Policy.tla) also checks execution at sampled seconds around both boundaries and an independent motion whose rejection fee is frozen. [The installed test](test/policy-window.mjs) covers both exact endpoints with revision checks and old and new fees.

[Certified replay](test/replay-journal.mjs) verifies three prefixes, reconstructs the Funds commitments for known buyer routes and compares the operation IDs and effects with the payment journal. Its [replay helper](test/cert/funds-replay.mjs) assumes the fixture terms and at most one retry per operation. Seven controls include swapping receipt IDs with totals preserved. The public metadata on its own cannot reconstruct private requests.

[The evidence audit](test/audit-evidence.py) checks artifact and scenario hashes, model results, executed faults, workflow observations, graph rows, step projections and solver results. It rejects altered evidence. This verifies consistency under a trusted publisher and SDK. It cannot certify the truth of an adapter's observations, the safety of a production ledger or eventual recovery.

### Highest-priority open proofs

1. Before accepting a real deposit, specify who can change the ledgers and Civic and how custody is transferred. Rehearse the chosen controller and archive configuration. Approval of a managed app upgrade does not cover Civic itself.
2. Define and model a bounded history rollover. Prove conservation of outstanding reservations and receipt identity across a cut while old clients verify both history prefixes. Rehearse each additional predecessor with its exact catalog and original clients. Establish compatibility for each retained owner and supported pending workflow. The current gate requires a drain.
3. Establish what evidence can conclusively resolve an old transfer with no matching block. Model progress with explicit assumptions on ledger retention, availability, scheduling and reserves. Keep ambiguous operations held in the meantime.
4. Link larger installed schedules to the transition relations, particularly the unequal buyer and 10,000-member histories and multiple simultaneous governance actions. The current finite checks leave general implementation correspondence open.

### Settlement assistance

[SettlementHelp](proof/SettlementHelp.tla) checks the recovery helper's review and retry choices in 750 states with seven witnesses and five fault controls. The [installed scenario](test/settlement-help.mjs) recovers two stalled buyers after 22 hours. A missing block alone cannot authorize another payment.

[ExpiredSettlement](proof/ExpiredSettlement.tla) checks 224 states, eight reachable paths and nine faulty controls for a blocked sale leg. The [installed test](test/expired-settlement.mjs) holds two of four buyers for 24 hours, verifies 144 unrelated transfers plus a lookalike, interrupts the search and races two helpers. A second sale loses replies after the ledgers paid and recovers all 16 blocks without another debit. The [V3 rehearsal](test/v3-keep.mjs) preserves a completed buyer and verifies eight payments through the old client. These checks rely on the [ledger ordering and timestamp assumptions](DESIGN.md#expired-buyer-payments-in-v4). Neither the general payment workflow nor an already blocked V3 installation gains an automatic repair.

### Expired withdrawals

[ExitRecovery](proof/ExitRecovery.tla) explored 1,536 states and nine witnesses. Twenty controls exercise owner checks, timing, archive continuity, wrong memos, ambiguous evidence, races, retries, fee preservation, reserved history, old ballots and replay. [The installed exercises](JOURNEYS.md#recover-an-expired-withdrawal) complement the bounded model. Ledger ordering, trusted issuer behavior and correct configuration remain assumptions. No progress claim covers a permanently unavailable ledger, exhausted journal, failed owner or an earlier release that cannot pass its drain gate.

### Continuing searches at the Funds limit

[ReservedScan](proof/ReservedScan.tla) covers one withdrawal and one maturity merge. At zero ordinary slots, both hold their reserved outcomes through an append, a cache loss and a stale call. The safety projection covers 4,572 states, eight witnesses and seven controls. The separate temporal check uses five more controls. Progress assumes the issuer becomes verifiable, complete ordered history, fair owner and service steps, one loss of cached progress and enough space for the reserved outcomes.

[The local test runner](test/reserved.py) copies the app sources, changes only the protected threshold to leave six ordinary records and builds a separately identified image. It checks ordinary and archived reads, a switch from durable to cached progress, a simultaneous missing mint and withdrawal, all 128 search slots and a 10,000-transfer scan. The [evidence audit](test/audit-evidence.py) checks the source difference, scenario hashes, installed Wasm and PocketIC version. The reduced limit exercises the decision at the threshold. It does not measure storage or execution cost at 210,000 actual records.

[The V6 transition](test/v6-keep.mjs) uses the ordinary candidate and the original V6 manifest. It retains an earlier decline and partial debit, compares original and current clients, checks stale attempts and completes another search and final payout after KEEP.

## V11 permissions

The [design](design/permissions/DESIGN.md) identifies four finite models. RightsEdit checks grant revisions and manager scope. RightsUse checks which commands the signer can issue. RightsLife checks settlement, inheritance and revocation. RightsVoice counts owners and signers independently. Their abstractions cannot establish caller authentication or real ledger behavior. The installed scenarios [permissions](test/permissions.mjs), [payments](test/permission-payments.mjs) and [upgrades](test/permission-keep.mjs) check those boundaries in PocketIC. Native reducer tests cover terminal decline and late split confirmation after revocation. All checks use local fixtures.

## V12 CIV index

The [index design](design/index/DESIGN.md) gives the finite bounds. Four projections check identity, payout isolation, page cursors and consistency. Their 29 witnesses and 35 fault controls complement the installed tests. They do not prove universal agreement between the models and Rust.

[The wallet scenario](test/index.mjs) calls all seven external methods and checks archive reads, self-transfers, cursor zero, late appends, a ledger-backed withdrawal during an index outage and changes between reads. [Handoff](test/handoff.mjs) checks the controllers, image and peer IDs and requires pending sales to remain closed on binding failures. [KEEP](test/index-keep.mjs) tests a replacement installer ID against both V11 and V12. [Delegated payments](test/permission-payments.mjs) exercise the protected recipient through spending permissions. The index fixture's origin and hashes are in [the fixture notes](test/fixture/README.md).
