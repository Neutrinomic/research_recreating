------------------------------ MODULE Seasons ------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES season, legacy, bridge, venue, phase, armed, saved, event
vars == <<season, legacy, bridge, venue, phase, armed, saved, event>>

Min(a,b) == IF a < b THEN a ELSE b
Cap == 17
NewBridge(n) == [attempted |-> 0, pending |-> 0, confirmed |-> n, claimed |-> 0]
NewVenue == [admitted |-> 0, held |-> 0, spent |-> 0, credited |-> 0, wallet |-> 0]
Message(kind, seq, amount, hint) ==
    [epoch |-> season, kind |-> kind, seq |-> seq, amount |-> amount, hint |-> hint]
Deposit == Message("reserve", bridge.attempted, bridge.pending, 0)
Claim == Message("credit", bridge.confirmed, bridge.confirmed - bridge.claimed, bridge.pending)
NoMessage == [epoch |-> 0, kind |-> "empty", seq |-> 0, amount |-> 0, hint |-> 0]
\* Save one real successful request for redelivery, with its possible reply.
Remember(m) == IF season = 1 THEN {saved, m} ELSE {saved}

Init ==
    /\ season = 1 /\ legacy \in {0, 7}
    /\ bridge = NewBridge(legacy) /\ venue = NewVenue
    /\ phase = "idle" /\ armed = "none" /\ saved = NoMessage /\ event = "start"

\* One authenticated Bridge key. New units cost 1 at admission. Only legacy
\* excess needs a new mark. At 2 it fits, at 3 it exceeds the remaining cap.
Result(v, reason) == [next |-> v, reason |-> reason, ok |-> reason \in {"apply", "replay"}]
Reject(reason) == Result(venue, reason)
Reserve(m, fresh) ==
    IF m.epoch # season THEN Reject("sealed")
    ELSE IF m.seq <= venue.admitted THEN Result(venue, "replay")
    ELSE IF ~fresh \/ venue.spent + m.amount > Cap THEN Reject("refuse")
    ELSE Result([venue EXCEPT !.admitted = m.seq, !.held = @ + m.amount,
                              !.spent = @ + m.amount], "apply")
Credit(m, mark) ==
    IF m.epoch # season /\ Fault # "oldClaim" THEN Reject("sealed")
    ELSE IF m.seq <= venue.credited THEN Result(venue, "replay")
    ELSE LET delta == m.seq - venue.credited
             protected == IF Fault = "ignoreHint" THEN 0 ELSE Min(venue.held, m.hint)
             covered == Min(delta, venue.held - protected)
             excess == delta - covered
             cost == mark * excess
         IN IF delta > m.amount THEN Reject("divergence")
            ELSE IF excess > 0 /\ mark = 0 THEN Reject("stale")
            ELSE IF venue.spent + cost > Cap THEN Reject("cap")
            ELSE Result([venue EXCEPT !.credited = m.seq, !.held = @ - covered,
                       !.spent = @ + cost,
                       !.wallet = @ + (IF Fault = "fullAmount" THEN m.amount ELSE delta)], "apply")

\* Write ahead before calling out. A terminal refusal rolls back. A trapped
\* callback leaves a durable intent. Verification can distinguish a remote
\* success from a call known to have ended without any effect.
BeginDeposit ==
    /\ armed = "none" /\ phase = "idle" /\ bridge.pending = 0 /\ bridge.confirmed < 10
    /\ LET n == IF bridge.confirmed = 0 THEN 7 ELSE 3
       IN bridge' = [bridge EXCEPT !.attempted = @ + n, !.pending = n]
    /\ phase' = "reserving" /\ event' = "sent"
    /\ UNCHANGED <<season, legacy, venue, armed, saved>>
Admit ==
    /\ phase = "reserving"
    /\ \E fresh, returned \in BOOLEAN :
        LET r == Reserve(Deposit, fresh)
            rollback == [bridge EXCEPT !.attempted = @ - bridge.pending, !.pending = 0]
        IN /\ venue' = r.next
           /\ bridge' = IC!Commit(bridge, IF r.ok THEN bridge ELSE rollback, returned, TRUE)
           /\ phase' = IF returned THEN "idle" ELSE "uncertain"
           /\ saved' \in IF r.ok THEN Remember(Deposit) ELSE {saved}
           /\ event' = IF returned THEN r.reason ELSE "lostAdmission"
    /\ UNCHANGED <<season, legacy, armed>>
Confirm ==
    /\ armed = "none" /\ phase \in {"idle", "uncertain"} /\ bridge.pending > 0
    /\ LET gap == bridge.attempted - venue.admitted
           drop == Min(bridge.pending, gap)
       IN /\ bridge' = [bridge EXCEPT !.attempted = venue.admitted, !.pending = 0,
                                  !.confirmed = @ + bridge.pending - drop]
          /\ event' = IF drop > 0 THEN "pruned"
                      ELSE IF phase = "uncertain" THEN "verified" ELSE "confirmed"
    /\ phase' = "idle"
    /\ UNCHANGED <<season, legacy, venue, armed, saved>>

BeginClaim ==
    /\ armed = "none" /\ phase = "idle" /\ bridge.confirmed > bridge.claimed
    /\ phase' = "claiming" /\ event' = "sent"
    /\ UNCHANGED <<season, legacy, bridge, venue, armed, saved>>
Settle ==
    /\ phase = "claiming"
    /\ \E m \in {Claim, [Claim EXCEPT !.amount = 1]}, mark \in {0, 2, 3} :
        LET r == Credit(m, mark)
        IN /\ m = Claim \/ venue.credited < bridge.confirmed
           /\ venue' = r.next
           /\ phase' = IF r.ok THEN "reply" ELSE "idle"
           /\ saved' \in IF r.ok THEN Remember(m) ELSE {saved}
           /\ event' = IF m # Claim /\ (r.ok \/ r.next # venue) THEN "acceptedDivergence"
                       ELSE IF r.reason = "apply" /\ venue.credited > bridge.claimed
                       THEN "overlap" ELSE r.reason
    /\ UNCHANGED <<season, legacy, bridge, armed>>
Callback ==
    /\ phase = "reply"
    /\ \E returned \in BOOLEAN :
        /\ bridge' = IC!Commit(bridge, [bridge EXCEPT !.claimed = Claim.seq], returned, TRUE)
        /\ event' = IF returned THEN "ack" ELSE "lostCredit"
    /\ phase' = "idle"
    /\ UNCHANGED <<season, legacy, venue, armed, saved>>

\* When busy, refuse a wipe and bar new work. Retry after the live guard
\* drains. A single cut abstracts a successful coordinated two-peer wipe.
Arm ==
    /\ season = 1 /\ armed = "none" /\ phase \in {"reserving", "claiming", "reply"}
    /\ armed' = phase /\ event' = "blocked"
    /\ UNCHANGED <<season, legacy, bridge, venue, phase, saved>>
Rollover ==
    /\ season = 1 /\ phase \in {"idle", "uncertain"}
    /\ season' = 2 /\ legacy' = 0 /\ bridge' = NewBridge(0) /\ venue' = NewVenue
    /\ event' = IF armed = "reserving" THEN "drained" ELSE "reset"
    /\ phase' = "idle" /\ armed' = "none" /\ UNCHANGED saved

Redeliver ==
    /\ saved # NoMessage
    /\ LET r == IF saved.kind = "reserve" THEN Reserve(saved, TRUE) ELSE Credit(saved, 2)
       IN /\ venue' = r.next
          /\ event' = IF r.next # venue THEN "changedReplay"
                      ELSE IF saved.epoch = season THEN "redelivery" ELSE r.reason
    /\ UNCHANGED <<season, legacy, bridge, phase, armed, saved>>
\* Same principal, asset and payload. The new claim is still awaiting
\* dispatch. Only the epoch distinguishes the captured acknowledgement.
LateReply ==
    /\ phase = "claiming" /\ saved.epoch < season
    /\ [saved EXCEPT !.epoch = season] = Claim
    /\ LET accept == saved.epoch = season \/ Fault = "oldAck"
                  \/ (Fault = "lateAck" /\ venue.credited = saved.seq)
       IN /\ bridge' = IF accept THEN [bridge EXCEPT !.claimed = saved.seq] ELSE bridge
          /\ phase' = IF accept THEN "idle" ELSE phase
    /\ event' = IF bridge' # bridge \/ phase' # phase THEN "staleWrite" ELSE "lateReply"
    /\ UNCHANGED <<season, legacy, venue, armed, saved>>
Finished ==
    /\ season = 2 /\ phase = "idle" /\ bridge.claimed = 10
    /\ UNCHANGED vars

Next == BeginDeposit \/ Admit \/ Confirm \/ BeginClaim \/ Settle \/ Callback
        \/ Arm \/ Rollover \/ Redeliver \/ LateReply \/ Finished

\* Independent conservation equations, evaluated from both peers' records.
SeasonFunding ==
    /\ bridge.claimed \in 0..venue.credited /\ venue.credited \in 0..bridge.confirmed
    /\ venue.wallet = venue.credited /\ venue.spent \in 0..Cap
    /\ venue.admitted \in 0..bridge.attempted /\ bridge.attempted + legacy <= 10
    /\ bridge.confirmed + bridge.pending = legacy + bridge.attempted
    /\ bridge.confirmed <= legacy + venue.admitted
    /\ venue.held = venue.admitted + Min(legacy, venue.credited) - venue.credited
    /\ venue.held >= bridge.pending - (bridge.attempted - venue.admitted)
    /\ venue.spent = venue.admitted + 2 * Min(legacy, venue.credited)
    /\ event \notin {"changedReplay", "acceptedDivergence", "staleWrite"}

NeverOverlap == ~(event = "overlap" /\ legacy = 0 /\ venue.wallet = 10 /\ bridge.claimed = 0)
NeverProtected == ~(event = "apply" /\ phase = "reply" /\ bridge.pending = 3
                     /\ legacy = 7 /\ venue.wallet = 7 /\ venue.held = 3 /\ venue.spent = Cap)
NeverCapRefusal == ~(event = "cap" /\ bridge.pending = 3 /\ venue.held = 3 /\ venue.wallet = 0)
NeverDivergence == ~(event = "divergence" /\ venue.wallet = 7 /\ venue.held = 3)
NeverPruned == ~(event = "pruned" /\ bridge.confirmed = 7 /\ venue.admitted = 7)
NeverVerified == ~(event = "verified" /\ bridge.confirmed = 10 /\ venue.admitted = 10)
NeverReplay == ~(event = "replay" /\ phase = "reply" /\ bridge.claimed = 0 /\ venue.wallet = 7)
NeverOldSequence == ~(event = "redelivery" /\ saved.kind = "reserve" /\ saved.seq < venue.admitted)
NeverDrained == ~(event = "drained" /\ saved.kind = "reserve")
NeverOldClaim == ~(event = "sealed" /\ saved.kind = "credit" /\ venue.wallet = 0)
NeverOldAck == ~(event = "lateReply" /\ venue.admitted = 7 /\ venue.wallet = 0)
NeverLateAfterCredit == ~(event = "lateReply" /\ venue.wallet = 7 /\ bridge.claimed = 0)
NeverNewSeason == ~(season = 2 /\ saved.seq = 10 /\ saved.kind = "credit"
                    /\ bridge.claimed = 7 /\ venue.spent = 7)
=============================================================================
