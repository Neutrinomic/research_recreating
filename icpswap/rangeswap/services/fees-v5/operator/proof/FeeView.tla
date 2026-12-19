------------------------------ MODULE FeeView ------------------------------
EXTENDS Integers, ICRules
CONSTANT Fault
VARIABLES run, s
vars == <<run,s>>
Id == 3
Route == [pool |-> "Pool", token0 |-> "ICP", token1 |-> "ICS",
          fee |-> 3000, listed |-> TRUE, active |-> TRUE]

\* V5 conversion, route 0 side 0. Wallet gross 100, fee 2, deposited 94.
\* Withdrawal gross 92, fee 3. Payout block zero is a valid receipt.
Paid == [id |-> Id, route |-> 0, side |-> 0, stage |-> 6, kind |-> 2,
         code |-> 0, nonce |-> 1, expires |-> 25, sentAt |-> 5,
         walletOK |-> TRUE, block |-> 0, fee1 |-> 3, deposited |-> 94,
         recipient |-> "Pool", staged |-> 2, output |-> 92, paid |-> 89]
After == [Paid EXCEPT !.code = 3, !.expires = 0, !.output = 0, !.paid = 0]
Before == [After EXCEPT !.walletOK = FALSE, !.sentAt = 0, !.deposited = 0, !.staged = 0]
Sent == [Before EXCEPT !.code = 0, !.stage = 2, !.sentAt = 5]
Empty == [Sent EXCEPT !.id = 0]
Unknown == {"Sent","AutoSent","DepositWait","SwapWait","WithdrawWait"}
Pending == {"Prepare","Deposit","Swap","Withdraw"}
Live == Unknown \cup Pending
Changes == {"ActiveChange","CompletedChange","RouteChange","RowChange","PhaseChange",
            "GenerationChange","SentChange","FloorChange"}
Invalid == {"WrongReceiver","WrongSide","WrongRoute","Evicted","BadNet","BadStage",
            "WrongKind","WrongLiveKind","BadSent","BadWallet","BadDeposit","BadOutput","BadPaid",
            "NoSend","Paused","Guest","Recipient","Duplicate","Both","Future","Absent"}
Rows == {"Paid","PaidOlder","Automatic","Before","After","Claimed"}
Balance(wallet,staged,credit) == [wallet |-> wallet, staged |-> staged, credit |-> credit]
Unavailable == Balance(-1,-1,-1)
Init ==
    /\ run \in Rows \cup Live \cup Changes \cup Invalid \cup {"Unreadable","Trap","Missing"}
    /\ s = [pc |-> "First", first |-> 0, second |-> 0, balance |-> Unavailable,
            calls |-> 0, writes |-> 0, view |-> "None", history |-> 0,
            credit |-> -1, staged |-> -1, wallet |-> -1, net |-> 0, block |-> -1]

Row ==
    CASE run = "Automatic" -> [Paid EXCEPT !.nonce = 0]
      [] run = "Before" -> Before
      [] run \in {"After","Claimed"} -> After
      [] run = "WrongSide" -> [Paid EXCEPT !.side = 1]
      [] run = "WrongRoute" -> [Paid EXCEPT !.route = 2]
      [] run = "Evicted" -> [Paid EXCEPT !.id = Id+1]
      [] run = "BadNet" -> [Paid EXCEPT !.paid = 86]
      [] run = "BadStage" -> [Paid EXCEPT !.stage = 4]
      [] run = "WrongKind" -> [Paid EXCEPT !.kind = 3]
      [] run = "NoSend" -> [Paid EXCEPT !.sentAt = 0]
      [] run = "Recipient" -> [Paid EXCEPT !.recipient = "Other"]
      [] run = "Absent" -> Empty
      [] run = "BadSent" -> [Before EXCEPT !.sentAt = 2]
      [] run = "BadWallet" -> [Before EXCEPT !.walletOK = TRUE]
      [] run = "BadDeposit" -> [Before EXCEPT !.deposited = 1]
      [] run = "BadOutput" -> [Before EXCEPT !.output = 1]
      [] run = "BadPaid" -> [Before EXCEPT !.paid = 1]
      [] OTHER -> Paid
Active ==
    LET expires == IF run \in Unknown THEN 25 ELSE 0
    IN CASE run = "Prepare" -> [Sent EXCEPT !.stage = 1, !.sentAt = 0]
         [] run \in {"Sent","Both","SentChange"} -> Sent
         [] run = "AutoSent" -> [Sent EXCEPT !.nonce = 0]
         [] run = "WrongLiveKind" -> [Sent EXCEPT !.kind = 4]
         [] run \in {"Deposit","DepositWait"} ->
               [Sent EXCEPT !.stage = 3, !.walletOK = TRUE, !.staged = 98, !.expires = expires]
         [] run \in {"Swap","SwapWait"} ->
               [After EXCEPT !.stage = 4, !.code = 0, !.expires = expires]
         [] run \in {"Withdraw","WithdrawWait"} ->
               [Paid EXCEPT !.stage = 5, !.paid = 0, !.expires = expires]
         [] OTHER -> Empty

\* A bundle abstracts info, status, route and logs(Id-1,1). Matching bundles are
\* observations only. They cannot establish an atomic snapshot across peers.
First ==
    [receiver |-> IF run = "WrongReceiver" THEN "Other" ELSE "Fees",
     controller |-> run # "Guest", paused |-> run = "Paused", generation |-> 8,
     active |-> Active, phase |-> IF run \in {"Automatic","AutoSent"} THEN 4 ELSE 0,
     earliest |-> IF run = "Evicted" THEN Id+1 ELSE 1,
     completed |-> CASE run \in {"PaidOlder","Claimed"} -> Id+1
                     [] run = "Evicted" -> Id+512
                     [] run \in Live \cup {"WrongLiveKind","Future","SentChange"} -> Id-1
                     [] OTHER -> Id,
     duplicate |-> run = "Duplicate", route |-> Route,
     log |-> IF run \in Live \cup {"WrongLiveKind","SentChange"} THEN Empty ELSE Row]
Second ==
    CASE run = "ActiveChange" -> [First EXCEPT !.active = [Sent EXCEPT !.id = Id+1]]
      [] run = "SentChange" -> [First EXCEPT !.active.sentAt = 6]
      [] run = "FloorChange" -> [First EXCEPT !.earliest = 2]
      [] run = "CompletedChange" -> [First EXCEPT !.completed = Id+2]
      [] run = "RouteChange" -> [First EXCEPT !.route.fee = 500]
      [] run = "RowChange" -> [First EXCEPT !.log.block = 1]
      [] run = "PhaseChange" -> [First EXCEPT !.phase = 1]
      [] run = "GenerationChange" -> [First EXCEPT !.generation = 9]
      [] OTHER -> First
Go(v,p) == s' = [v EXCEPT !.pc = p]
\* balances is one controller update that reads peers. No client command.
Balances ==
    /\ s.pc = "Balances"
    /\ Dispatched(TRUE,0,TRUE,TRUE)
    /\ Go([s EXCEPT !.calls = @+1],"Callback")
Same(v) == v
BalancesNow ==
    CASE run = "Claimed" -> Balance(92,2,0)
      [] run = "Before" -> Balance(100,0,0)
      [] run \in {"Deposit","Sent","AutoSent"} -> Balance(0,98,0)
      [] run \in {"After","DepositWait","Swap"} -> Balance(0,2,94)
      [] run = "Unreadable" -> Unavailable
      [] OTHER -> Balance(0,2,0)
CallbackRead ==
    /\ s.pc = "Callback"
    /\ LET got == HandleResponse(Unavailable,BalancesNow,Same,run # "Missing",run # "Trap",FALSE)
       IN Go([s EXCEPT !.balance = got],"Second")
ReadBack ==
    /\ s.pc = "Second"
    /\ Go([s EXCEPT !.second = Second],"Classify")

Pinned(a,c) == a.receiver = "Fees" /\ a.route = Route /\
               c.route = 0 /\ c.side = 0 /\ c.recipient = "Pool"
NoFunding(c) == c.sentAt = 0 /\ ~c.walletOK /\ c.deposited = 0 /\
                c.output = 0 /\ c.paid = 0
Current(c) ==
    IF c.stage = 2 \/ (c.stage \in 3..5 /\ c.expires # 0)
    THEN IF Fault = "Pending" THEN "Paid" ELSE "Unknown"
    ELSE IF c.stage \in 1..5 THEN "Pending" ELSE "Unavailable"
History(c,credit) ==
    IF c.stage # 6 THEN "Unavailable"
    ELSE IF Fault = "CreditPaid" /\ credit > 0 THEN "Paid"
    ELSE IF c.code = 0 /\ c.sentAt > 0 /\ c.paid > 0 /\ c.deposited > 0 /\
            (c.paid+c.fee1 = c.output \/ Fault = "Net") THEN "Paid"
    ELSE IF c.code # 3 THEN "Unavailable"
    ELSE IF NoFunding(c) \/ Fault = "Price" THEN "Before"
    ELSE IF c.sentAt > 0 /\ c.walletOK /\ c.deposited = 94 /\ c.output = 0 /\ c.paid = 0
         THEN "After" ELSE "Unavailable"
Command(a) == IF a.completed < Id THEN a.active ELSE a.log
Observe(a,credit) ==
    LET c == Command(a)
        bound == (Pinned(a,c) \/ Fault = "Identity") /\ (c.kind = 2 \/ Fault = "Kind")
        allowed == (a.controller /\ ~a.paused) \/ Fault = "Controller"
        retained == a.earliest <= Id /\ a.completed - Id < 512 /\ a.log.id = Id
    IN IF ~bound \/ ~allowed \/ a.duplicate THEN "Unavailable"
       ELSE IF a.completed < Id THEN
               IF a.log.id = 0 /\ c.id = Id /\ c.id = a.completed+1 THEN Current(c)
               ELSE "Unavailable"
       ELSE IF (retained \/ Fault = "Evicted") /\ a.active.id # Id THEN History(c,credit)
       ELSE "Unavailable"
Read ==
    /\ s.pc = "First"
    /\ IF Observe(First,-1) = "Unavailable"
       THEN Go([s EXCEPT !.view = "Unavailable"],"Done")
       ELSE Go([s EXCEPT !.first = First],"Balances")
Classify ==
    /\ s.pc = "Classify"
    /\ LET a == s.first
           c == Command(a)
           stable == (a = s.second \/ Fault = "Drift") /\ (s.balance.credit >= 0 \/ Fault = "Read")
           view == IF stable THEN Observe(a,s.balance.credit) ELSE "Unavailable"
           visible == view # "Unavailable"
       IN Go([s EXCEPT !.view = view,
                !.history = IF visible THEN c.deposited ELSE 0,
                !.wallet = IF visible THEN s.balance.wallet ELSE -1,
                !.staged = IF visible THEN s.balance.staged ELSE -1,
                !.credit = IF ~visible THEN -1 ELSE IF Fault = "Stale" /\ view = "After"
                           THEN c.deposited ELSE s.balance.credit,
                !.net = IF view = "Paid" THEN c.paid ELSE 0,
                !.block = IF view = "Paid" THEN c.block ELSE -1,
                !.writes = IF Fault = "Write" /\ view = "Unknown" THEN 1 ELSE 0],"Done")
Next == /\ UNCHANGED run
        /\ (Read \/ Balances \/ CallbackRead \/ ReadBack \/ Classify \/ UNCHANGED s)
Spec == Init /\ [][Next]_vars
SafeFeeView ==
    /\ s.calls <= 1 /\ s.writes = 0
    /\ (s.pc = "Done" =>
          /\ s.calls = (IF run \in Invalid THEN 0 ELSE 1)
          /\ (s.view # "Unavailable" => Balance(s.wallet,s.staged,s.credit) = s.balance)
          /\ (s.view # "Paid" => s.net = 0 /\ s.block = -1)
          /\ CASE run \in {"Paid","PaidOlder","Automatic"} ->
                       s.view = "Paid" /\ s.net = 89 /\ s.block = 0 /\ s.history = 94
               [] run \in Unknown -> s.view = "Unknown"
               [] run \in Pending -> s.view = "Pending"
               [] run = "Before" -> s.view = "Before"
               [] run \in {"After","Claimed"} ->
                      s.view = "After" /\ s.history = 94 /\ s.staged = 2 /\
                      s.credit = (IF run = "Claimed" THEN 0 ELSE 94)
               [] OTHER -> s.view = "Unavailable")
NeverSent == ~(run = "Sent" /\ s.view = "Unknown")
NeverPaid == ~(run = "Paid" /\ s.view = "Paid" /\ s.block = 0)
NeverAutomatic == ~(run = "Automatic" /\ s.view = "Paid")
NeverPending == ~(run = "Withdraw" /\ s.view = "Pending")
NeverAwait == ~(run = "WithdrawWait" /\ s.view = "Unknown")
NeverBefore == s.view # "Before"
NeverAfter == ~(s.view = "After" /\ s.history = 94 /\ s.credit = 94)
NeverClaimed == ~(s.view = "After" /\ s.history = 94 /\ s.credit = 0)
NeverSubmitted == ~(s.view = "Unknown" /\ s.history = 0 /\ s.credit = 94)
NeverOlder == ~(run = "PaidOlder" /\ s.view = "Paid")
NeverDrift == ~(run \in Changes /\ s.view = "Unavailable")
NeverMissing == ~(run = "Missing" /\ s.view = "Unavailable")
NeverEvicted == ~(run = "Evicted" /\ s.view = "Unavailable")
NeverWrongKind == ~(run = "WrongKind" /\ s.view = "Unavailable")
=============================================================================
