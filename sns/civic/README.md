# Civic

Civic is a local SNS-style Internet Computer DAO built with CDK RSX 0.1.5. Read the [business rules and architecture](DESIGN.md) before testing. Typed Store reducers record economic and voting decisions in Rechain. Four Takt workflows coordinate settlements, payments, managed-app upgrades and controller returns. On fresh launches since V3, [registered app owners transfer sole control to root](#hand-over-a-registered-app) before the sale opens. Use only simulated assets on PocketIC. Members can split a stake, withdraw part or all of an unlocked balance and, on a fresh launch with voting rewards enabled, earn and redeem maturity. [Try these steps locally](examples/README.md).

See [the member journey checks and remaining limits](JOURNEYS.md) and [what Civic supports and what still separates it from SNS](SNS.md). Review [the verification plan](proof/verification.toml), [claim boundaries](CHECKS.md) and [workflow explanations](workflow-guide.json). Use ordinary project commands from this directory. The pinned SDK crates and matching CLI are 0.1.5. The proof tools use Python 3.11+, Java 21 and the TLA+ tools 1.7.4 JAR. Use a fresh output file for the viewer.

```sh
cdk-rsx skills sync --agent codex
for flow in src/workflows/*/*.takt.json
do
  cdk-rsx takt check "$flow"
done
cdk-rsx takt view src/workflows/*/*.takt.json --guide workflow-guide.json \
  --focus civic.settlement/AuthorizeSweep --output target/review.html
```

## Check the design

Use the matching `cdk-rsx-cli` 0.1.5, Python 3.11+, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The recorded local run used the JAR under this app's ignored `target/tools` directory. From a clean checkout, obtain it and verify its hash first.

```sh
set -eu
mkdir -p target/tools
export TLC_JAR="$PWD/target/tools/tla2tools.jar"
curl -fsSL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o "$TLC_JAR"
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum -c -
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only
python3 test/check-projections.py "$(command -v cdk-rsx)" "$TLC_JAR" "target/projections-$(date +%s)"
python3 design/sole-root/audit.py --run "$(command -v cdk-rsx)" "$TLC_JAR" "$PWD/target/custody-design-$(date +%s)"
python3 design/sns/check.py --run "$(command -v cdk-rsx)" "$TLC_JAR" "$PWD/target/sns-design-$(date +%s)"
```

The runner writes a fresh report under `target/rsx-proof`. The Python runners check [the additional bounded designs](proof/projections.toml) and [the new member and migration models](design/sns/README.md) separately. The full plan also requires these checks. See [the sole-root design](design/sole-root/DESIGN.md) for the separate custody model and its replay commands. [The claim map](CHECKS.md#additional-checks-from-the-cross-domain-review) separates their bounds from the installed evidence. A bounded model must satisfy its invariant. Each `Never…` predicate must fail on a reachable path. Each fault configuration must violate the named invariant after a transition. A successful design run reports `design-checked`. The separate implementation checks run on the Rust handlers and the installed Wasm.

## Run the application locally

Civic has three roles. Install the same prepared image at the governance, swap and root principals in the immutable configuration. Each installation checks its own identity and rejects mutations for the other roles. [The test harness](test/harness.mjs) allocates all principals before encoding the first constructor. It also installs two pinned DFINITY ledger images and a small managed app in disposable PocketIC state. All amounts are local test values. In ordinary scenarios the test controller retains authority over Civic and both ledgers. The separate [handoff rehearsal](test/handoff.mjs) removes bootstrap control in favor of distinct simulated principals and checks the ledger archives. Fresh installs default to zero rewards. The [launch contract](#choose-launch-terms) also supports a dedicated mint account. For retained state see [the migration prerequisites](#rehearse-a-local-upgrade).

Use Node.js 24+, Rust with the repository toolchain, the matching CDK RSX CLI, a CDK RSX profiling build of PocketIC, Z3 4.15.4, and the proof prerequisites above. Set `POCKET_IC_BIN` to that server executable and `TLC_JAR` to the verified JAR. The server used locally lives at `$HOME/.local/bin/pocket-ic`. Run the fixture build once per fresh workspace. Output directories must be new. Full qualification requires the archived builds described below. A fresh checkout can still run the native tests, build an ordinary image and run individual installed scenarios.

```sh
npm ci --prefix test --ignore-scripts
npm ci --prefix examples --ignore-scripts
bash test/fetch-ledgers.sh
bash test/fixture/build.sh
cdk-rsx takt check-project --offline
cargo test --locked --lib
cargo test --release --locked --offline --lib --features load-test council::tests::retention -- --nocapture
run="target/local-$(date +%s)"
cdk-rsx build --offline --locked --out-dir "$run/build"
manifest="$run/build/civic.manifest.json"
cdk-rsx verify "$manifest"
for scenario in recipient-guard payout-guard app-custody sns-neurons sns-rewards merge merge-recovery exit-recovery exit-again sns-keep
do
  cdk-rsx test --artifact "$manifest" --scenario "test/$scenario.mjs" --output "$run/$scenario.json"
done
```

With the archived builds in place, run the full plan. For the last command use the directory printed by `profile.sh`.

```sh
cdk-rsx proof doctor
run="target/qualified-$(date +%s)"
cdk-rsx proof check --offline --qualify --out-dir "$run"
python3 test/audit-evidence.py "$run"
cdk-rsx verify "$run/build/civic.manifest.json"
bash test/profile.sh
# Replace MEASUREMENT with the printed target/measure.* directory.
bash test/sns-scale.sh MEASUREMENT/build/civic.manifest.json
```

The plan builds the ordinary Wasm and generated Wire client. The installation helper in [chunks.mjs](test/chunks.mjs) uses the management canister’s chunked install for the large image. It verifies every chunk and the complete digest, and the runner reads back the installed module hash. The profiling command separately builds a disposable `load-test` image with a controller-only seed method. Never use that image for a sale. The strict run requires installed evidence for every claim. Check the exit status, top-level `qualified`, all claim entries and the exact installation digests. Even a qualified run leaves universal implementation correspondence unresolved. [Read the evidence boundaries](CHECKS.md#implementation-checks) before interpreting it.

The [growth rehearsal](test/growth.mjs) uses the ordinary image and both ledgers. It starts with a 1,000-buyer launch, disburses 100 matured stakes, distributes those funds into 9,100 real staking accounts and exercises a fee vote at 10,000 members. No profiling seed is used. It then fills all 16 proposal slots and checks voting, withdrawal and further edits across the previous history limit. The plan includes a second round of 16 concurrent grants with interleaved votes and confirmed payments in both assets. See the [progress checks](JOURNEYS.md).

## Choose launch terms

All three roles take the same `Launch` argument. On V12, pass `[{config, rewards: null, origins, index: {some: indexBytes}}]` for fixed issuance. V3 through V11 omit the index field. Supply one `{app, wasm_hash, controllers}` record per registered app, in `config.apps` order, or `[]` for no apps. Each record pins the installed module’s 32-byte hash and the complete original controller set. Sort the 1–10 distinct controllers by raw principal bytes. Exclude anonymous and management principals, Civic roles, both ledgers, the CIV index and all registered apps.

Fresh V12 installations require [a separate CIV index](design/index/DESIGN.md). Check the index controller and module hash, install the ledger with its index principal and install the index with the ledger ID. Verify reciprocal discovery and compare `token_index()` on each role. On KEEP, the retained Settings owner supplies the identity. Upgrading an older installation never adds one. Always finish all role upgrades before opening an outstanding sale. The [local harness](test/ledgers.mjs) installs the pinned index fixture. No live service is needed.

The [harness](test/harness.mjs) accepts a bare reward settings object and encodes the Wire option. For example, use the following constructor arguments for daily rounds at a flat 5% annual test rate.

```js
const rewards = {
  round_duration_seconds: 86_400n,
  reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 500n,
  final_reward_rate_basis_points: 500n,
};
const args = [{config, rewards: {some: rewards}, origins, index: {some: indexBytes}}];
```

Set a round between one second and 31,557,600 seconds. Rates must satisfy `0 ≤ final ≤ initial < 10,000` in basis points. Zero transition uses the final rate immediately. For an enabled launch the initial supply must leave room for all rounds through the first possible motion payout. Very short rounds can consume finite Council history quickly even without voting. A positive initial rate requires the CIV ledger to name governance with 32 bytes of `0x52` as its minting subaccount. For fixed issuance use the [fixed issuer](src/ledger.rs) with no subaccount. See [the fixture ledger setup](test/ledgers.mjs). Inspect `reward_parameters()` on each role as well as `config()` before opening. The settings are immutable. The [accounting rules](DESIGN.md#voting-rewards-and-maturity) explain when an award becomes transferable.

## Hand over a registered app

Use only the disposable local apps. The [harness](test/harness.mjs) performs these steps by default. To inspect each transition, run [the custody scenario](test/app-custody.mjs) from the local test loop above.

1. Before giving up control, check each role’s identity, code, controllers, `config()`, `reward_parameters()` and `custody_origins()`. Compare the target, installed hash and **all** current controllers with the pinned record. Those controllers are the only possible return recipients.
2. While the app still has its original controllers, one of them calls `prepare_app(app)` on root. Wait for `app_custody(app)` to show `Prepared` and save `original_changes`. Without that record, root cannot verify a return.
3. A listed controller assigns **only the dedicated root in one controller update**. Never add root alongside the original owners first. An intervening recorded change can prevent both opening and automatic return. Leave the app’s code and settings alone until confirmation.
4. An authenticated helper calls `confirm_app(app)` on root. Check for `Secured` on every target. A helper can then call `open_sale()` on swap during the opening window. Swap asks root to recheck every handoff. Wait for `sale().phase` to become `Open` before bidding.

On commitment, root keeps sole control. Activation needs no further owner action or response from root. Expiry before opening or a below-minimum close produces `Aborted`. Only then can root return control to the original set. Check `app_custody(app)` and the actual controller list. Wait for `Returned` before modifying the app again. See [return recovery](JOURNEYS.md#if-an-action-appears-stuck) for late or blocked transfers.

## Rehearse a local upgrade

V9 adds [governed public identity](design/metadata/DESIGN.md). Start a fresh local session with `bash examples/play-local.sh target/civic-v9-checks/build/civic.manifest.json` after qualification. Follow [the voting example](examples/README.md#change-the-public-dao-profile). The [upgrade exercise](test/v8-keep.mjs) uses the original V8 image in `target/civic-v8-checks/build` and also reopens the new Store with an active profile vote. V8 clients can still read and write their original actions. Use the new client to see and vote on profile changes.

V8 added [reviewed delay increases](test/relative.mjs), elapsed-age dilution on new stake credits and [ordinary voting after a partial exit](test/remainder.mjs). An upgrade preserves the old eligibility rule for a roll already being built. See the [previous verification report](../civic-assurance/qualified8/RESULTS.md).

V7 [continues an interrupted payment search when ordinary Funds records run out](DESIGN.md#checking-a-payment-at-the-history-limit-in-v7). The [V6 rehearsal](test/v6-keep.mjs) needs the original build in `target/civic-exit/build`. Both versions use the same commands, Store layout, journal encodings and Takt graph. An outstanding payment still blocks KEEP. The [reduced-capacity runner](test/reserved.py) builds a separate test image under the proof output directory. Never use that image as the application.

V6 [adds owner recovery for expired withdrawals](DESIGN.md#expired-withdrawals-in-v6). Try [the member commands](examples/README.md#check-a-missing-withdrawal) with disposable test assets. The [V5 rehearsal](test/v5-keep.mjs) starts with the original build in `target/civic-merge/build`. The Store layout and Takt graph are unchanged. A blocked workflow still prevents KEEP. Recover and drain on the installed version first. An expired, unposted V5 withdrawal can remain stuck there.

V5 [adds immediate maturity merging](DESIGN.md#merge-maturity-into-the-same-staking-account-in-v5). The [V4 rehearsal](test/v4-keep.mjs) needs the retained V4 build in `target/civic-recovery/build`. The new root converts old Council storage while retaining queued payouts, issuance terms and history. No downgrade after a new merge is supported.

V4 adds a Funds cursor for expired buyer settlements and keeps the original launch, journals and payment bytes. The [V3 migration exercise](test/v3-keep.mjs) requires the frozen V3 receipts in `target/civic-custody/build`. The previous installation must first drain its workflows. An already blocked V3 installation cannot install this change through KEEP. A member can still use the old ledger receipt path there.

V3 preserves the existing launch on KEEP. A converted V1 or V2 installation, including the protected V2 release, reports `custody_origins() = null`. It has no proof of pre-sale ownership, no automatic controller return and no way to acquire these rights through new installer arguments. A fresh V3 registry with no apps reports an explicit empty list. The protected V2 release keeps its bid policy, grant protections and reward terms. Legacy owners retain responsibility for the app handoff after activation. Governed upgrades still verify current sole control.

The original journey build tests the V1 conversion. The [V2 rehearsals](test/v2-migration.py) additionally require the pre-guard V2 receipts at `target/sns/keep2/build` and the protected V2 receipts at `target/civic-release/build`. The [issuer rehearsal](test/issuer-keep.mjs) spans a pending maturity order on a real local CIV ledger. The [pending sale](test/pending-keep.mjs) retains the prior escrow and enables cumulative bids on opening. They cover unexecuted protected grants, historical receipts, expired reservations and an open sale whose accepted bids must remain fixed. Retain the complete original build directories under `target/journey-run/build` and `target/approved-run/build`. The latter is an intentionally incompatible control. The [rehearsal script](test/sns-migration.sh) checks both manifest digests, the compiler policy, scenario, old clients and prepared images. Use the original pinned toolchain and workspace and target paths for matching compiler settings. A rebuilt approximation cannot stand in for the archived receipts.

```sh
prior=target/journey-run/build/civic.manifest.json
next="target/keep-$(date +%s)"
cdk-rsx build --offline --locked --upgrade-from "$prior" --out-dir "$next"
bash test/sns-migration.sh "$next/civic.manifest.json"
python3 test/v2-migration.py "$next/civic.manifest.json" "$next/v2-evidence"
python3 test/v2-migration.py "$next/civic.manifest.json" "$next/v5-evidence" --v5
```

The script uses fresh PocketIC state for each case and prints its output directory. Review `preflight.json`, the blocked, retained and unsupported reports and logs, and the input and report checksums. A blocked payment must prevent KEEP. Resume the old image, recover the original receipt and drain before retrying. V1 conversion must preserve the open ballots, approved work, journal prefixes and **zero** reward rate even if the new constructor offers 5%. V2 retains its existing reward schedule. A blocked controller return also prevents a later KEEP until the execution drains. An unsupported catalog must leave the old state and client usable. These rejection checks cover failed installs. They give no downgrade guarantee after a successful conversion.

## Try a local DAO session

After the fixture setup and build above, [the guided PocketIC scenario](examples/try-civic.mjs) hands the registered example app to root before opening a four-buyer sale with test balances. It demonstrates a grant, a new member staking part of that grant, an approved app upgrade and a completed withdrawal. Run the first test command for the scripted journey. The second test command opens a session for your own votes. Interactive sessions require a terminal with `/dev/tty`. You can also use [the launcher](examples/play-local.sh) with `bash examples/play-local.sh "$run/build/civic.manifest.json"`. Each command creates a fresh local DAO. Exiting discards the session.

```sh
npm ci --prefix examples --ignore-scripts
manifest="$run/build/civic.manifest.json"
cdk-rsx test --artifact "$run/build/civic.manifest.json" --scenario examples/try-civic.mjs --output "$run-demo.json"
CIVIC_INTERACTIVE=1 cdk-rsx test --artifact "$run/build/civic.manifest.json" --scenario examples/try-civic.mjs --output "$run-session.json"
```

For a separate session with rewards, run `CIVIC_REWARDS=1 bash examples/play-local.sh "$manifest"`. Follow [the split, voting, payout and withdrawal walkthrough](examples/README.md) from the start of that session.

In the default session try `grant 5 25`, `use 2`, `vote 1 yes`, `days 6`, `close 1`, `days 1`, `execute 1` and `show`. You should see 24.9999 CIV in member 5’s wallet after the ledger fee. For a top-up and a motion key, continue with `use 5`, `stake 12`, `top_up 2`, `key 3`, `use 1`, `motion Publish monthly reports`, `use 3`, `vote_motion 2 5 yes`, `use 5`, `revoke` and `show`. Use `help` for more commands and `quit` to finish. Identity switching only simulates the five local callers. There is no public network mode or signing key.

An interrupted deposit does not require another transfer. As the affected member, use `show` to see the balance. With an inactive neuron, `claim 12` locks an existing 12 CIV balance for one year. Alternatively, `refund_unstaked 12` returns the balance less the ledger fee. Both commands check the whole displayed balance locally. Governance reads the entire subaccount again, so a transfer arriving between those reads can change the final amount. The demo also supports `extend 2` for two years and `fee 2` to propose a change to the rejection fee.

V11 adds [per-neuron permissions](design/permissions/DESIGN.md). Check `mine` and `rights 1` before using the [local delegation example](examples/README.md#share-authority-on-one-neuron). Vote includes critical votes. ManagePrincipals can grant spending access. To stop delegated access, use `clear_rights` on each affected neuron and revoke any separate motion key. Accepted payouts still settle.

## Inspect the implementation

- [Root](src/root/mod.rs) binds typed Store children, a shared Reactor, five recorded domains and four generated Takt engines. [The service macro and quota reducer](src/audit/mod.rs) wrap each business reducer and its capacity decision in one recorded Store tree. Separate owners in one IC turn trap on an unexpected second refusal so the IC rolls back that turn. Peers never share such a transaction.
- [Council](src/council/mod.rs) owns the neuron index, follow lists, frozen ballots, holds and policy versions. [Swap](src/swap/reducer.rs) checks bids, sale closure and refunds. [Funds](src/funds/mod.rs) retains exact transfer bytes, retries and ledger receipts. [Grants](src/grants/mod.rs) reserves budget independently for ICP and CIV. [Root’s upgrade service](src/upgrades/api.rs) pins each install to the approved target, bytes and arguments. [Its custody reducer](src/upgrades/custody.rs) tracks each handoff and any authorized return.
- The [settlement](src/workflows/settlement/settlement.takt.json), [payment](src/workflows/payment/payment.takt.json), [upgrade](src/workflows/upgrade/upgrade.takt.json) and [controller return](src/workflows/return_app/return_app.takt.json) graphs compile into Rust bindings in [build.rs](build.rs). The step handlers keep data and authority checks in the owning services. Run the viewer command above for the full graphs.
- [The member journeys](test/scenarios.mjs) are runnable client examples. They distinguish an execution ID from a payment ID, a neuron ID and a confirmed ledger block. The Wire client is the current interface. There is no wallet website.

## Follow an operation

| Member action | How to confirm it |
| --- | --- |
| Check control of an app | Compare `custody_origins()` across roles. Read `app_custody(app)` on root for the handoff status, original change count and any return execution. `Secured` records a handoff. Verify current controllers independently. |
| Join the sale | Verify the deployment independently and check `config` and `sale` on swap. Wait for `Open` before sending. Send test ICP to the swap subaccount from `deposit_subaccount(owner)`. Confirm as the owner. For an optional ticket on epoch 4, request `new_sale_ticket` before sending, inspect `bid_quote` and use `confirm_ticket(id)`. For a direct bid use `confirm_bid`. Only the amount recorded under `buyer(owner)` counts. In epoch 4, call again after a second deposit to increase the same bid. An upgraded epoch 1 sale retains the first accepted amount. |
| Settle a committed bid | The minute timer starts up to 16 waiting buyers in rank order. Read `buyer(owner).execution` or save the ID from `settle_buyer(owner)`. Read `settlement_status(id)` on swap. The same buyer keeps the same execution. Look for `Settled` and the matching governance neuron. |
| Launch | The minute timer closes an expired or capped sale and activates governance after settlement and any required residue sweep. Check `stats.live`. Manual `close_sale` and `launch` use the same checks. If `launch` returns a payment ID, confirm it before repeating the request. |
| Return an app after abort | The root timer works independently of refunds. An authenticated caller can use `resume_return(app)` on root. Check `app_custody(app)` for the execution and final status. A successful helper call alone cannot confirm return. |
| Recover surplus or an aborted bid | For a confirmed bid on abort, read `refund_execution(owner)` and then `payment_status(id)` on swap. The timer starts up to eight first refunds each turn. The owner calls `refund` for any unconfirmed deposit, later surplus or a fresh request after a definite refusal. A network fee applies. A positive balance no larger than the fee cannot be sent. |
| Increase a locked stake | Check `member(owner)`, send only the desired increment to the owner's `staking_account` on governance and call `top_up(expected_stake, increment)`. Read the new stake after a lost reply. The credit dilutes age and affects future rolls. Wait for a held fee to resolve. You can top up with a rejection debt, which remains due at exit. |
| Find and split a neuron | `member(owner)` selects the primary position. Page through `my_neurons(after,limit)` in groups of up to 128. Use `neuron_account(id)` for that seat’s staking subaccount. As owner call `split_neuron(id,gross,memo)` with a fresh memo. Check `split_status(owner,memo)` and the payment execution. The child is usable after confirmation. Each owner has up to 16 child seats. If the delegate is full, the child votes directly. Repeat identical terms to recover the existing execution. |
| Add time to a lock | Read the current neuron and call `increase_dissolve_delay(id, seconds, delay, unlock, since, relock)` as the owner. Copy the last observed terms. Use `relock = true` only to start a new fixed lock after expiry. Review changes before retrying. |
| Set a target date | As owner call `set_dissolve_timestamp(id, unix_seconds)` with a later target. A running countdown keeps running. An expired position gets a fixed lock and starts aging again. The lock is capped at eight years. |
| Manage a child | Select the ID explicitly with `top_up_neuron`, `start_dissolving_neuron`, `stop_dissolving_neuron`, `extend_neuron_delay`, `follow_neuron`, `set_neuron_motion_key`, `propose_neuron` and `vote_neuron(proposal_id,neuron_id,yes)`. The primary methods still work. |
| Choose a withdrawal | After unlock read `neuron_exit(id)`. Use `disburse_neuron_with_receipt(id,gross,generation,recipient)` with its latest generation or zero if absent. It returns the stage, generation and execution. The original `disburse_neuron` returns the execution ID. Omit the amount for the whole available stake. Confirm any separate fee payment and refresh the generation before the payout. Check the execution and ledger block. An inactive child can return a surplus to its owner via `refund_child_unstaked(id,generation)`. |
| Recover a withdrawal after 23 hours | For a blocked Transfer the owner calls `recover_withdrawal(operation,created_at_time)`. Repeat after Scanning. Receipt means check the original payout. Released means the debit never posted. Refresh the generation before any new request. An unpaid fee remains due. [Examples](examples/README.md#check-a-missing-withdrawal). |
| Appoint a motion voter | Read `motion_key(neuron_id)` and call `set_motion_key(revision, principal)` or pass no principal to revoke. The signer calls `vote_motion(proposal_id, neuron_id, revision, yes)`. The first vote is final. No key may sign a critical vote for its owner. |
| Participate | Call `propose`, then `continue_roll(id,cursor)` until the roll is published. Read the proposal, deadline and frozen ballots before calling `vote`. On expiry call `finalize`. |
| Collect voting rewards | On an enabled launch check `reward_vote_deadline(id)` for votes still eligible after a motion decision. Read `reward_status()`. The timer or `settle_rewards()` advances the work in bounded steps. Check `maturity(id)` as the owner after crediting. |
| Mint into the same neuron | On a rewards-enabled launch call `merge_maturity(id,percent,revision,expected_stake)` with the latest maturity revision and gross stake. The owner can inspect `maturity_merge(id)` and `payment_status(execution)`. A confirmed receipt includes the block and the resulting stake. |
| Use maturity | Refresh the owner’s `maturity(id).revision` before `stake_maturity(id,percent,revision)`, `set_auto_stake_maturity(id,enabled,revision)` or `disburse_maturity(id,percent,revision,recipient)`. A payout returns a request ID. Check `pending` for amounts, recipients, due times and execution IDs. After seven days the timer or `finalize_maturity(id)` can start the oldest payment. Confirm its ledger receipt. |
| Pay a grant or exit | Follow `execute_grant`, `disburse` and `refund_unstaked` through governance `payment_status`. If `stake_exit(owner)` reports a confirmed fee collection, call `disburse` again for the owner’s separate net payment. |
| Continue a blocked transfer | Use `payment(operation_id)` to check the pinned ledger and terms. On the originating service use `resume_payment` or `resume_settlement` with the original execution ID. A transfer resend waits five minutes and uses identical request bytes for less than 23 hours, subject to the original authorization deadline. Use `reconcile_payment(operation_id,block)` with the exact ledger block when needed. Missing evidence cannot release a hold. |
| Check an expired buyer settlement | After 23 hours, review [the recovery guide](JOURNEYS.md#find-a-stalled-settlement). An authenticated helper can call `recover_settlement(execution, operation, created_at_time)` on V4 Swap. It can submit a new timestamp only if the ledger proves the earlier transfer never posted. |
| Upgrade an app | After adoption and the timelock call `execute_upgrade(proposal_id,wasm,args)` on governance. Read `upgrade_job(proposal_id)` on root and match its execution ID. Call `resume_upgrade(proposal_id)` on governance to verify the receipt. An ambiguous install can retain the lock indefinitely. |

Use atomic units for amounts. One CIV is 100,000,000 units. For stake or maturity, a null recipient pays the owner's default account. To specify another destination pass `{some: {owner, subaccount: null}}` or supply `{some: bytes}` for the 32-byte subaccount. Verify the destination before confirming. It cannot change during a retry. Civic refuses new payouts to any account of its three roles and both ledgers. A previously accepted order keeps the account that was selected at admission.

Before a new proposal, compare `motion_voting_power(id)` for motions with `voting_power(id)` for critical decisions. A partial exit leaving 5 CIV relocked for one year gives 5.625 motion votes at age zero and no critical votes. Older builds use one eligibility rule.

For a published proposal, paginate `ballots(id, after, limit)` by **seat**, through `proposal.high`. Use a width from 1 through 128 and add that width to the cursor after each page. An empty page can mean all seats in that range had zero voting power. Look up one seat directly with `ballots(id, neuron_id - 1, 1)`. The first vote on an eligible slot is final.

For remaining room, query `history_capacity(1)` and `ballot_capacity()` on governance. Council protects 50,000 of its 2.1 million slots for exits. Each critical proposal reserves its first execution attempt on Council at submission. A fee change needs one extra record and a grant or upgrade needs two. With rewards enabled each proposal also reserves one record plus two per 128-seat page for reward accounting. Other histories and queues have independent limits. Proposal submission also uses the full roll size against the five-million-seat lifetime limit, even if cancelled.

Before opening, swap verifies both Civic peers’ configuration and reward terms, the ledger fees and decimal places, the exact balances, total supply and mint account. A fresh V3 or V4 sale also checks matching app origins and a fresh root inspection of every target. A disagreement leaves bids closed. If the opening window expires, the pending sale can be closed as aborted. Early deposits may be hard to recover if the actual ICP ledger fee differs from configuration.

For a stake claim or an unstaked CIV refund, a low initial balance or unavailable ledger leaves Council history unchanged. A sufficient initial balance triggers a second ledger read under an exclusive lock. Only this second read can authorize an effect. If a deposit arrives after a low reading, retry the same request after checking the ledger.

A full payment queue refuses new work before creating a hold. Check the existing operation and its receipt first. If the reply was a definite queue refusal, retry the same member action after a pending operation completes. Never send another deposit to clear a queue. Missing evidence for a transfer or install can keep the operation blocked indefinitely.

Workflow IDs are scoped to a canister and engine. Zero is a valid execution ID. A pending or blocked action is never proof of payment. Treat an old code hash after a lost upgrade reply as inconclusive. The registered app must support RSX pause, drain and compatible KEEP semantics. An app without the pause-status query can strand an ambiguous pause or resume. The registered-app fixture rehearses compatibility off chain. No production controller handoff, self-upgrade scheme or emergency override is included.

## Reference rules

The [SNS framework](https://docs.internetcomputer.org/concepts/sns-framework/) and [launch guide](https://docs.internetcomputer.org/guides/governance/launching/) describe the system being adapted. The implementation reference was the local DFINITY IC checkout at [49a94778d9](https://github.com/dfinity/ic/tree/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns). Civic borrows business rules. It does not use SNS-W, receive NNS oversight or inherit SNS upgrade authority.

| Reference in that revision | Rule used |
| --- | --- |
| [Swap](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/swap/src/swap.rs#L2886) and [allocation](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/swap/src/swap.rs#L744) | Participation thresholds, cap, deadline, proportional integer allocation and abort. Civic confirms each neuron before sweeping that buyer's ICP. |
| [Neuron power](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/neuron.rs#L196) and [defaults](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/types.rs#L470) | Delay then age bonuses. One principal may control multiple positions. The critical supporter count uses distinct owners. |
| [Proposal creation](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/governance.rs#L3491) and [wait for quiet](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/proposal.rs#L2196) | Pre-fee snapshot, proposer Yes and bounded extensions. Civic tracks changes in the cast-vote lead and also extends an undecided vote when its full passing status changes. |
| [Criticality](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/proposal_criticality/src/lib.rs#L18) and [majority comparison](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/proposal.rs#L2460) | Yes minimum is inclusive on total power and strict on cast power. Civic additionally requires two principals for critical approval. |
| [Topics](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/governance/src/topics.rs#L93) and [root](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns/root/src/lib.rs#L370) | Dedicated controller for registered apps. Civic classifies every app upgrade as critical, with a delay and predecessor check. |
| [Ledger deduplication](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/ledger_suite/common/ledger_canister_core/src/ledger.rs#L233) | Retries must preserve creation time and identical transfer fields. Recovery must distinguish the [ICP block interface](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/ledger_suite/icp/ledger.did#L552) from [ICRC-3](https://github.com/dfinity/ic/blob/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/ledger_suite/icrc1/ledger/ledger.did#L626). |
