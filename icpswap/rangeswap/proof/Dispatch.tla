----------------------------- MODULE Dispatch -----------------------------
EXTENDS Naturals, ICRules
T == INSTANCE TaktRemote
CONSTANT IgnoreEpoch
VARIABLES epoch, held, feeOK, tickets, send, job, verdict, evidence, result
vars == <<epoch, held, feeOK, tickets, send, job, verdict, evidence, result>>

\* One immutable, above-fee reservation. Tickets identify prepared workers.
\* The business epoch is monotonic even if policy values return to normal.
Eligible == ~held /\ feeOK
Closed == result # "Open"
Init ==
    /\ epoch = 0 /\ held = FALSE /\ feeOK = TRUE /\ tickets = {}
    /\ send = [count |-> 0, ticket |-> 0, epoch |-> 0, legal |-> FALSE]
    /\ job = [T!Calling EXCEPT !.phase = "idle", !.attempts = 0, !.awaiting = FALSE]
    /\ verdict = "Pending" /\ evidence = "None" /\ result = "Open"

Change ==
    /\ epoch < 2 /\ epoch' = epoch + 1
    /\ ( \/ held' = ~held /\ UNCHANGED feeOK
         \/ feeOK' = ~feeOK /\ UNCHANGED held
         \/ UNCHANGED <<held, feeOK>> )  \* worker rotation
    /\ UNCHANGED <<tickets, send, job, verdict, evidence, result>>
Prepare ==
    /\ Eligible /\ send.count = 0 /\ epoch \notin tickets
    /\ tickets' = tickets \cup {epoch}
    /\ UNCHANGED <<epoch, held, feeOK, send, job, verdict, evidence, result>>

\* A trap rolls back both the local fence and the outbound call.
Send ==
    /\ Eligible /\ ~Closed /\ send.count = 0
    /\ \E e \in tickets :
        /\ (IgnoreEpoch \/ e = epoch)
        /\ \E ok \in BOOLEAN :
            /\ send' = Commit(send, [count |-> send.count+1, ticket |-> e,
                                      epoch |-> epoch, legal |-> Eligible], ok, TRUE)
            /\ job' = IF Dispatched(TRUE, 0, ok, TRUE) THEN T!Calling ELSE job
    /\ UNCHANGED <<epoch, held, feeOK, tickets, verdict, evidence, result>>
Deadline ==
    /\ job.phase = "calling"
    /\ job' = T!Deadline(job)
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, verdict, evidence, result>>
Ledger ==
    /\ send.count = 1 /\ verdict = "Pending"
    /\ verdict' \in {"Paid", "Refused"}
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, job, evidence, result>>

\* Final evidence can be a verified receipt independently of callback
\* retirement. No assumption forces a verdict or reveals it to the pool.
Publish ==
    /\ verdict # "Pending" /\ evidence = "None"
    /\ evidence' = verdict
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, job, verdict, result>>
HandlerReply ==
    /\ job.awaiting
    /\ \E decoded \in BOOLEAN :
          /\ (decoded => verdict # "Pending")
          /\ job' = T!Reply(job, decoded, FALSE)
          /\ evidence' = IF decoded THEN verdict ELSE evidence
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, verdict, result>>
Finalize ==
    /\ evidence # "None" /\ ~Closed
    /\ result' = IF evidence = "Paid" THEN "Delivered" ELSE "Released"
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, job, verdict, evidence>>
ResolveTask ==
    /\ job.phase = "blocked" /\ ~job.awaiting /\ Closed
    /\ job' = T!Resolve(job)
    /\ UNCHANGED <<epoch, held, feeOK, tickets, send, verdict, evidence, result>>

Next == Change \/ Prepare \/ Send \/ Deadline \/ Ledger \/ Publish
        \/ HandlerReply \/ Finalize \/ ResolveTask \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeDispatch ==
    /\ send.count = job.attempts /\ send.count <= 1
    /\ (send.count = 1 => (send.legal /\ send.ticket = send.epoch))
    /\ (evidence # "None" => evidence = verdict /\ send.count = 1)
    /\ (result = "Delivered" => evidence = "Paid")
    /\ (result = "Released" => evidence = "Refused")
    /\ (job.resolved => Closed /\ ~job.awaiting)
    /\ ~T!CanRetry(job)

NeverHold == ~(held /\ 0 \in tickets /\ send.count = 0)
NeverFeeChange == ~(~feeOK /\ 0 \in tickets /\ send.count = 0)
NeverReprepared == ~(0 \in tickets /\ send.count = 1 /\ send.ticket = 2)
NeverUncertain == ~(job.uncertain /\ verdict = "Paid" /\ evidence = "None" /\ ~Closed)
NeverLate == ~(send.epoch < epoch /\ job.awaiting /\ job.uncertain /\ result = "Delivered")
NeverRefused == ~(job.resolved /\ result = "Released")

\* Only local work is fair. A different worker can run forever in place
\* of this one unless fairness is imposed separately on its enabled steps.
Drive == WF_vars(Prepare) /\ WF_vars(Send) /\ WF_vars(Deadline)
Fair == Spec /\ Drive /\ WF_vars(Finalize)
StarveSender == Spec /\ WF_vars(Prepare) /\ WF_vars(Deadline) /\ WF_vars(Finalize)
StarveDeadline == Spec /\ WF_vars(Prepare) /\ WF_vars(Send) /\ WF_vars(Finalize)
StarveRecorder == Spec /\ Drive
DispatchWhenStable == (<>[]Eligible) => <>(send.count = 1)
RecordWhenKnown == (evidence # "None") ~> Closed
Classify == (job.phase = "calling") ~> (job.phase \in {"blocked", "done"})
Progress == DispatchWhenStable /\ RecordWhenKnown /\ Classify
FairLedgerOnly == Fair /\ WF_vars(Ledger)
FairEvidence == FairLedgerOnly /\ WF_vars(Publish)
ClosureAfterSend == (send.count = 1) ~> Closed
=============================================================================
