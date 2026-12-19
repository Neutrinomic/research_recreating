# Confirm once and recover the outcome

[Consent.tla](Consent.tla) checks the proposed client behavior in J-03, J-08, J-09, H-05 and R-08 of [the product specification](../../../MULTIDEX.md). The reference [confirmation and tool handling](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/frontend/src/assistant.js#L1435-L1488) and [saved conversation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/frontend/src/assistant.js#L1831-L1902) motivate a distinction between an unanswered proposal and a submitted action whose result is unknown.

A ticket or proposed assistant action shows Alice a buy of 2 SOL at 101. The maximum debit including the fee ceiling is 202.202 ICPUSD. Her simulated wallet starts at 250. The venue records the order and hold in one Rechain dispatch. The IC ingress result can disappear independently. The single cancellation is eligible and has no intervening fill. It clears the hold and preserves the 250 balance.

| Player action | Required result |
|---|---|
| Decline, reload before confirming or change the reviewed terms | Send nothing. A changed proposal requires fresh review. |
| Confirm, then lose the tab before dispatch | Keep an owner-scoped record. On return check the outcome. Never send automatically. |
| Confirm and lose the reply, then click again | Only one placement is sent. Show uncertainty until the current receipt is known. |
| Switch to Bob between dispatch and execution | Alice’s update can commit while Bob is signed in. His view stays empty. |
| Return as Alice | Read the current receipt with her key. Ignore a delayed reply from her earlier session, even though the same principal has returned. |
| Poll while staged, lose the cancellation reply, read the closed receipt and then deliver the earlier poll | Keep the cancellation and zero hold. An empty lookup captured before placement also cannot erase a newer receipt. |

The controls accept altered terms, send twice, send automatically on return, treat response loss as refusal, expose an earlier session’s reply or overwrite a cancellation with a stale poll. Each must violate `ConsentSafety`.

**Bounds.** One proposal, one owner-scoped key, two principals in three successive sessions, one delayed query at a time and two receipt revisions. Reauthentication and private recovery of the original key are assumed. The saved intent is an abstract private record. The model excludes credential storage, external provider consent, rendering, simultaneous tabs, expiry, fresh user-authorized retries and eventual delivery. Completion can remain uncertain indefinitely. [Trade scheduling](../trade/SealedTrade.tla) checks cancellation timing and partial fills separately.
