# CIV wallet history and service discovery

This change follows the instruction to implement SNS member journeys autonomously and test entirely locally. The source reference is dfinity/ic 49a94778d9, especially rs/sns/init/src/lib.rs, rs/sns/root/canister/root.did and rs/ledger_suite/icrc1/index-ng. The index is the original ICRC index installed in PocketIC. Only Civic's service directory, launch validation and payment rules run inside the RSX image.

## A member's view

Lee disburses unlocked CIV to a personal subaccount. If indexing pauses after a payout, Lee can still check the ledger balance, the payment ID and the proven block. The history view explains how many blocks the index has read, shows any lag and advises checking the ledger receipt before sending again. Stopping the index cannot cancel a payout, authorize a retry, stall a refund or lock stake. Wallet history and staking account history are distinct. Pending maturity and ICP never count as wallet CIV. Account and transaction information on these ledgers is public.

History runs newest first. Resume with the last returned ID unchanged. Zero is a valid block ID. Later appends above the page do not duplicate or omit older records. Subaccounts run in increasing byte order with exclusive cursors, including the default account and drained accounts when present. New subaccounts behind a cursor require a refresh. Per-page observations do not make a snapshot across pages.

## Identity and authority

Fresh configurations require a unique canonical index principal distinct from the five existing services, registered apps and original app controllers. The root directory lists static configured IDs. Live archives remain discoverable through the ledger. The swap checks that governance and root agree and verifies the reciprocal ICRC-106 and ledger_id links before opening. Recheck the sale window after awaits. A service ID, controller or code change cannot be authenticated by these replies alone. Retain the independent module and controller handoff checks.

The immutable Settings owner stores the index separately. Preserve the existing config response, receipts, funding identities and action encodings for older launches. On upgrade, existing unindexed roles remain unindexed, regardless of supplied installer arguments. A legacy installation has a usable ledger balance and no pinned history. Upgrade all peers together before opening a pending sale. A newly bound index cannot receive fresh grants, stake withdrawals or maturity payouts on any subaccount, including through delegated commands. Keep historical receipt verification independent of new admissions.

## Evidence and limits

IndexBind checks distinctness, peer agreement, outages, sale time and retained identity. IndexSpend separates recipient admission and dispatch from receipt recovery. IndexPage checks exclusive cursors, gaps and insertions. IndexView distinguishes outage, missing and changed bindings, lag, disagreement and unchanged counts. Only a stable ledger length, reciprocal identity, matching index count and matching live account balance justify describing an account read as synchronized. This observation is neither a certified proof of inclusion nor an atomic read. It can become stale immediately. Queries never authorize payment. Controllers, malicious services, cycle exhaustion, archive availability and unbounded progress remain outside these finite models.

Check installed Wasm against the two pinned ledgers, direct index methods, failed launches, the member client, concurrent activity, archive rollover, halted indexing, catch-up, protected recipients and upgrades. Exercise the local community sizes separately. Do not infer production safety or complete SNS compatibility from passing these checks.
