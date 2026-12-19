------------------------------ MODULE NeuronSplit ------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES source, book, bank, time, event
vars == <<source, book, bank, time, event>>

\* One token step is the 0.0001 CIV ledger charge. A parent has 31 CIV.
\* A clock step is one half-year. The owner can split the 31 CIV neuron
\* with a one-year delay, or one already running to an absolute deadline.
CIV == 10000
Minimum == 10 * CIV
Initial == 31 * CIV
Maturity == 2 * CIV
Fee == 1
Owner == "Alice"
Followee == 4
OwnerCount == 9999
Original(unlock, debt) ==
    [owner |-> Owner, amount |-> Initial, fees |-> debt, maturity |-> Maturity,
     unlock |-> unlock, delay |-> IF unlock = 0 THEN 2 ELSE 0,
     origin |-> IF unlock = 0 THEN -4 ELSE 0, follow |-> Followee]
Empty ==
    [owner |-> "", amount |-> 0, fees |-> 0, maturity |-> 0,
     unlock |-> 0, delay |-> 0, origin |-> 0, follow |-> 0]

\* The first election was frozen before the split. Abstract voting
\* weights by stake less fees. Lock bonus arithmetic is a separate check.
Weight(n) == n.amount - n.fees
Init ==
    /\ source \in { Original(u,f) : u \in {0,2}, f \in {0,CIV} }
    /\ book = [phase |-> "Initial", parent |-> source, child |-> Empty,
               old |-> <<Weight(source)>>, count |-> OwnerCount, writers |-> 0,
               full |-> FALSE, request |-> 0, active |-> FALSE, parentVote |-> 0,
               childVote |-> 0, supporters |-> 0, seen |-> FALSE]
    /\ bank = [main |-> Initial, sub |-> 0, wallet |-> 0, charges |-> 0, sends |-> 0]
    /\ time = 0 /\ event = "Init"

Refuse(e) ==
    /\ event' = e /\ UNCHANGED <<book, bank, time>>

\* Occupancy, reverse follower room and a hold are sampled at admission.
\* Do not allocate a usable seat or editable embryo before a bound receipt.
Start(caller,gross,condition) ==
    /\ book.phase = "Initial"
    /\ IF caller # Owner THEN Refuse("Outsider")
       ELSE IF condition \notin {"Free","FollowFull"} THEN Refuse(condition)
       ELSE IF gross < Minimum + Fee THEN Refuse("SmallChild")
       ELSE IF Weight(source) - gross < Minimum THEN Refuse("SmallParent")
       ELSE /\ \E fits \in BOOLEAN :
                 /\ book' = IC!Commit(book,
                      [book EXCEPT !.phase = "Reserved", !.count = @+1,
                       !.request = gross, !.full = (condition = "FollowFull"), !.writers = @+1,
                       !.child = [Empty EXCEPT !.owner = Owner],
                       !.active = (Fault = "Early")], TRUE, fits)
                 /\ event' = IF fits THEN "Reserved" ELSE "Rollback"
            /\ UNCHANGED <<bank, time>>

Pending == book.phase \in {"Reserved", "Waiting"}
Admit ==
    \/ \E amount \in {Minimum, Minimum+Fee, 20*CIV, 20*CIV+1, 21*CIV+1} :
         Start(Owner, amount, "Free")
    \/ Start("Eve", Minimum+Fee, "Free")
    \/ \E reason \in {"Held", "Withdrawal", "AtLimit", "FollowFull", "Read"} :
         Start(Owner, Minimum+Fee, reason)

\* A retry uses the original payment identity. The effect and observation
\* are distinct. No uncertain transfer may release the child or parents.
Charge ==
    [bank EXCEPT !.main = @ - book.request,
                 !.sub = @ + book.request - Fee, !.charges = @ + Fee,
                 !.sends = @ + 1]
Send ==
    /\ Pending
    /\ \E outcome \in {"Lost", "Reply", "Unavailable"} :
        LET available == outcome # "Unavailable"
            commit == available /\ (bank.sends = 0 \/ Fault = "Replay")
        IN /\ bank' = IF commit THEN Charge ELSE bank
           /\ book' = [book EXCEPT !.phase = "Waiting",
                        !.seen = @ \/ (outcome = "Lost")]
           /\ event' = outcome
    /\ UNCHANGED time

\* Split settlement is a single local write. Conclusive non-dispatch,
\* e.g. pre-dispatch decline, leaves zero spend and the old active stake.
Decline ==
    /\ book.phase = "Reserved" /\ bank.sends = 0
    /\ book' = [book EXCEPT !.phase = "Declined", !.child = Empty]
    /\ event' = "Declined" /\ UNCHANGED <<bank, time>>

Child ==
    [source EXCEPT !.amount = book.request - Fee, !.follow = IF book.full THEN 0 ELSE Followee, !.fees = 0, !.maturity = 0,
                   !.unlock = IF Fault = "Soon" /\ @ # 0 THEN 1 ELSE @]
Publish ==
    LET parent == [source EXCEPT !.amount = @ - book.request - (IF Fault = "Loss" THEN 1 ELSE 0)]
    IN [book EXCEPT !.phase = "Settled", !.parent = parent, !.child = Child, !.active = TRUE,
                    !.old = IF Fault = "Rewrite" THEN <<Weight(parent)>> ELSE @]

Settle ==
    /\ Pending /\ bank.sends = 1
    /\ \E valid, fits \in BOOLEAN :
        /\ book' = IC!Commit(book,Publish,valid,fits)
        /\ event' = IF ~valid THEN "Mismatch" ELSE IF fits THEN "Applied" ELSE "Trap"
    /\ UNCHANGED <<bank, time>>

\* Two independent frozen ballots can disagree. A critical approval
\* counts at most one direct supporter for the same controlling principal.
Vote(which, choice) ==
    /\ book.phase = "Settled" /\ time = 0
    /\ IF which = 1 THEN book.parentVote = 0 ELSE book.childVote = 0
    /\ LET fresh == choice = 1 /\ (Fault = "Double" \/ (book.parentVote # 1 /\ book.childVote # 1))
       IN /\ book' = [book EXCEPT
                !.parentVote = IF which = 1 THEN choice ELSE @,
                !.childVote = IF which = 2 THEN choice ELSE @,
                !.supporters = IF fresh THEN @ + 1 ELSE @]
          /\ event' = "Vote"
    /\ UNCHANGED <<bank, time>>

StartTimer(n) ==
    IF n.unlock # 0 THEN n
    ELSE [n EXCEPT !.unlock = time + n.delay, !.delay = 0, !.origin = 0]
Dissolve(which) ==
    /\ book.phase \in {"Settled", "ChildPaid", "ParentPaid"}
    /\ LET parent == IF which = 1 THEN StartTimer(book.parent) ELSE book.parent
           child == IF which = 2 THEN StartTimer(book.child) ELSE book.child
       IN /\ parent # book.parent \/ child # book.child
          /\ book' = [book EXCEPT !.parent = parent, !.child = child]
    /\ event' = "Dissolve" /\ UNCHANGED <<bank,time>>
Tick ==
    /\ book.phase \in {"Settled", "ChildPaid", "ParentPaid", "Waiting"}
    /\ time < 3 /\ time' = time+1 /\ event' = "Tick" /\ UNCHANGED <<book,bank>>

\* Full payments abstract the confirmed owner exit. The separate exit
\* model covers fee collection, retry identity and intermediate states.
Exit(which) ==
    /\ book.phase \in {"Settled", "ChildPaid", "ParentPaid"}
    /\ LET n == IF which = 1 THEN book.parent ELSE book.child
       IN /\ n.amount > 0 /\ n.fees = 0
          /\ IF n.unlock = 0 \/ n.unlock > time THEN Refuse("Locked")
             ELSE /\ book' = [book EXCEPT
                        !.parent.amount = IF which = 1 THEN 0 ELSE @,
                        !.child.amount = IF which = 2 THEN 0 ELSE @,
                        !.phase = IF @ # "Settled" THEN "Paid"
                                   ELSE IF which = 2 THEN "ChildPaid" ELSE "ParentPaid"]
                  /\ bank' = [bank EXCEPT
                        !.main = IF which = 1 THEN 0 ELSE @,
                        !.sub = IF which = 2 THEN 0 ELSE @,
                        !.charges = @ + Fee, !.wallet = @ + n.amount - Fee]
                  /\ event' = "Paid" /\ UNCHANGED time

Step ==
    \/ Admit \/ Send \/ Decline \/ Settle
    \/ (Pending /\ Refuse("Busy"))
    \/ \E which \in 1..2 : Dissolve(which) \/ Exit(which)
    \/ \E which, choice \in 1..2 : Vote(which, choice)
    \/ Tick \/ UNCHANGED vars
Next == /\ Step /\ UNCHANGED source
Spec == Init /\ [][Next]_vars

Published == book.phase \in {"Settled", "ChildPaid", "ParentPaid", "Paid"}
LockPreserved(n, target) ==
    /\ n.follow = target /\ n.owner = Owner
    /\ IF source.unlock > 0 THEN n.unlock = source.unlock /\ n.origin = 0 /\ n.delay = 0
       ELSE IF n.unlock = 0 THEN n.delay = source.delay /\ n.origin = source.origin
            ELSE n.unlock >= source.delay /\ n.delay = 0 /\ n.origin = 0

NeuronSplitSafe ==
    /\ bank.main + bank.sub + bank.wallet + bank.charges = Initial
    /\ bank.sends \in 0..1 /\ book.writers \in 0..1
    /\ book.count <= 10000 /\ book.old = <<Weight(source)>>
    /\ book.active = Published
    /\ book.supporters = IF 1 \in {book.parentVote,book.childVote} THEN 1 ELSE 0
    /\ IF Published THEN
           /\ bank.sends = 1 /\ LockPreserved(book.parent,Followee)
           /\ LockPreserved(book.child,IF book.full THEN 0 ELSE Followee)
           /\ book.parent.fees = source.fees /\ book.child.fees = 0
           /\ book.parent.maturity = source.maturity /\ book.child.maturity = 0
           /\ book.parent.amount = bank.main /\ book.child.amount = bank.sub
           /\ IF book.phase = "Settled"
              THEN /\ Weight(book.parent) >= Minimum /\ Weight(book.child) >= Minimum
                   /\ Weight(book.parent) + Weight(book.child) + Fee = Weight(source)
              ELSE time >= 2
       ELSE /\ book.parent = source /\ book.child.amount = 0 /\ book.supporters = 0
            /\ (bank.sends = 1 => Pending)

NeverFullDirect == ~(event = "Applied" /\ book.full /\ book.child.follow = 0 /\ book.parent.follow = Followee)
NeverExact == ~(event = "Applied" /\ Weight(book.child) = Minimum)
NeverParentMinimum == ~(event = "Applied" /\ source.fees > 0 /\ Weight(book.parent) = Minimum)
NeverNoRoom == event # "AtLimit"
NeverHeld == event # "Held"
NeverDust == event # "SmallChild"
NeverShort == event # "SmallParent"
NeverOutsider == event # "Outsider"
NeverRefused == ~(event = "Busy" /\ book.seen)
NeverMismatch == event # "Mismatch"
NeverRetry == ~(event = "Applied" /\ book.seen /\ source.unlock = 2 /\ time > 0)
NeverTrap == event # "Trap"
NeverRollback == event # "Rollback"
NeverDeclined == event # "Declined"
NeverOpposed == ~(book.parentVote = 1 /\ book.childVote = 2)
NeverOneSupporter == ~(book.parentVote = 1 /\ book.childVote = 1 /\ book.supporters = 1)
NeverLocked == event # "Locked"
NeverChildPaid == ~(book.phase = "ChildPaid" /\ book.parent.unlock = 0)
NeverBoth == ~(book.phase = "Paid" /\ source.unlock = 0)
=============================================================================
