# Recovery for the pool creator’s wallet

## Journey and decision

The [specification](../../../../SPEC.md#7-pay-for-and-create-a-pool) distinguishes the creation wallet from trading funds. In the previous [pricing client](../pricing/README.md) an application supplied a shared journal. A pending movement on a standard ledger required the user to find its block number. The installed creator tests used a memory journal and a fixture ledger for creation fees.

Take a creator who staged 14 atoms and expects 12 after a fee of 2. The registry sweeps the 14 and loses the reply. A new session must find the signed funding plan, keep the credit pending and locate the sweep on the original ledger. After owner approval the registry checks the evidence and credits 12 once. An allowance deposit of 12 with fee 3 instead debits 15 and credits 12. A pending withdrawal of 12 leaves no spendable credit and requires a distinct outgoing receipt. No activity in the creation wallet may authorize a swap.

The right to create a pool costs the original price even if governance changes it. Once the buyer returns that right, restore its purchase price once. Keep the return and subsequent withdrawal separate. Never infer a return from a missing code. Creation is a separate command carrying its own request and original ticket.

## Boundaries

- Keep the existing creator client, ledger contracts and generated V5 Wire unchanged. The new components implement the existing journal interface and supply evidence for ordinary registry `move_funds` requests. Preserve activation, terminal recovery and surplus commands under their existing, separate rules. No registry, pool, storage layout, Rechain action, Takt workflow or Reactor task changes.
- In one private journal per network, owner, registry and manager, insert a complete immutable intent before submission. A race has one winner. Discard only the same writer’s unchanged intent before a send or after an authoritative empty rejection. An unanswered transfer, an invalid reply, a closed prompt or a process restart must leave the record available. Reopening storage grants no authority to send. Preserve exact integer amounts and display information.
- Recovery starts from the original owner’s receipt. A saved intent with an absent receipt remains unresolved. To anchor before sending, require that both checks around the certified tip see the next unused request and no saved intent. Otherwise start at genesis. Commit a complete verified prefix with its candidates and immutable original terms. A funding source, destination, amount, fee, timestamp, memo, asset or ticket mismatch cannot settle the payment.
- Ask for explicit approval of the unique candidate, exact registry, owner, manager, gross, fee, net, ticket, request and Wire bytes. Check the original row, wallet identity and certified prefix again. Submit only `reconcile_at` to that registry, once per current review. A dropped response requires a fresh authoritative read. Display a successful payment only for a matching completed receipt. An empty scan or a gap cannot release any obligation. Other trackers and rights remain independent.
- Use the existing IC SDK certificate verification and trusted root, private durable local storage and an authenticated owner adapter. The caller must not trust a network key supplied by a ledger. Retain recovery when token display metadata is offline or issuance is disabled.

## Local verification

Run the [bounded design](proof/verification.toml) with deliberate controls before code changes. Check the actual V5 and C14 releases and both cached DFINITY ICRC ledger modules locally. Force a bounded call to expire after commitment for staged funding, an allowance pull and a withdrawal on separate installations. Require archived inclusion, explicit approval, correct physical balances, an unchanged ledger length during recovery and an independent fresh activation after the original-price refund. Verify that incomplete evidence and a changed owner leave the reservation and journal intact. No public network or real funds are used.
