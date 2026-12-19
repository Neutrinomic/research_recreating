# Try Civic locally

Prepare the ordinary Wasm, test ledgers and example app as described in the [project setup](../README.md#run-the-application-locally). From the Civic directory, start a disposable PocketIC session. Use your own manifest path if you chose a different build directory.

```sh
manifest=target/civic-v9-checks/build/civic.manifest.json
CIVIC_REWARDS=1 bash examples/play-local.sh "$manifest"
```

The launcher tries the V9 qualification image first, then V8 and legacy builds in descending order. Select an explicit manifest to reproduce a particular version. Profile proposals require V9.

Omit `CIVIC_REWARDS=1` for the default fixed supply. The enabled demo starts a fresh local sale with daily rounds at a flat 5% annual test rate. It does not change any previous installation. The five callers and their balances are local fixtures. Use `help` for the command list and `quit` to discard the session.

## Change the public DAO profile

Start a fresh V9 session. Type each command on a separate line.

```text
profile
profile_edit {"name":"Civic Garden","description":"Member-run public garden"}
use 2
poll 1
vote 1 yes
days 6
close 1
days 1
execute 1
profile
```

Member 1 reviews the public profile and proposes a new name and description. The initial Yes vote belongs to the proposing neuron. Member 2 reads the exact fields before voting. The fee, app permissions, token name and wallet balances stay unchanged. Calling `execute 1` immediately after the decision is too early. If a response is lost, check `poll 1` and `profile` before taking any further action.

The JSON object accepts one or more strings named `name`, `description`, `url` and `logo`. An omitted field stays untouched. Use an HTTPS URL and a base64 PNG data URI for a logo. The local terminal prints a hash of the URI and never opens a link. Use `metadata_patch` on governance to inspect the submitted bytes. Use `on 5 profile_edit {"name":"Civic Orchard"}` to propose with a child neuron after reviewing `profile`. A motion signer cannot supply a critical vote. Two neurons under one principal still count as one supporter.

Overlapping approvals can conflict. If an earlier execution changed a selected field, even if it later changed back, the pending edit cannot be executed. Review the current profile before proposing a replacement. A change to a different field leaves the original approval usable.

## Review a proposal before voting

Use `polls` for one page of proposals and the current deadlines. Type `poll 1` for the first proposal. If you have a child neuron, `on 6 poll 1` selects neuron 6 for that single inspection. The displayed power was frozen when the proposal was submitted. A new stake or newly created child can vote in a later proposal. Use `publish 1` to help complete a pending roll.

A grant needs **more than 67%** of votes cast and Yes votes carrying **at least 20%** of all eligible power. At least two owners must vote Yes. A 67 to 33 result fails. Two neurons under the same owner count as one supporter. Check the recipient, gross debit, expected net transfer and rejection fee before voting. For an upgrade, compare the pinned module and argument hashes.

Motions need more than half of votes cast and Yes votes carrying at least 3% of all eligible power. Following applies only to motions. A copied ballot counts immediately and cannot be changed later. After an early decision, a remaining vote can earn maturity on an enabled launch without changing the outcome. Refresh the deadline if the lead changes or the Yes total crosses 3%.

Use `grant_icp 5 0.1` for a test ICP grant or `grant 5 25` for CIV. Read both the current balance and the limits based on the opening balance in `poll`. Votes do not reserve funds. When the spending allowance is tight, older unused approvals on the same asset have priority. Concurrent approvals may exceed what the DAO can pay before expiry. Check `poll` for the execution and ledger block. For an app upgrade use `resume_upgrade 2` to reconcile proposal 2 with root after a lost reply.

The V3 demo displays escrow and accepted bids separately. Only the buyer can confirm a deposit. Use `show` to check proposal capacity. One principal can have two open votes as proposer across all neurons. Early decisions among the latest 16 proposals also count until the voting deadline. Up to 16 child positions are available to each principal over the lifetime of the DAO. A full delegate leaves a child voting directly. Changing whom you follow affects future motions. Vote before the original delegate on an earlier motion to make your own choice.

After a rejection, the fee reduces power and stays due at withdrawal. You can top up a locked neuron once the hold resolves. The V3 receipt distinguishes fee collection from paying your chosen account. Use `payment` with the execution ID to check the destination, fee, memo and timing of a blocked transfer. A confirmed split refusal closes that memo. Check `split_status` before using a new one. Use `custody` for current controllers.

## Follow one member

Members 1–4 participate in the sale. Member 5 starts with no CIV. Propose a grant big enough to cover the transfer and staking fees and leave 100 CIV of recorded stake.

```text
grant 5 100.0002
use 2
vote 1 yes
days 6
close 1
days 1
execute 1
use 5
stake 100
key 4
split 20 123
mine
```

In this fresh session, member 5 now holds primary neuron 5 with 80 CIV and child neuron 6 with 19.9999 CIV. The final number in `split` is an owner-chosen memo. Use `split_status 123` to check that exact request. An identical request returns the same execution. In any other session check `mine` for the actual neuron IDs.

The child inherited the parent's lock, age and signer. Revoke the primary signer, then let member 4 use the child's remaining permission. A decisive vote fixes the outcome. On a rewards-enabled motion, voters can still participate until its deadline.

```text
revoke
motion Publish the minutes
use 1
vote 2 yes
use 2
vote 2 yes
use 3
vote 2 yes
use 4
vote_as 2 6 no
use 5
on 6 revoke
days 6
close 2
settle
settle
settle
rewards
on 6 maturity
```

If the scheduler is still counting or crediting, repeat `settle`. Each call advances one bounded step. The prefix `on 6` applies only to that command. Without a prefix, neuron actions use your primary position.

Stake half the child's maturity, then reserve three payouts. The second request uses half of what remains after the first. Each request saves its own destination and seven-day deadline. You can append a 64-digit hexadecimal subaccount after a recipient's member number.

```text
on 6 stake_maturity 50
on 6 auto_stake on
on 6 cash 50 2
on 6 cash 50
on 6 cash 100 2
days 7
on 6 maturity
```

The timer helps finalize due payments. Use `on 6 collect` for each remaining due request, checking `on 6 maturity` after each. Check the recipient with `wallet 2`. For an interrupted payment, use `payment EXECUTION`, then `resume EXECUTION` or `reconcile EXECUTION BLOCK` with that exact ledger receipt. A missing receipt can leave a payment held.

## Check the lock before starting a countdown

A small balance left after a partial exit may have different motion and critical power. Use `mine` or `show` to see both. With a one-year fixed lock a fresh 5 CIV balance gives 5.625 motion votes. It cannot provide the second owner for a grant. Proposing needs enough CIV for the rejection charge plus a withdrawable balance.

With the relative delay command, use `increase 86400` to add one day to a lock, or `on 6 increase 86400` for the child. A countdown stays active. The delay cannot exceed eight years. Review the current lock if this fails. Only use `relock 86400` after expiry if you intend to lock your stake again. You must still start the new countdown with `dissolve` before withdrawing.

Run `clock` for the simulated Unix second. In a build that supports `set_dissolve_timestamp`, use `on 6 target UNIX_SECOND` with a later second to increase the delay, capped at eight years. A running countdown keeps running. An expired position locks again. A fixed lock still needs `dissolve` to start its countdown. Starting the countdown resets the age bonus. Stopping it starts aging again from zero. The terminal prints the resulting lock state.

## Withdraw only the child

```text
on 6 dissolve
days 366
on 6 withdraw 5 2
mine
on 6 exit
on 6 maturity
mine
```

The partial withdrawal sends 4.9999 CIV to member 2. The remaining 14.9999 CIV stays unlocked. The final exit sends the remainder less the fee to member 5. The parent stays locked and the child's previously staked maturity becomes available.

### Merge rewards directly into stake

With `CIVIC_REWARDS=1` on V5, try `on 6 merge 100` on the child after the full exit above. Check `on 6 maturity` for the receipt and `mine` for the unlocked stake. Use `on 6 exit` to withdraw that balance. On a locked neuron the new stake keeps the existing lock and dilutes age. The percentage uses remaining free maturity, rounded down. It must exceed the transfer fee and the full amount is minted into the same staking account. Only the owner can merge. A pending transfer holds the amount until confirmation or a definite refusal. Review `payment` with its execution number. After 23 hours use `on 6 recover_merge 7` with the operation number from the held merge. Repeat on a partial search. A verified absence restores free maturity. A new request after confirmation spends another portion.

## Check a missing withdrawal

Run `mine` or `show`. If the last exit is waiting, use `payment EXECUTION` to check the original recipient, subaccount, gross amount, fee and status. A payment execution and its operation have separate numbers. Never deposit again to settle a hold.

For example, if the blocked withdrawal belongs to child 6 and shows operation 7, use `on 6 recover_exit 7` after 23 hours. Use `recover_exit 7` for the primary, including an unclaimed deposit. Only the owner can request this check. Earlier versions lack this command.

* If the search needs more pages, repeat the same command. An interruption leaves the payment held. On V7, searches for withdrawals and maturity merges can continue even when ordinary payment history is full. Some pages may need to be read again after an interruption.
* If the original transfer is found, check the execution and `mine`. For Fees, the separate member payout still needs your instruction.
* If no debit posted and the hold is released, review the balance and recipient before making a new request. An unpaid fee remains due. Nothing is sent by the check itself.

## Replay the assertions

Run both scripted demos with the same ordinary candidate. Each command creates a new local DAO. The rewards scenario also verifies a recipient subaccount and the mint block.

```sh
demo=$(mktemp -d "$PWD/target/demo.XXXXXXXX")
cdk-rsx test --artifact "$manifest" --scenario examples/try-civic.mjs --output "$demo/default.json"
CIVIC_REWARDS=1 cdk-rsx test --artifact "$manifest" --scenario examples/try-civic.mjs --output "$demo/rewards.json"
```

### Find a stalled settlement

Use [the settlement helper](settlement-help.mjs) with the trusted local Swap binding and a function returning the replica time in nanoseconds. Call `settlementPage(swap, nowNs, after = 0n, limit = 32)` and pass its `next` cursor until it returns `null`. Read `printSettlement(row)` for the stage, transfer identity and time limits. Inspection never submits a payment.

At `FindReceipt`, use the exact ledger block when available. Starting with V4, a helper can also check an expired buyer transfer for nonpayment and recover it. This can move money. Follow [the review and recovery steps](../JOURNEYS.md#find-a-stalled-settlement). This operation applies only to buyer funding and ICP collection.

## Local ticket purchase

Run `bash play.sh sale` in the sibling `civic-assurance` directory. In a fresh local session use `open`, `ticket 1`, `deposit 0.4`, `show`, `deposit 0.6` and `confirm 0`. Use the ticket number shown in your own session. Check the accepted amount with `show`. You can cancel an unconfirmed minimum with `cancel 0`. Escrow stays in place. If the sale closes without counting a deposit, check the phase, use `refund` when eligible and verify the receipt and wallet. All balances here are disposable PocketIC balances.

## Share authority on one neuron

Start a fresh local session with the V11 build. Type `mine` to confirm your primary neuron ID. The example uses neuron 1. Each change uses the current permission revision. A stale revision fails even after reappointment.

```text
rights 1
allow 1 0 5 Vote,SubmitProposal
use 5
assigned
rights 1
delegate 1 1 motion Publish a monthly report
use 1
remove 1 1 5 SubmitProposal
rights 1
clear_rights 1 2
use 5
assigned
```

Member 5 can vote on critical proposals, change following, make proposals and risk a rejection fee. The final list should be empty. Removing a manager leaves grants they already issued in place. Check each child separately after a split. The legacy motion key has its own `revoke` command.

Read the [ten permissions](../design/permissions/DESIGN.md) before granting any of them. ManagePrincipals can give itself spending rights. Disburse and DisburseMaturity can send funds to any permitted account. A delegate must name a recipient or type `owner` in the local client. Accepted payments keep their recipient and can settle after revocation. A Fees receipt only pays a rejection fee. Check access and the receipt before requesting the remaining withdrawal.

## Find a CIV transaction

Start the local V12 walkthrough. Use the exact block number from the previous page when going farther back. Try these commands in the local session.

```text
directory
history 1
stake_history 1
subaccounts 1
history 1 0
```

Member 1 can have a zero wallet balance while neuron 1 holds the purchase. Confirm the neuron ID with `mine`. For a subaccount use `history 1 -` followed by its 64 hexadecimal digits. For an older page replace the dash with the previous page's last block number. A cursor of zero asks for blocks strictly older than block zero. Refresh to see newly appended transactions or subaccounts.

Check the live ledger balance and sync state separately. The index can be behind during settlement or recovery. A missing row does not mean payment failed. Check `payment ID` and the ledger block before trying another withdrawal. The public index only covers CIV. It does not show ICP or unminted maturity.
