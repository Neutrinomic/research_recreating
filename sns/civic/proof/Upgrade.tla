------------------------------ MODULE Upgrade ------------------------------
EXTENDS Naturals, FiniteSets, ICRules
M == INSTANCE ICManagement
I == INSTANCE ICInstall
C == INSTANCE ICClock
CONSTANT SkipOldHash
VARIABLES clock, job, phase, sent, image, delivery, consumed, event
vars == <<clock, job, phase, sent, image, delivery, consumed, event>>

\* One KEEP-compatible registered app. Each hash stands for exact verified
\* bytes. Approvals 1 and 2 compete to upgrade the same predecessor.
App == M!Target("app", "subnet", M!Policy({"root"}, {}, {}, FALSE), 0)
Registered == {App.id}
Ids == 1..2
Op == I!Request("upgrade","keep",FALSE)
Approved(i) ==
    [id |-> i, target |-> "app", old |-> "A", wasm |-> IF i = 1 THEN "B" ELSE "C",
     args |-> i, ready |-> 1, expiry |-> 8, op |-> Op]
Code(hash) == I!Code(hash,"private",1,16,0,0)
First == [I!Empty(App.id,0) EXCEPT !.installed = TRUE, !.code = Code("A"),
                                   !.pages = 1, !.heap = 42, !.stable = 7]
day == C!Now(clock,"root")
Busy == {i \in Ids : phase[i] \in {"Checking","Sent"}}
Installed == {i \in Ids : delivery[i] = "Applied"}
Live(r) == r.ready <= day /\ C!Live(clock,"root",r.expiry)

Init ==
    /\ clock = C!Start({"root"},0)
    /\ job = [i \in Ids |-> [caller |-> "", request |-> Approved(i)]]
    /\ phase = [i \in Ids |-> "Idle"]
    /\ sent = [i \in Ids |-> [count |-> 0, at |-> 0, observed |-> ""]]
    /\ image = First /\ delivery = [i \in Ids |-> "None"]
    /\ consumed = {}
    /\ event = "None"

Tick ==
    /\ day < 8 /\ clock' = C!Advance(clock,"root",day+1)
    /\ UNCHANGED <<job, phase, sent, image, delivery, consumed, event>>

\* A refusal is observational. The same business state is explored further
\* via the sibling path without the refusal.
Refuse(reason) ==
    /\ event' = reason
    /\ UNCHANGED <<clock, job, phase, sent, image, delivery, consumed>>

\* Governance only sends its adopted tuple. An outsider can copy it.
\* A supplied bundle or argument may mismatch even on an authentic call.
Accept(i,caller,r) ==
    IF caller # "governance" THEN Refuse("Unauthorized")
    ELSE IF r.target \notin Registered THEN Refuse("Unregistered")
    ELSE IF r # Approved(i) THEN Refuse("Mismatch")
    ELSE IF phase[i] # "Idle" THEN Refuse("Replay")
    ELSE IF Busy # {} THEN Refuse("Busy")
    ELSE IF ~Live(r) THEN Refuse("OutsideWindow")
    ELSE /\ job' = [job EXCEPT ![i] = [caller |-> caller, request |-> r]]
         /\ phase' = [phase EXCEPT ![i] = "Checking"]
         /\ UNCHANGED <<clock, sent, image, delivery, consumed, event>>

\* canister_status response. Sole authority plus the held lock excludes
\* another writer between the status observation and management's effect.
\* Expiry gates dispatch, not a delayed effect from a live dispatch.
Dispatch(i) ==
    /\ phase[i] = "Checking"
    /\ UNCHANGED <<clock, job, image, consumed, event>>
    /\ LET r == job[i].request
           result == CASE ~Live(r) -> "Expired"
                     [] App.policy.controllers # {"root"} \/ ~M!CanRead(App,"root") -> "Denied"
                     [] ~SkipOldHash /\ image.code.id # r.old -> "Stale"
                     [] OTHER -> "Sent"
       IN /\ phase' = [phase EXCEPT ![i] = result]
          /\ IF result = "Sent"
             THEN /\ sent' = [sent EXCEPT ![i] = [count |-> sent[i].count + 1,
                                             at |-> day, observed |-> image.code.id]]
                  /\ delivery' = [delivery EXCEPT ![i] = "Pending"]
             ELSE UNCHANGED <<sent, delivery>>

\* Management may complete after a timeout. Install hook traps roll back
\* the target, while a later callback trap cannot undo an upgrade.
Install(i,returns) ==
    /\ delivery[i] = "Pending"
    /\ LET r == job[i].request
           post(s) == I!Hook([s EXCEPT !.globals = r.args],returns)
           fits(s) == TRUE
           out == I!Apply(image,App,"root",r.op,Code(r.wasm),"Replica",
                          I!Pass,I!Pass,I!Pass,post,fits)
       IN /\ image' = out.image
          /\ delivery' = [delivery EXCEPT ![i] = IF out.outcome = "ok" THEN "Applied" ELSE "Failed"]
    /\ UNCHANGED <<clock, job, phase, sent, consumed, event>>

Keep(x) == x
Reply(i,kind) ==
    /\ phase[i] = "Sent"
    /\ i \notin consumed /\ consumed' = consumed \cup {i}
    /\ (kind = "Lost" \/ delivery[i] \in {"Applied","Failed"})
    /\ LET known == IF delivery[i] = "Applied" THEN "Done" ELSE "Rejected"
       IN phase' = HandleResponse(phase,[phase EXCEPT ![i] = known],Keep,
                                  kind # "Lost",kind = "Reply",TRUE)
    /\ event' = kind
    /\ UNCHANGED <<clock, job, sent, image, delivery>>

\* After uncertainty, an old hash may mean the original call is still
\* queued. Keep the lock and only poll status. No second install.
Poll(i) ==
    /\ phase[i] = "Sent"
    /\ IF image.code.id = job[i].request.wasm
       THEN /\ phase' = [phase EXCEPT ![i] = "Done"]
            /\ event' = IF i \in consumed THEN "Recovered" ELSE "Observed"
       ELSE /\ phase' = phase /\ event' = "Uncertain"
    /\ UNCHANGED <<clock, job, sent, image, delivery, consumed>>

Try(i) ==
    LET a == Approved(i)
    IN \/ Accept(i,"governance",a)
       \/ Accept(i,"outsider",a)
       \/ Accept(i,"governance",[a EXCEPT !.target = "ledger"])
       \/ Accept(i,"governance",[a EXCEPT !.args = 0])
       \/ Accept(i,"governance",[a EXCEPT !.wasm = "X"])
       \/ Dispatch(i)
       \/ (\E returns \in BOOLEAN : Install(i,returns))
       \/ (\E k \in {"Lost","CallbackTrap","Reply"} : Reply(i,k))
       \/ Poll(i)

Next == \/ /\ event \notin {"Unauthorized","Unregistered","Mismatch","Replay","Busy","OutsideWindow"}
           /\ (Tick \/ (\E i \in Ids : Try(i)))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

UpgradeSafe ==
    /\ Cardinality(Busy) <= 1 /\ Cardinality(Installed) <= 1
    /\ image.heap = 42 /\ image.stable = 7 /\ image.version = Cardinality(Installed)
    /\ (Installed = {} => image = First)
    /\ \A i \in Ids :
          /\ (phase[i] # "Idle" => job[i].caller = "governance" /\ job[i].request = Approved(i))
          /\ sent[i].count = (IF delivery[i] = "None" THEN 0 ELSE 1)
          /\ (sent[i].count > 0 =>
                /\ sent[i].observed = Approved(i).old
                /\ Approved(i).ready <= sent[i].at /\ sent[i].at < Approved(i).expiry)
          /\ (delivery[i] = "Pending" => i \in Busy)
          /\ (phase[i] = "Done" => i \in Installed)
          /\ (i \in Installed =>
                /\ image.id = Approved(i).target /\ image.code.id = Approved(i).wasm
                /\ image.globals = Approved(i).args)

NeverStale == "Stale" \notin {phase[i] : i \in Ids}
NeverExpired == "Expired" \notin {phase[i] : i \in Ids}
NeverUnauthorized == event # "Unauthorized"
NeverUnregistered == event # "Unregistered"
NeverMismatch == event # "Mismatch"
NeverBusy == event # "Busy"
NeverRollback == ~(\E i \in Ids : phase[i] = "Rejected" /\ image = First)
NeverLost == ~(event = "Lost" /\ Busy \cap Installed # {})
NeverTrap == ~(event = "CallbackTrap" /\ Busy \cap Installed # {})
NeverRecovered == event # "Recovered"
NeverUncertain == ~(event = "Uncertain" /\ Busy # {} /\ Installed = {})
NeverReplay == ~(event = "Replay" /\ Installed # {} /\ Busy = {})
=============================================================================
