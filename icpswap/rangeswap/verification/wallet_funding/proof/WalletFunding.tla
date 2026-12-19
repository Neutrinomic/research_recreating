--------------------------- MODULE WalletFunding ---------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES rows, preview, reloaded
vars == <<rows, preview, reloaded>>
Callers == {"tab1", "tab2"}
Ids == 1..2
Kinds == {"approve", "stage"}
NoPlan == 3
Pending == \E i \in DOMAIN rows : rows[i].state = "uncertain"
Init == /\ rows = <<>>
        /\ preview = [tab \in Callers |-> NoPlan]
        /\ reloaded = FALSE
Review(tab) ==
  /\ ~Pending
  /\ preview' = [preview EXCEPT ![tab] = Len(rows)]
  /\ UNCHANGED <<rows, reloaded>>
QuotedAt == 1
Expires == 3
Reserve(tab,id,kind,now) ==
  /\ Len(rows) < 2 /\ preview[tab] # NoPlan
  /\ QuotedAt <= now /\ now < Expires
  /\ (~Pending \/ Bug = "Race")
  /\ (preview[tab] = Len(rows) \/ Bug \in {"Stale","Race"})
  /\ ((\A i \in DOMAIN rows : rows[i].id # id) \/ Bug = "Reuse")
  /\ rows' = Append(rows,[id |-> id, kind |-> kind, epoch |-> preview[tab],
                        stored |-> Bug # "Late", state |-> "uncertain", ledger |-> "none",
                        now |-> now, stamp |-> IF Bug = "OldQuote" THEN QuotedAt ELSE now])
  /\ preview' = [preview EXCEPT ![tab] = NoPlan]
  /\ reloaded' = FALSE
Reload ==
  /\ Pending
  /\ reloaded' = TRUE
  /\ preview' = [tab \in Callers |-> NoPlan]
  /\ UNCHANGED rows
Send(i) ==
  /\ rows[i].state = "uncertain" /\ rows[i].ledger = "none"
  /\ \E effect \in {"paid","refused"} : rows' = [rows EXCEPT ![i].ledger = effect]
  /\ UNCHANGED <<preview,reloaded>>
Observe(i) ==
  /\ rows[i].state = "uncertain"
  /\ \/ /\ rows[i].ledger = "paid"
        /\ rows' = [rows EXCEPT ![i].state = "confirmed"]
     \/ /\ rows[i].ledger = "refused" /\ ~reloaded
        /\ rows' = [rows EXCEPT ![i].state = "refused"]
     \/ /\ Bug = "Expiry" /\ reloaded
        /\ rows' = [rows EXCEPT ![i].state = "refused"]
     \/ /\ Bug = "Mismatch" /\ rows[i].ledger = "none"
        /\ rows' = [rows EXCEPT ![i].state = "confirmed"]
  /\ UNCHANGED <<preview,reloaded>>
Next == (\E tab \in Callers : Review(tab) \/ (\E id \in Ids, kind \in Kinds, now \in 0..3 : Reserve(tab,id,kind,now)))
        \/ (\E i \in DOMAIN rows : Send(i) \/ Observe(i)) \/ Reload \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

FundingSafe ==
  /\ \A i \in DOMAIN rows :
       LET r == rows[i]
       IN /\ r.ledger # "none" => r.stored
          /\ r.epoch = i-1
          /\ r.stamp = r.now /\ QuotedAt <= r.stamp /\ r.stamp < Expires
          /\ r.state = "confirmed" => r.ledger = "paid"
          /\ r.state = "refused" => r.ledger = "refused"
  /\ Len(rows)=2 => (rows[1].state # "uncertain" /\ rows[1].id # rows[2].id)
NeverBlocked == ~(Pending /\ Len(rows)=1 /\ preview["tab2"]=0 /\ rows[1].ledger="paid")
NeverRestored == ~(reloaded /\ Pending /\ rows[1].ledger="paid")
NeverApproval == ~(reloaded /\ rows[1].kind="approve" /\ rows[1].state="confirmed")
NeverTransfer == ~(reloaded /\ rows[1].kind="stage" /\ rows[1].state="confirmed")
NeverRefused == ~(Len(rows)=2 /\ rows[1].state="refused" /\ rows[2].state="confirmed")
NeverWaited == ~(Len(rows)=1 /\ rows[1].stamp > QuotedAt /\ rows[1].ledger="paid")
============================================================================
