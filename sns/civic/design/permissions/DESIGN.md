# V11 neuron permissions

Civic follows the ten operative SNS permission types at dfinity/ic 49a94778d9. This local change follows the instruction to implement SNS business journeys autonomously, run model checks first and keep all funds and upgrades in local fixtures. It changes authority only on an explicit grant. Prior principals, balances, motion keys, proposal terms, journal entries and accepted payment instructions keep their existing meaning. There is no implicit grant from a motion key.

## Before and after

With a motion key, Alex can cast a motion vote for Lee. A fee change still needs Lee. Lee can now grant Alex Vote on neuron 7, review the new permission revision, and revoke it later. Alex uses that revision to cast the neuron’s single ballot, including on an open critical proposal. Vote also allows changes to following. A later revocation prevents new decisions and leaves the ballot and any previous following choices intact. The same principal acting for two owners cannot pass a critical vote alone.

A delegate holding Disburse can choose a payout account and spend dissolved stake. DisburseMaturity lets them choose a recipient for a delayed payout. Both are spending powers. Omitting the destination pays the permanent owner. SNS defaults to the caller. A queued payment remains payable to its fixed recipient after revocation. A fee sweep and the subsequent payout are separate authorizations.

## Permission rules

The permanent owner has all ten rights and retains recovery. Up to four more principals may hold any combination. The five-principal limit follows the SNS default. The separate legacy motion key stays restricted to motions. Neither membership nor a follow link creates authority.

| SNS number | Permission | What a delegate can do |
|---:|---|---|
| 1 | ConfigureDissolveState | Start or stop dissolution, increase or reset a lock under the same conditions as the owner, and set automatic staking of rewards |
| 2 | ManagePrincipals | Add or remove any delegated right, including their own spending or management rights |
| 3 | SubmitProposal | Spend rejection fees and cast the initial Yes on any proposal, including a critical action |
| 4 | Vote | Cast votes and change motion following |
| 5 | Disburse | Withdraw unlocked stake to a chosen account |
| 6 | Split | Pay the split fee and create a child for the original owner |
| 7 | MergeMaturity | Mint earned maturity into the same staking account immediately |
| 8 | DisburseMaturity | Schedule earned maturity to a chosen account |
| 9 | StakeMaturity | Stake earned maturity internally |
| 10 | ManageVotingPermission | Grant or remove 3, 4 and 10, including on themselves |

Treat both manager types as capable of exercising the powers they can grant. Removing one manager does not remove grants already given to others. An owner can clear all delegated rights in one transaction. Each right reserves its own revocation record. Adding an existing permission is idempotent. Removal rejects missing or repeated rights atomically. No one can edit the permanent owner. A stale revision cannot edit or act even if the same person is later reappointed. Claim, top-up, surplus recovery, receipt reconciliation and the motion key remain owner operations.

## State and recovery

The Council Store reducer verifies the authenticated actor, neuron ID, current revision, specific command, canonical owner and target. The original owner controls the ledger source, child subaccount, proposer limits, rejection fee and voting identity. Current rights and a reverse principal index change atomically. Rechain commits the delegate and revision in its action digest. Public envelopes omit the raw permission list. A digest offers no secrecy for guessable inputs. Existing Takt graphs bind accepted intents through completion without consulting later permissions.

An approved proposal’s initial Yes belongs to the actual submitter even if access changes before the roll publishes. For critical direct Yes votes track unique original owners and actual signers separately. The displayed support is the lower count. Two of each guarantees a pair with different owners and different signers. This is a threshold of principals. It cannot establish that two humans are independent. Previous critical approvals used only owners as signers. Preserve their counts and treat each old entry as both owner and signer. Votes by new agents cannot cross a completed exit and restake boundary.

Only revocations are allowed while splitting. Reserve room for every possible inherited right before sending. A confirmed split copies only surviving grants to the funded child and leaves the child independently managed. A decline leaves no grants on a vacant seat. A fee sweep, failed debit or partial exit preserves the remaining permissions. A full confirmed withdrawal clears all grants, expires old instructions and keeps the original owner’s recovery rights. This intentionally differs from SNS where a neuron can have no remaining controller.

## Local verification scope

The four bounded projections cover edits, action checks, single-effect settlement, reservation accounting, split inheritance, restake and independent approval. They abstract authentication, exact transfer evidence, payload validation and timer scheduling. Check corresponding native reducers and installed PocketIC journeys, including stale callers and populated upgrades. Use source and certificate checks for the retained V10 client. Maintain the existing 1,000 and 10,000 member workloads and measure populated permissions. Neither the projection nor a local run establishes production readiness.
