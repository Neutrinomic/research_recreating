------------------------------ MODULE Fuel ------------------------------
EXTENDS Integers, Sequences, FiniteSets
IC == INSTANCE ICRules
Call == INSTANCE ICCall
L == INSTANCE ICRCLedger
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Each unit is 10,000 e8s. The two ledgers deliberately have identical
\* first transfers and block indices. Their principals remain distinct.
Routes == 1..2
Gross == 10000
Fee == 1
Day == 500 * Gross
Opening == 3 * Gross
Ops == L!Account("operator",L!None)
Customer == L!Account("customer-reserve",L!None)
Target == L!Account("mint",7)
Request == L!Transfer(Ops.sub,Target,Gross-Fee,Fee,1347768404,1)
Exact == [caller |-> Ops.owner, arg |-> Request]
StartLedger == L!Start([a \in {L!Key(Ops),L!Key(Customer),L!Key(Target)} |->
                   IF a = L!Key(Ops) THEN Opening ELSE IF a = L!Key(Customer) THEN 50000 ELSE 0])
Pay(k,fee) ==
    LET arg == IF Fault = "fee" THEN [Request EXCEPT !.amount = Gross] ELSE Request
        sender == IF Fault = "custody" THEN Customer.owner ELSE Ops.owner
    IN L!Apply(s.ledgers[k],L!Policy(fee,10,0,FALSE),2,sender,arg)
Key(k,b) == [ledger |-> k, block |-> b]
NoKey == Key(0,0)
Mint(k) == IF k = 1 THEN 11 ELSE 17
Owners == <<"treasury","meter","topup">>
Start(n) == [treasury |-> <<Opening,Opening>>, meter |-> n,
             topup |-> [pending |-> NoKey, ambiguous |-> FALSE, counted |-> {},
                        gross |-> 0, cycles |-> 0]]
Fund(d,a) ==
    CASE a.op = "debit" -> [d EXCEPT ![a.key.ledger] = @ - (IF Fault = "net" THEN Gross-Fee ELSE Gross)]
      [] a.op = "refused" /\ Fault # "keep" -> [d EXCEPT ![a.key.ledger] = @ + Gross]
      [] a.op = "unknown" /\ Fault = "refund" -> [d EXCEPT ![a.key.ledger] = @ + Gross]
      [] a.op = "terminal" /\ Fault = "terminal" -> [d EXCEPT ![a.key.ledger] = @ + Gross]
      [] a.op = "retry" /\ Fault = "respend" -> [d EXCEPT ![a.key.ledger] = @ - Gross]
      [] OTHER -> d
Topup(d,a) ==
    CASE a.op = "unknown" -> [d EXCEPT !.ambiguous = TRUE]
      [] a.op \in {"accepted","proof"} -> [d EXCEPT !.ambiguous = FALSE, !.pending = a.key]
      [] a.op = "terminal" -> [d EXCEPT !.pending = NoKey]
      [] a.op = "mint" ->
            LET already == IF Fault = "index" THEN \E p \in d.counted : p.block = a.key.block
                           ELSE a.key \in d.counted
            IN IF already /\ Fault # "twice"
               THEN IF Fault = "erase" THEN [d EXCEPT !.pending = NoKey] ELSE d
               ELSE [d EXCEPT !.pending = NoKey, !.counted = @ \cup {a.key},
                              !.gross = @ + Gross, !.cycles = @ + Mint(a.key.ledger)]
      [] OTHER -> d
Rule(owner,d,a) ==
    CASE owner = "treasury" -> R!Accept(Fund(d,a))
      [] owner = "meter" ->
            R!Accept(IF a.op = "accepted" \/ (a.op = "unknown" /\ Fault # "budget")
                        \/ (a.op = "proof" /\ Fault = "remeter") THEN d + Gross ELSE d)
      [] OTHER -> R!Accept(Topup(d,a))
Record(op,key) ==
    LET result == R!Dispatch(s.chain,Owners,[op |-> op,key |-> key],Rule,TRUE,FALSE)
    IN IC!Commit(s.chain,result.state,result.kind = "commit",TRUE)
Mem == s.chain.memory
Top == Mem.topup
K == s.route
Here == Key(K,0)
Landed(k) == Len(s.ledgers[k].history) = 1
Init ==
    \E n \in {0,Day-Gross} :
        s = [opening |-> n, route |-> 1, chain |-> R!Start(Start(n)), phase |-> "ready",
             ledgers |-> <<StartLedger,StartLedger>>, call |-> Call!Initial,
             blocked |-> {}, first |-> "none", waiting |-> {}, delivered |-> {},
             remote |-> {}, queued |-> 0, event |-> "start", valid |-> TRUE]

\* One shared period. At the cap a controller can still choose a manual
\* burn. Neither caller can bypass the unresolved-transfer interlock.
StartSpend ==
    /\ s.phase = "ready"
    /\ \E kind \in {"manual","auto","small","visitor"} :
       LET amount == IF kind = "small" THEN 100 ELSE Gross
           over == Mem.meter + amount > Day
           allow == /\ kind # "visitor" \/ Fault = "authority"
                    /\ amount > 100 * Fee \/ Fault = "threshold"
                    /\ IF kind = "auto" THEN ~over \/ Fault = "cap"
                       ELSE ~over \/ Fault # "manual"
           permitted == kind = "manual" \/ (kind = "auto" /\ (K = 1 \/ s.opening = 0))
       IN s' = [s EXCEPT !.valid = (allow = permitted), !.event = kind,
                !.chain = IF allow THEN Record("debit",Here) ELSE @,
                !.call = IF allow THEN Call!Perform(@,IC!Dispatched(TRUE,0,TRUE,TRUE)) ELSE @,
                !.phase = IF allow THEN "sent" ELSE @]
Compete ==
    /\ s.phase \in {"sent","ambiguous","pending"}
    /\ \E kind \in {"manual","auto"}, peer \in Routes :
       LET admit == CASE s.phase = "sent" -> Fault = "inflight"
                      [] s.phase = "ambiguous" -> Fault = "ambiguous"
                      [] OTHER -> Fault = "pending"
       IN s' = [s EXCEPT !.chain = IF admit THEN Record("debit",Key(peer,0)) ELSE @,
                !.blocked = IF s.phase = "ambiguous" THEN @ \cup {kind} ELSE @]
Outcome ==
    /\ s.phase = "sent"
    /\ \E result \in {"accepted","badFee","unknownPaid","unknownOpen"} :
       LET decline == result = "badFee"
           unknown == result \in {"unknownPaid","unknownOpen"}
           absent == result = "unknownOpen"
           paid == Pay(K,IF decline THEN 2 ELSE Fee)
           transfer == IF absent THEN s.ledgers[K] ELSE paid.state
           reply == IF absent THEN s.call ELSE Call!Received(s.call)
       IN /\ paid.status = (IF decline THEN "BadFee" ELSE "Ok")
          /\ s' = [s EXCEPT !.ledgers[K] = transfer, !.event = result,
                  !.call = IF unknown THEN Call!Unknown(reply,absent) ELSE Call!Returned(reply),
                  !.phase = IF unknown THEN "ambiguous" ELSE IF decline THEN "refused" ELSE "pending",
                  !.chain = Record(IF unknown THEN "unknown" ELSE IF decline THEN "refused"
                                   ELSE "accepted", Key(K,IF result = "accepted" THEN paid.value ELSE 0))]
LateTransfer ==
    /\ s.phase = "ambiguous" /\ s.call.late
    /\ s' = [s EXCEPT !.ledgers[K] = Pay(K,Fee).state, !.call = Call!LateArrival(@), !.event = "late"]

\* A verified receipt is a pinned ledger, an accepted index and the
\* original complete transaction. A claimed index alone proves nothing.
Reconcile ==
    /\ s.phase = "ambiguous"
    /\ \E probe \in {"exact","foreign","block","untrusted","memo","amount","target"} :
       LET peer == IF probe = "foreign" THEN 3-K ELSE K
           index == IF probe = "block" THEN 1 ELSE 0
           proof == CASE probe = "memo" -> [Exact EXCEPT !.arg.memo = 0]
                      [] probe = "amount" -> [Exact EXCEPT !.arg.amount = Gross]
                      [] probe = "target" -> [Exact EXCEPT !.arg.to = Customer]
                      [] OTHER -> Exact
           available == index < Len(s.ledgers[peer].history)
           valid == /\ (peer = K \/ Fault = "ledger")
                    /\ (probe # "untrusted" \/ Fault = "trust")
                    /\ (proof = Exact \/ Fault = "terms")
                    /\ IF available THEN s.ledgers[peer].history[index+1] = proof \/ Fault = "terms"
                       ELSE Fault = "absent"
       IN s' = [s EXCEPT !.valid = (valid = (probe = "exact" /\ Landed(K))),
                !.event = IF valid THEN "proved" ELSE "rejected",
                !.phase = IF valid THEN "pending" ELSE @,
                !.chain = IF valid THEN Record("proof",Key(peer,index)) ELSE @]

\* A failed response can follow a successful remote mint. Notification
\* retries use the original accepted ledger and block, never a new transfer.
Notify ==
    /\ s.phase = "pending" /\ s.queued < 2
    /\ \E outcome \in IF s.first = "none" THEN {"lost","processing","terminal","delayed"}
                      ELSE {"delayed"} :
       LET retry == s.first # "none"
           key == CASE retry /\ Fault = "reroute" -> Key(3-K,Top.pending.block)
                    [] retry /\ Fault = "reblock" -> Key(K,1)
                    [] OTHER -> Top.pending
           queued == outcome = "delayed"
           op == CASE outcome = "terminal" -> "terminal"
                   [] outcome = "lost" /\ Fault = "premature" -> "mint"
                   [] retry -> "retry"
                   [] OTHER -> "notify"
       IN s' = [s EXCEPT !.valid = (key = Here /\ Landed(K)),
                !.first = IF retry THEN @ ELSE outcome,
                !.chain = Record(op,key), !.event = outcome,
                !.phase = IF outcome = "terminal" THEN "terminal" ELSE @,
                !.remote = IF outcome \in {"lost","delayed"} THEN @ \cup {key} ELSE @,
                !.waiting = IF queued THEN @ \cup {<<key,s.queued+1>>} ELSE @,
                !.queued = IF queued THEN @ + 1 ELSE @]
Deliver ==
    /\ \E job \in s.waiting :
       LET key == job[1]
           first == key \notin Top.counted
       IN s' = [s EXCEPT !.waiting = @ \ {job}, !.delivered = @ \cup {job},
                !.chain = IF first \/ Fault \in {"twice","erase"} THEN Record("mint",key) ELSE @,
                !.phase = IF first THEN "minted" ELSE @,
                !.event = IF first THEN "success" ELSE "duplicate"]
NextLedger ==
    /\ K = 1 /\ s.phase = "minted"
    /\ s' = [s EXCEPT !.route = 2, !.phase = "ready", !.first = "none", !.queued = 0,
             !.blocked = {}, !.event = "advance", !.call = Call!Initial]
Next == StartSpend \/ Compete \/ Outcome \/ LateTransfer \/ Reconcile \/ Notify
        \/ Deliver \/ NextLedger \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent charges from the current phase and delivered callback set.
Stage(k) == IF k < K THEN "minted" ELSE IF k = K THEN s.phase ELSE "ready"
Charged(k) == Stage(k) \notin {"ready","refused"}
Metered(k) == Charged(k) /\ Stage(k) # "sent"
Confirmed == {job[1] : job \in s.delivered}
Money(k,account) == s.ledgers[k].balances[L!Key(account)]
FuelSafety ==
    /\ s.valid
    /\ Top.ambiguous = (s.phase = "ambiguous")
    /\ Top.pending = (IF s.phase = "pending" THEN Here ELSE NoKey)
    /\ Mem.meter = s.opening + Gross * Cardinality({k \in Routes : Metered(k)})
    /\ Top.counted = Confirmed /\ Confirmed \subseteq s.remote
    /\ Top.gross = Cardinality(Confirmed) * Gross
    /\ Top.cycles = (IF Key(1,0) \in Confirmed THEN 11 ELSE 0)
                   + (IF Key(2,0) \in Confirmed THEN 17 ELSE 0)
    /\ Call!Live(s.call) = (s.phase = "sent")
    /\ \A k \in Routes :
       /\ Mem.treasury[k] = Opening - (IF Charged(k) THEN Gross ELSE 0)
       /\ Money(k,Customer) = 50000
       /\ Money(k,Ops) = Opening - (IF Landed(k) THEN Gross ELSE 0)
       /\ Money(k,Target) = (IF Landed(k) THEN Gross-Fee ELSE 0)
       /\ s.ledgers[k].history = (IF Landed(k) THEN <<Exact>> ELSE <<>>)
       /\ (Stage(k) \in {"pending","terminal","minted"} => Landed(k))
       /\ (Landed(k) => Metered(k))
       /\ (Stage(k) = "minted") = (Key(k,0) \in Confirmed)
    /\ R!Replays(Start(s.opening),Owners,Rule,s.chain)

NeverDebit == ~(K = 1 /\ s.phase = "sent" /\ Mem.treasury[1] = 20000 /\ Money(1,Ops) = 30000)
NeverTooSmall == ~(s.phase = "ready" /\ s.event = "small" /\ Len(s.chain.history) = 0)
NeverVisitor == ~(s.phase = "ready" /\ s.event = "visitor" /\ Len(s.chain.history) = 0)
NeverRefused == ~(K = 1 /\ s.phase = "refused" /\ Mem.treasury[1] = Opening
                  /\ Mem.meter = s.opening /\ ~Landed(1))
NeverNet == ~(K = 1 /\ s.event = "accepted" /\ Money(1,Target) = 9999
              /\ Money(1,Ops) = 20000 /\ Top.pending = Key(1,0))
NeverOpen == ~(K = 1 /\ s.phase = "ambiguous" /\ ~Landed(1) /\ s.blocked = {"auto","manual"}
               /\ Mem.treasury[1] = 20000 /\ Mem.meter = s.opening + Gross)
NeverPaidUnknown == ~(K = 1 /\ s.phase = "ambiguous" /\ Landed(1)
                      /\ s.blocked = {"auto","manual"} /\ Top.pending = NoKey)
NeverInsufficient == ~(s.phase = "ambiguous" /\ s.event = "rejected" /\ ~Landed(K))
NeverLate == ~(s.phase = "ambiguous" /\ s.event = "late" /\ Landed(K) /\ Top.ambiguous)
NeverProved == ~(s.event = "proved" /\ Top.pending = Here /\ ~Top.ambiguous
                 /\ s.blocked = {"auto","manual"} /\ Len(s.ledgers[K].history) = 1)
NeverLost == ~(K = 1 /\ s.event = "lost" /\ Here \in s.remote /\ Top.cycles = 0 /\ Top.pending = Here)
NeverRetry == ~(K = 1 /\ s.first = "lost" /\ s.event = "success" /\ Top.cycles = 11
                /\ Top.gross = 10000 /\ Mem.treasury[1] = 20000 /\ Len(s.ledgers[1].history) = 1)
NeverProcessing == ~(K = 1 /\ s.first = "processing" /\ s.event = "success" /\ Top.cycles = 11)
NeverDouble == ~(K = 1 /\ s.first = "lost" /\ s.event = "duplicate" /\ Cardinality(s.delivered) = 2
                 /\ Top.gross = 10000 /\ Top.cycles = 11 /\ Len(s.ledgers[1].history) = 1)
NeverTerminal == ~(K = 1 /\ s.phase = "terminal" /\ Top.pending = NoKey /\ Top.cycles = 0
                   /\ Mem.treasury[1] = 20000 /\ s.chain.history[Len(s.chain.history)].op = "terminal")
NeverCap == ~(K = 2 /\ s.phase = "ready" /\ s.event = "auto" /\ Mem.meter = Day)
NeverManual == ~(K = 2 /\ s.event = "accepted" /\ Mem.meter = Day + Gross)
NeverPrior == ~(K = 2 /\ s.phase = "pending" /\ s.event = "duplicate" /\ Top.pending = Key(2,0))
NeverIndependent == ~(K = 2 /\ Top.counted = {Key(1,0),Key(2,0)} /\ Top.cycles = 28
                      /\ Top.gross = 20000 /\ Cardinality(s.delivered) = 4)
===============================================================================
