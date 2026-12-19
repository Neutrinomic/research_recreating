----------------------------- MODULE Upgrade -----------------------------
EXTENDS Naturals
I == INSTANCE ICInstall
M == INSTANCE ICManagement
T == INSTANCE TaktRemote
F == INSTANCE ReactorFrame
CONSTANT IgnorePhysical
VARIABLES image, task, frame, inbox, phase, policy, before, sent
vars == <<image, task, frame, inbox, phase, policy, before, sent>>

\* J21. The factory controls the pool. Its operator proposed V2 while
\* authorized. A paid output awaits confirmation, an unsent refund has
\* no Takt execution yet, and an index exchange awaits ACK and receipt.
Target == M!Target("Pool", "App", M!Policy({"Factory"}, {}, {}, FALSE), 0)
Plan == [operator |-> "Ada", source |-> 1, target |-> 2]
Policy == [admins |-> {"Ada"}, target |-> 2]
Book == [mode |-> "WithdrawOnly", fence |-> FALSE, generation |-> 1,
         output |-> 2, paid |-> 0, refund |-> 2]
Code(v) == I!Code(v, "private", 1, 1, Book, FALSE)
Fits(s) == TRUE
Old == I!Apply(I!Empty("Pool", 0), Target, "Factory",
               I!Request("install", "omitted", FALSE), Code(1), "Replica",
               I!Pass, I!Pass, I!Pass, I!Pass, Fits).image
Init ==
    /\ image = [Old EXCEPT !.timer = 1, !.globals = TRUE,
                           !.callbacks = {"Output", "Index"}]
    /\ task = T!Calling /\ frame = F!Reserve(F!Sender) /\ inbox = "Waiting"
    /\ phase = "Proposed" /\ policy = Policy /\ before = Old /\ sent = 0

\* globals projects the transient dispatch switch. The durable fence
\* stops new business while the old drivers can still drain admitted work.
Fence ==
    /\ phase = "Proposed" /\ phase' = "Drain"
    /\ image' = [image EXCEPT !.heap.fence = TRUE, !.heap.generation = @ + 1]
    /\ UNCHANGED <<task, frame, inbox, policy, before, sent>>
Pause ==
    /\ phase = "Drain" /\ policy = Policy /\ phase' = "Paused"
    /\ image' = [image EXCEPT !.globals = FALSE]
    /\ UNCHANGED <<task, frame, inbox, policy, before, sent>>
Paused == phase \in {"Paused", "LateAck"}
Pending == phase = "Drain" \/ Paused

\* Positive evidence can arrive independently of the original handler.
\* Neither its logical deadline nor a resolution retires a physical call.
Deadline ==
    /\ phase = "Drain" /\ task.phase = "calling"
    /\ task' = T!Deadline(task)
    /\ UNCHANGED <<image, frame, inbox, phase, policy, before, sent>>
Resolve ==
    /\ phase = "Drain" /\ task.uncertain
    /\ task' = T!Resolve(task)
    /\ UNCHANGED <<image, frame, inbox, phase, policy, before, sent>>
Retire ==
    /\ Pending /\ "Output" \in image.callbacks
    /\ image' = [image EXCEPT !.callbacks = @ \ {"Output"}]
    /\ \E decoded \in BOOLEAN :
         task' = IF task.resolved THEN [task EXCEPT !.awaiting = FALSE]
                 ELSE T!Reply(task, decoded, FALSE)
    /\ UNCHANGED <<frame, inbox, phase, policy, before, sent>>
Settle ==
    /\ phase = "Drain" /\ task.phase = "done" /\ image.heap.output = 2
    /\ image' = [image EXCEPT !.heap.output = 0, !.heap.paid = 2]
    /\ UNCHANGED <<task, frame, inbox, phase, policy, before, sent>>

\* The ACK can finish the pre-pause exchange. A matching receipt can
\* enter the inbox during pause and needs a separate driver turn.
Ack ==
    /\ Pending /\ frame.pending
    /\ image' = [image EXCEPT !.callbacks = @ \ {"Index"}]
    /\ frame' = F!Ack(frame)
    /\ phase' = IF Paused THEN "LateAck" ELSE phase
    /\ UNCHANGED <<task, inbox, policy, before, sent>>
Ingress ==
    /\ Pending /\ inbox = "Waiting" /\ inbox' = "Queued"
    /\ UNCHANGED <<image, task, frame, phase, policy, before, sent>>
Consume ==
    /\ phase = "Drain" /\ inbox = "Queued" /\ inbox' = "Applied"
    /\ UNCHANGED <<image, task, frame, phase, policy, before, sent>>
ChangePolicy ==
    /\ Paused /\ policy = Policy
    /\ policy' \in {[policy EXCEPT !.admins = {}], [policy EXCEPT !.target = 3]}
    /\ UNCHANGED <<image, task, frame, inbox, phase, before, sent>>

Authorized(s) ==
    /\ Plan.operator \in policy.admins /\ policy.target = Plan.target
    /\ s.code.id = Plan.source
Drained ==
    /\ task.phase = "done" /\ ~task.uncertain /\ image.heap.output = 0
    /\ ~frame.pending /\ inbox = "Applied"
Install(ok) ==
    LET pre(s) == I!Hook([s EXCEPT !.timer = 0],
                         s.heap.fence /\ ~s.globals /\ Drained
                         /\ (s.callbacks = {} \/ IgnorePhysical))
        post(s) == I!Hook([s EXCEPT !.globals = TRUE, !.timer = 2], ok)
    IN I!Apply(image, Target, "Factory", I!Request("upgrade", "keep", FALSE),
               Code(Plan.target), "Replica", pre, I!Pass, I!Pass, post, Fits)
Execute(ok) == IF Authorized(image) THEN Install(ok)
               ELSE [image |-> image, outcome |-> "denied"]

\* Recheck the proposal at execution. The ordinary drained KEEP path
\* excludes the optional Takt queued-reply checkpoint.
Attempt ==
    /\ Paused /\ before' = image
    /\ \E ok \in BOOLEAN :
        LET result == Execute(ok)
        IN /\ image' = result.image /\ phase' = result.outcome
    /\ UNCHANGED <<task, frame, inbox, policy, sent>>
ResumeOld ==
    /\ phase \in {"pre", "post", "denied"} /\ phase' = "Drain"
    /\ image' = [image EXCEPT !.globals = TRUE] /\ before' = Old
    /\ UNCHANGED <<task, frame, inbox, policy, sent>>
Verify ==
    /\ phase = "ok"
    /\ \E matches \in BOOLEAN :
        LET valid == matches /\ image.code = Code(Plan.target) /\ image.heap = before.heap
        IN /\ phase' = IF valid THEN "Live" ELSE "Mismatch"
           /\ image' = IF valid THEN [image EXCEPT !.heap.fence = FALSE] ELSE image
    /\ UNCHANGED <<task, frame, inbox, policy, before, sent>>
Replay ==
    /\ phase = "Live"
    /\ LET result == Execute(TRUE)
       IN /\ image' = result.image
          /\ phase' = IF result.outcome = "denied" THEN "Replayed" ELSE "Unexpected"
    /\ UNCHANGED <<task, frame, inbox, policy, before, sent>>

\* Probe the deferred refund with an old or current worker. Stop at
\* dispatch. The ledger and its eventual reply are outside this model.
Live == phase \in {"Live", "Replayed"}
Send ==
    /\ Live \/ phase \in {"ok", "Mismatch", "Drain"}
    /\ sent = 0
    /\ \E generation \in 1..2 :
        sent' = IF image.globals /\ ~image.heap.fence /\ generation = image.heap.generation
                THEN generation ELSE sent
    /\ UNCHANGED <<image, task, frame, inbox, phase, policy, before>>
Next == Fence \/ Pause \/ Deadline \/ Resolve \/ Retire \/ Settle \/ Ack
        \/ Ingress \/ Consume \/ ChangePolicy \/ Attempt \/ ResumeOld
        \/ Verify \/ Replay \/ Send \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Upgraded == Live \/ phase \in {"ok", "Mismatch"}
SafeUpgrade ==
    /\ ("Output" \in image.callbacks) = task.awaiting
    /\ ("Index" \in image.callbacks) = frame.charged
    /\ image.heap.refund = 2 /\ image.heap.output + image.heap.paid = 2
    /\ image.heap.mode = Book.mode
    /\ image.heap.fence = (phase # "Proposed" /\ ~Live)
    /\ phase # "Unexpected" /\ (sent # 0 => Live /\ sent = 2)
    /\ (phase \in {"denied", "pre", "post"} => image = before)
    /\ (phase = "denied" => ~Authorized(before))
    /\ (phase = "post" \/ Upgraded => Authorized(before) /\ Drained)
    /\ (Upgraded => /\ before.callbacks = {}
                    /\ image.code = Code(2) /\ image.version = before.version + 1
                    /\ image.globals /\ image.timer = 2 /\ ~Authorized(image)
                    /\ image.heap = [before.heap EXCEPT !.fence = ~Live])

NeverPhysical == ~(phase = "pre" /\ Drained /\ "Output" \in image.callbacks)
NeverUncertain == ~(phase = "pre" /\ task.uncertain /\ image.callbacks = {} /\ inbox = "Applied")
NeverLateAck == ~(phase = "LateAck" /\ inbox = "Queued")
NeverRevoked == ~(phase = "denied" /\ Plan.operator \notin policy.admins)
NeverRetargeted == ~(phase = "denied" /\ policy.target # Plan.target)
NeverRollback == ~(phase = "post" /\ image.timer = 1)
NeverRestored == ~(phase = "ok" /\ image.heap.fence /\ image.globals)
NeverResumed == ~(phase = "Replayed" /\ sent = 2 /\ task.resolved)
=============================================================================
