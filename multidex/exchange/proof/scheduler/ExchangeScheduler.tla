------------------------ MODULE ExchangeScheduler ------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
Call == INSTANCE ICCall
CONSTANT Fault
VARIABLES app, lanes, paid, sends, spotCalls, expired, exitWaiting, event
vars == <<app, lanes, paid, sends, spotCalls, expired, exitWaiting, event>>

\* Each lane represents a distinct owner and ledger, all using client key 7.
\* All three withdrawals are already prepared. Each reservation includes
\* the ledger fee in native atoms. The other accounts are independent.
Keys == 1..3
Charge == <<11000, 110, 5500>>
Limit == 2
Active == {k \in Keys : Call!Live(lanes[k])}
Callbacks == {k \in Keys : lanes[k].phase = "received"}
Urgent == exitWaiting \/ Callbacks # {} \/ app.ready # {}
Pressure == Cardinality(Active) = Limit \/ Cardinality(app.slots) = Limit
Regular == ~Urgent \/ Fault = "jump"
\* 9 log positions remain. Protect 6 for recovery, including 3 for
\* confirmations. These tiny thresholds exercise both inclusive edges.
NormalRoom == app.room > 6 \/ Fault = "tail"
RecoveryRoom == app.room > 3
InitialSpot == <<100100, 0, 0, 0, 0, 100000000>>
FilledSpot == <<0, 99950, 75, 75, 100000000, 0>>
Init ==
    /\ app = [phase |-> <<"prepared","prepared","prepared">>,
              slots |-> {}, ready |-> {}, locked |-> Charge,
              posts |-> <<0,0,0>>, recovery |-> 0, room |-> 9,
              exitHeld |-> 500, exitFree |-> 0, spot |-> InitialSpot]
    /\ lanes = [k \in Keys |-> Call!Initial]
    /\ sends = << <<>>, <<>>, <<>> >> /\ paid = {} /\ spotCalls = 0 /\ expired = FALSE
    /\ exitWaiting = FALSE /\ event = "initial"

\* Immutable payment instructions stand for the exact original peer bytes.
\* A single deadline stands for min(intent expiry, ledger dedup horizon).
Request(k) == [owner |-> k, ledger |-> k, key |-> 7, created |-> 0, debit |-> Charge[k]]
Attempts(k) == Len(sends[k])
RoomFor(k) == (k \in app.slots \/ Cardinality(app.slots) < Limit)
              /\ (Cardinality(Active) < Limit \/ Fault = "logical")
Start(k, trap) ==
    /\ Regular /\ RecoveryRoom
    /\ LET fresh == app.phase[k] = "prepared"
           retry == app.phase[k] = "unknown" /\ Attempts(k) < 2
                    /\ (~expired \/ Fault = "expired") /\ k \notin app.ready
           bug == Fault = "repeat" /\ lanes[k].phase = "sent"
           allow == (((fresh \/ retry) /\ Call!Ready(lanes[k])) \/ bug)
                     /\ (RoomFor(k) \/ Fault = "over")
           proposed == [app EXCEPT !.phase[k] = "sent", !.slots = @ \cup {k},
                                  !.room = @ - 1]
           request == IF retry /\ Fault = "redate" THEN [Request(k) EXCEPT !.created = 1]
                      ELSE Request(k)
           commit == IC!Dispatched(allow, 0, ~trap, TRUE)
       IN /\ ~trap \/ (k = 1 /\ allow)
          /\ app' = IC!Commit(app, proposed, allow /\ ~trap, TRUE)
          /\ lanes' = IF commit THEN [lanes EXCEPT ![k] = Call!Perform(@, TRUE)] ELSE lanes
          /\ sends' = IF commit THEN [sends EXCEPT ![k] = Append(@, request)] ELSE sends
          /\ event' = CASE (~allow \/ trap) /\ <<app',lanes',sends'>> # <<app,lanes,sends>>
                            -> "badFrame"
                        [] commit /\ Urgent -> "jumped"
                        [] commit /\ (k \in Active \/ (Attempts(k) > 0 /\
                              (expired \/ app.phase[k] # "unknown"))) -> "badSend"
                        [] trap -> "sendTrap"
                        [] commit -> IF fresh THEN "sent" ELSE "resent"
                        [] fresh -> "full"
                        [] app.phase[k] = "unknown" /\ expired -> "expired"
                        [] app.phase[k] = "unknown" /\ Attempts(k) = 2 -> "limit"
                        [] k \in Active -> "busy"
                        [] OTHER -> "retry"
    /\ UNCHANGED <<paid, spotCalls, expired, exitWaiting>>

\* Each remote ledger executes independently. Assume an exact duplicate
\* never causes a second transfer. Lane 1 admits a late original even
\* during its single explicit retry. The other lanes take direct replies.
Peer(k) ==
    /\ lanes[k].phase = "sent"
    /\ lanes' = [lanes EXCEPT ![k] = Call!Received(@)]
    /\ paid' = paid \cup {k} /\ event' = "paid"
    /\ UNCHANGED <<app, sends, spotCalls, expired, exitWaiting>>
LatePeer ==
    /\ lanes[1].late
    /\ lanes' = [lanes EXCEPT ![1] = Call!LateArrival(@)]
    /\ paid' = paid \cup {1} /\ event' = "latePeer"
    /\ UNCHANGED <<app, sends, spotCalls, expired, exitWaiting>>
Unknown ==
    /\ lanes[1].phase = "sent" /\ ~exitWaiting /\ RecoveryRoom
    /\ app.phase[1] = "sent" /\ 1 \notin app.ready
    /\ lanes' = [lanes EXCEPT ![1] = Call!Unknown(@, TRUE)]
    /\ app' = [app EXCEPT !.phase[1] = "unknown", !.room = @ - 1, !.recovery = @ + 1,
                         !.slots = IF Fault = "release" THEN @ \ {1} ELSE @]
    /\ event' = "unknown"
    /\ UNCHANGED <<paid, sends, spotCalls, expired, exitWaiting>>
Expire ==
    /\ ~expired /\ app.phase[1] = "unknown" /\ Attempts(1) = 1
    /\ expired' = TRUE /\ event' = "deadline"
    /\ UNCHANGED <<app, lanes, paid, sends, spotCalls, exitWaiting>>

\* An independent, authenticated history proof may arrive before the
\* original reply. Its read-only network calls are outside the payment cap.
Enqueue(k) == [app EXCEPT !.ready = @ \cup {k}]
Evidence ==
    /\ 1 \in paid /\ app.phase[1] \in {"sent","unknown"} /\ 1 \notin app.ready
    /\ app' = Enqueue(1) /\ event' = "evidence"
    /\ UNCHANGED <<lanes, paid, sends, spotCalls, expired, exitWaiting>>

\* Only a successful callback can enqueue work. A trap consumes the
\* callback without affecting the earlier peer debit. Reconcile by evidence.
Keep(old) == old
Reply(k, trap) ==
    /\ k \in Callbacks /\ (~trap \/ k = 1)
    /\ LET delayed == app.phase[k] = "done"
           tentative == IF delayed /\ Fault # "late" THEN app ELSE Enqueue(k)
       IN /\ app' = IC!HandleResponse(app, tentative, Keep, TRUE,
                                       ~trap \/ Fault = "trap", TRUE)
          /\ lanes' = [lanes EXCEPT ![k] = IF trap THEN Call!Trapped(@, TRUE)
                                             ELSE Call!Returned(@)]
          /\ event' = IF (trap \/ delayed) /\ app' # app THEN "badFrame"
                       ELSE IF trap THEN "replyTrap"
                       ELSE IF delayed THEN "late"
                       ELSE "queued"
    /\ UNCHANGED <<paid, sends, spotCalls, expired, exitWaiting>>

\* A subsequent local settlement posts the immutable evidence once.
Settle(k) ==
    /\ k \in app.ready /\ app.room > 0
    /\ app' = [app EXCEPT !.slots = @ \ {k}, !.ready = @ \ {k},
                          !.phase[k] = "done", !.locked[k] = 0,
                          !.posts[k] = @ + 1, !.room = @ - 1]
    /\ event' = "posted"
    /\ UNCHANGED <<lanes, paid, sends, spotCalls, expired, exitWaiting>>

\* An order cancellation can enter while all transfer slots are used.
\* Reserve its record by servicing it before other local log consumers.
RequestExit ==
    /\ ~exitWaiting /\ app.exitHeld > 0 /\ RecoveryRoom
    /\ exitWaiting' = TRUE /\ event' = "exit"
    /\ UNCHANGED <<app, lanes, paid, sends, spotCalls, expired>>
Cancel ==
    /\ exitWaiting /\ RecoveryRoom
    /\ app' = [app EXCEPT !.exitFree = @ + app.exitHeld, !.exitHeld = 0, !.room = @ - 1]
    /\ exitWaiting' = FALSE /\ event' = "cancelled"
    /\ UNCHANGED <<lanes, paid, sends, spotCalls, expired>>
Serve ==
    /\ (Fault # "stall" \/ ~Pressure)
    /\ \/ Cancel
       \/ ~exitWaiting /\ \E k \in Keys :
              Settle(k) \/ (\E trap \in BOOLEAN : Reply(k, trap))

\* A fully funded local spot fill. No ledger send or settlement slot.
Spot ==
    /\ Regular /\ NormalRoom /\ app.spot = InitialSpot
    /\ app' = [app EXCEPT !.spot = FilledSpot, !.room = @ - 1]
    /\ spotCalls' = IF Fault = "external" THEN spotCalls + 1 ELSE spotCalls
    /\ event' = IF Urgent THEN "jumped" ELSE IF app.room <= 6 THEN "spentTail" ELSE "fill"
    /\ UNCHANGED <<lanes, paid, sends, expired, exitWaiting>>

Next ==
    \/ \E k \in Keys : Peer(k) \/ (\E trap \in BOOLEAN : Start(k, trap))
    \/ Unknown \/ Expire \/ LatePeer \/ Evidence \/ RequestExit \/ Serve \/ Spot
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Serve)

\* Compare the three accounting planes: physical sends, durable local
\* reservations and committed peer debits. They may disagree temporarily.
Posted == {k \in Keys : app.phase[k] = "done"}
Pending == {k \in Keys : app.phase[k] \in {"sent","unknown"}}
Issued == Attempts(1) + Attempts(2) + Attempts(3)
Total(v) == v[1] + v[2] + v[3]
SchedulerSafety ==
    /\ event \notin {"badFrame","jumped","spentTail","badSend"}
    /\ Cardinality(Active) <= 2 /\ Cardinality(app.slots) <= 2
    /\ app.slots = Pending /\ app.ready \subseteq (Pending \cap paid)
    /\ Posted \subseteq paid /\ Callbacks \subseteq paid
    /\ \A k \in Keys :
        /\ (Attempts(k) > 0) = (k \in (Pending \cup Posted))
        /\ Attempts(k) <= 2
        /\ (Attempts(k) = 2 => k = 1 /\ app.recovery > 0)
        /\ \A i \in DOMAIN sends[k] : sends[k][i] = Request(k)
        /\ (k \in paid \/ k \in Active \/ lanes[k].late) => Attempts(k) > 0
        /\ app.posts[k] = (IF k \in Posted THEN 1 ELSE 0)
        /\ app.locked[k] = (IF k \in Posted THEN 0 ELSE Charge[k])
    /\ app.room >= Cardinality(Pending)
    /\ app.room + Issued + Total(app.posts) + app.recovery
       + (IF app.exitHeld = 0 THEN 1 ELSE 0) + (IF app.spot = InitialSpot THEN 0 ELSE 1) = 9
    /\ exitWaiting => app.room > 3
    /\ <<app.exitHeld, app.exitFree>> \in {<<500,0>>, <<0,500>>}
    /\ spotCalls = 0 /\ app.spot \in {InitialSpot, FilledSpot}

DrainsReady == Urgent ~> ~Urgent
NeverBackpressure == ~(event = "full" /\ Cardinality(Active) = 2)
NeverPhysicalCap == ~(event = "full" /\ Cardinality(Active) = 2 /\ Cardinality(app.slots) = 1)
NeverFullReady == ~(app.ready # {} /\ Cardinality(app.slots) = 2 /\ Callbacks # {})
NeverPendingCap == ~(event = "full" /\ app.phase[1] = "unknown" /\ Cardinality(Active) = 1)
NeverBusy == ~(event = "busy" /\ Cardinality(Active) = 2)
NeverRetry == ~(event = "resent" /\ Attempts(1) = 2 /\ 1 \in Active /\ lanes[1].late)
NeverTooLate == ~(event = "expired" /\ Attempts(1) = 1 /\ 1 \in app.slots)
NeverLimit == ~(event = "limit" /\ Attempts(1) = 2 /\ 1 \in app.slots)
NeverExit == ~(event = "cancelled" /\ Pressure /\ Callbacks # {})
NeverSpot == ~(event = "fill" /\ Cardinality(Active) = 2 /\ spotCalls = 0)
NeverSendRollback == ~(event = "sendTrap" /\ Issued = 0)
NeverReplyRollback == ~(event = "replyTrap" /\ 1 \in paid /\ 1 \notin app.ready /\ app.locked[1] = 11000)
NeverLate == ~(event = "late" /\ Attempts(1) = 2 /\ 1 \in Posted /\ app.posts[1] = 1)
NeverRecovery == ~(1 \in Posted /\ app.recovery = 1)
NeverTail == ~(event = "posted" /\ app.room < 3)
NeverAll == ~(Posted = Keys /\ app.exitFree = 500 /\ app.spot = FilledSpot /\ ~Urgent)
============================================================================
