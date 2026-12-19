# A simulated funding claim

This separate design model explores an optional ICRC adapter for the 250 ICPUSD starting balance in [the worked trade](../../../MULTIDEX.md#12-follow-one-trade-through-the-exchange). The reference uses a simulated Bridge. The exchange in this model already knows the player and has reserved 250 of that player's play allowance. Their wallet starts empty. No live tokens move.

## Proposed workflow

1. **Fund the adapter.** The player can transfer 250 directly from a balance of 251 using ICRC-1. Alternatively, with 252, approve the adapter for 251 with an expected allowance of zero, then let it pull 250 using ICRC-2. The ledger burns one unit on each successful operation. Approval alone never earns credit. Both paths use the same fixed token, beneficiary and season.
2. **Find the payment.** A lost ledger response permits one retry with the identical dated request and caller. A duplicate or an expired retry can follow a committed payment. The adapter checks ICRC-3 history against a pinned tip, walks back to genesis across the optional archive and matches the exact request. Keep the reservation until a credit commits. A refused or unresolved transfer leaves the claim uncredited. Releasing abandoned reservations needs a separate policy.
3. **Deliver the claim.** The proposed Takt task asks the exchange to post the verified credit. Reactor stores the frame before the application acts. An acknowledgement can therefore arrive while the player still sees zero. An IC call with an unknown outcome can arrive after retransmission.
4. **Post once.** Rechain records the wallet credit, the receipt and consumption of the reservation together. A trap leaves the frame queued. Replaying a completed claim must leave all three owners unchanged. A business reply can complete the task. A deadline keeps the task awaiting a reply. Even a spendable credit can leave the task blocked indefinitely. In this model only a malformed business reply ends that wait and enables reconciliation against the exchange’s exact durable receipt. Independent status lookup during a live call remains a design requirement.

## What the check establishes

`ExactFunding` checks ledger balances and burned fees, effective allowance, correspondence between ledger and history, exact transfer backing, a single local receipt, conservation of the reservation, replay and the implication from workflow completion to wallet credit. It compares the stored receipt with the intended player, token, amount, season, exact transfer and checked block independently of the credit constructor. On every queued frame it also evaluates a trapped turn and requires unchanged exchange state and inbox. After posting, a separate reducer probe gives the wallet another 250-unit reservation and requires the old claim to be refused even with sufficient funds. This probe checks the receipt guard in isolation. Each witness below names a deliberately false predicate that TLC must refute.

| Witness | Required path |
|---|---|
| `NeverDirect` | Direct transfer, credit and completion |
| `NeverRecovered` | Delegated payment, duplicate, both blocks archived, trapped dispatch, retry, repeated claim and reconciliation |
| `NeverUncertain` | Acknowledged but still queued, with an expired workflow deadline |
| `NeverRefused` | Approval expires before the pull and no credit posts |
| `NeverExpiredRetry` | A retry is too old yet valid history recovers the first payment |
| `NeverOverlap` | The earlier frame arrives while a retransmission is in flight |
| `NeverLate` | The first frame arrived late, credit has posted and transport has acknowledged |
| `NeverUntrusted`, `NeverWrongLedger`, `NeverStale` | The payment exists, yet a failed certificate verdict, mismatched ledger or stale tip leaves it unverified |

[CompleteOnAck.cfg](CompleteOnAck.cfg) deliberately finishes the task on acknowledgement. The trace `Pay → Verify → Send → Receive → Ack` violates `ExactFunding` before the exchange processes the queued frame. The workspace proof expects this failure. Four other controls bypass trust, credit the wrong beneficiary, commit on a trap or spend the second reservation. The last two errors fail the per-state probes. The corresponding trace ends where that bad operation becomes possible.

**Bounds.** One request, one player, one ledger, two accounts, clock values 0–2, a one-tick deduplication window, approval expiring at tick 1, at most two payment attempts, two history blocks, one delivery stream and one remote task. The first transfer either fails or commits, possibly with a lost reply. The model uses a symbolic digest, external certificate verdict and trusted peer identities. It assumes an authenticated receipt lookup. No proof covers actual certificates, provider behavior, a generated workflow, Rust or Wasm. Progress requires available history, delivery, servicing of queued frames and eventual reply or reconciliation. This run checks safety and possible recovery only.

From the app root, set `TLC_JAR` to the SDK-pinned TLA+ tools 1.7.4 JAR and run `cdk-rsx proof check --design-only`. The funding checks in [the proof plan](../verification.toml) use `--target ic --standard icrc`.
