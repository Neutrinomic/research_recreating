--------------------------- MODULE Feed ---------------------------
EXTENDS Naturals, Sequences
CONSTANT CountAgain
VARIABLES log, volume, ack, replay, delayed, untrusted
vars == <<log, volume, ack, replay, delayed, untrusted>>
Price(i) == IF i = 1 THEN 3 ELSE 5
Init ==
    /\ log = <<>> /\ volume = 0 /\ ack = 0
    /\ replay = FALSE /\ delayed = FALSE /\ untrusted = FALSE
Import(i) ==
    /\ Len(log)+1 = i /\ log' = Append(log, i)
    /\ volume' = volume + Price(i)
    /\ UNCHANGED <<ack, replay, delayed, untrusted>>
Late(i) ==
    /\ i <= Len(log) /\ replay' = TRUE
    /\ volume' = IF CountAgain THEN volume + Price(i) ELSE volume
    /\ UNCHANGED <<log, ack, delayed, untrusted>>
Mark(i) ==
    /\ ack+1 = i /\ i <= Len(log)
    /\ ack' = i /\ UNCHANGED <<log, volume, replay, delayed, untrusted>>
Gap ==
    /\ log = <<>> /\ delayed' = TRUE
    /\ UNCHANGED <<log, volume, ack, replay, untrusted>>
Refuse ==
    /\ untrusted' = TRUE
    /\ UNCHANGED <<log, volume, ack, replay, delayed>>
Next == Gap \/ Refuse \/ (\E i \in 1..2: Import(i) \/ Late(i) \/ Mark(i))
Spec == Init /\ [][Next]_vars
ExactPrefix ==
    /\ log \in {<<>>, <<1>>, <<1,2>>}
    /\ volume = (CASE Len(log) = 0 -> 0 [] Len(log) = 1 -> 3 [] OTHER -> 8)
    /\ ack <= Len(log)
NeverReplay == ~replay
NeverRecovery == ~(delayed /\ ack = 2)
NeverPending == ~(Len(log) = 2 /\ ack = 1)
NeverRefusal == ~(untrusted /\ Len(log) = 0)
=====================================================================
