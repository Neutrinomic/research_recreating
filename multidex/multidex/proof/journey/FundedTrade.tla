-------------------------- MODULE FundedTrade --------------------------
EXTENDS Funding
CONSTANT TradeOnAck
VARIABLES chain, clock, old, flight, client, note, live
T == INSTANCE SealedTrade WITH Fault <- "none"
all == <<vars, T!vars, live>>

\* Before posting there is no trading view. The actor is already registered
\* in the separate trading model. The adapter may still be awaiting a reply.
Start ==
    /\ Init /\ live = FALSE
    /\ chain = 0 /\ clock = 0 /\ old = 0 /\ flight = 0 /\ client = 0 /\ note = 0

\* Abstract away the peer state once the credit is observed, preserving the
\* full posted receipt, ledger and block index. This direction of composition
\* requires a fixed token, one claim and no subsequent credits or withdrawals.
\* A zero in a discarded field denotes an unobserved variable, never a reset.
Project ==
    /\ ~live /\ (Posted \/ (TradeOnAck /\ ~tx.pending))
    /\ live' = TRUE
    /\ UNCHANGED <<route, exchange, ledger, checked, evidence>>
    /\ now' = 0 /\ log' = 0 /\ attempts' = 0 /\ answer' = 0
    /\ call' = 0 /\ tx' = 0 /\ rx' = 0 /\ task' = 0
    /\ replayed' = FALSE /\ rolledBack' = FALSE /\ raced' = FALSE
    /\ LET cash == IF TradeOnAck THEN Amount ELSE exchange.memory.wallet
           initial == [T!Rules!Initial EXCEPT !.accounts.buyer = cash * 1000]
       IN chain' = Chain!Start(initial)
    /\ clock' = T!Time!Start({"venue"}, T!Submitted)
    /\ old' \in {0, 1} /\ flight' = 0 /\ client' = "idle" /\ note' = "idle"

\* Give the two cross-model witnesses useful action names in TLC.
\* Partition the component actions, preserving all other steps too.
Before == ~live /\ UNCHANGED <<chain, clock, old, flight, client, note, live>>
After == live /\ UNCHANGED <<vars, live>>
ApproveAllowance == Before /\ Approve
PayLedger == Before /\ Pay
VerifyPayment == Before /\ Verify
SendClaim == Before /\ Send
StoreFrame == Before /\ Receive
AckFrame == Before /\ Ack
ApplyClaim == Before /\ Apply
OtherFunding == Before /\ (Wait \/ Archive \/ Lost \/ Late \/ Replay
                            \/ Deadline \/ Reply \/ Reconcile \/ Rest)
SubmitBid == After /\ T!Submit
AdvanceTime == After /\ T!Tick
FetchMark == After /\ T!Fetch
ReceiveMark == After /\ \E early, trap \in BOOLEAN : T!Callback(early, trap)
CancelOrder == After /\ \E who \in {"buyer","seller"} : T!Cancel(who)
OtherTrading == After /\ (T!Retry \/ T!Fallback \/ T!PullAsk)

Step ==
    \/ ApproveAllowance \/ PayLedger \/ VerifyPayment \/ SendClaim
    \/ StoreFrame \/ AckFrame \/ ApplyClaim \/ OtherFunding
    \/ Project
    \/ SubmitBid \/ AdvanceTime \/ FetchMark \/ ReceiveMark \/ CancelOrder \/ OtherTrading
Journey == Start /\ [][Step]_all

FundedBeforeTrading ==
    IF ~live THEN ExactFunding
    ELSE /\ CorrectReceipt
         /\ exchange.memory.wallet = Amount /\ exchange.memory.held = 0
         /\ exchange.memory.receipt = <<Credit>> /\ Backing = Amount
         /\ checked # L!None /\ ledger.history[checked+1] = Payment
         /\ T!M.buyer + T!M.seller + T!M.vault + T!M.treasury = 1000 * Backing
         /\ T!ExactTrade /\ T!ReleasePolicy

NeverFundedTrade ==
    IF live THEN ~(route = "pull" /\ T!Phase = "cancelled" /\ T!O.filled = 1
                   /\ T!O.via = "fresh" /\ T!O.cancelled = 1 /\ T!M.held = 0
                   /\ chain.history[Len(chain.history)].handle = 1)
    ELSE TRUE
NeverEarlyAck == IF live THEN TRUE ELSE ~(~tx.pending /\ ~Posted /\ rx.queued)
=========================================================================
