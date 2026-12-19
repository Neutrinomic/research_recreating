------------------------------ MODULE History ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
Q == INSTANCE ICQuery
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One initialized installation. The same receipt keys exist for Bo.
\* A guest cannot request private data. A returned Alice has a new scope.
Here == [site |-> 1, user |-> "alice", generation |-> 1]
Bo == [Here EXCEPT !.user = "bo"]
Guest == [Here EXCEPT !.user = "guest", !.generation = 2]
Back == [Here EXCEPT !.generation = 3]
Other == [Here EXCEPT !.site = 2]
Site == "exchange"
Now == C!Now(s.clock,Site)

\* A paid withdrawal in Alice's dedicated slot. All amounts in ckUSDC
\* atoms. Block zero belongs to the confirmed payment. Receipt order
\* follows keys, not creation time. The displaced row sorts BEFORE the
\* first page's exclusive cursor, a case a page-local duplicate test misses.
T(key,status) == [key |-> key, kind |-> 2, status |-> status, block |-> 0,
                  net |-> 999000, fee |-> 1000]
Paid == T(2,4)
Prepared == T(7,1)
Retired == <<T(4,6),T(9,5)>>
Archive == <<Paid>> \o Retired
Initial == [cash |-> [free |-> 5000000, locked |-> 0, held |-> 101101000],
            slot |-> Paid, archive |-> Retired, revision |-> 17]
Owners == <<"cash","slot","archive","revision">>
Mem == s.chain.memory
Reduce(owner,d,a) ==
    CASE owner = "cash" ->
             R!Accept([d EXCEPT !.free = @ - a.gross, !.locked = @ + a.gross])
      [] owner = "slot" -> IF d # Paid THEN R!Refuse("busy") ELSE R!Accept(a.row)
      [] owner = "archive" -> R!Accept(<<a.old>> \o d)
      [] OTHER -> R!Accept(IF Fault = "unchanged" THEN d ELSE d+1)

\* The sole user update commits a withdrawal preparation while the
\* export is active. The actor can trap before commit or lose its reply.
Rotate ==
    /\ s.phase \in {"first","pages","ready"}
    /\ I!CanStart(s.call,Now)
    /\ \E outcome \in {"success","trap","lost"} :
       LET a == [row |-> Prepared, old |-> Mem.slot, gross |-> Prepared.net+Prepared.fee]
           result == R!Dispatch(s.chain,Owners,a,Reduce,TRUE,FALSE)
           ok == outcome # "trap"
           next == IC!Commit(s.chain,result.state,ok,TRUE)
           response == I!Respond(I!Start(s.call,Now),Now,IF ok THEN "replied" ELSE "rejected","")
       IN /\ R!Frame(s.chain,Owners,a,result) /\ result.kind = "commit"
          /\ s' = [s EXCEPT !.chain = next,
                     !.call = IF outcome = "lost" THEN I!Forget(response) ELSE response]
Age ==
    /\ Now = 9 /\ s.phase \in {"first","pages","ready"}
    /\ s' = [s EXCEPT !.clock = C!Advance(@,Site,10)]

\* Each ordinary query uses exactly one IC image. A separate call may
\* observe a newer revision or clock. Authenticated, complete actor
\* responses are assumed. No public depth, peer or session secret is copied.
Read(user) == Q!Enter("Replica",[exchange |-> Q!Image(1,TRUE,Mem)],"query",Site,user,"ordinary")
Frame == Read(Here.user)
Image == Frame.work
Rows(d) == d.archive
Header(d,t) ==
    [site |-> Here.site, user |-> Here.user, revision |-> d.revision, now |-> t,
     active |-> d.slot, cash |-> d.cash,
     order |-> [key |-> 30, held |-> d.cash.held, status |-> IF t < 10 THEN 1 ELSE 4],
     fills |-> <<[id |-> 1, asset |-> 1], [id |-> 3, asset |-> 4]>>]
\* A page contains one row here. "more" is determined by looking ahead.
Member(f) == f.sender \in {"alice","bo"}
Revision(f) == IF Member(f) \/ Fault = "nonmember" THEN f.work.revision ELSE 0
BoRows == <<T(4,7)>>
Portfolio(f) ==
    IF ~Member(f) THEN <<>>
    ELSE IF f.sender = "alice" \/ Fault = "account" THEN Rows(f.work) ELSE BoRows
After(rows,k) == SelectSeq(rows,LAMBDA r: r.key > k)
Cursor == s.rows[Len(s.rows)].key
RetiredPage(f,version,k) ==
    LET rows == Portfolio(f)
        found == \E i \in DOMAIN rows : rows[i].key = k
        tail == After(rows,k)
        stale == version # Revision(f)
        code == CASE ~Member(f) -> 2
                  [] Fault = "precedence" /\ ~found -> 2
                  [] stale /\ Fault # "stale" -> 10
                  [] ~found /\ Fault # "unknown" -> 2
                  [] OTHER -> 0
    IN [user |-> f.sender, revision |-> Revision(f), code |-> code,
        rows |-> IF tail = <<>> \/ code # 0 THEN <<>> ELSE <<Head(tail)>>,
        more |-> code = 0 /\ Len(tail)>1]
NextPage == RetiredPage(Frame,s.pin.revision,Cursor)

Init ==
    s = [phase |-> "first", chain |-> R!Start(Initial), clock |-> C!Start({Site},9),
         call |-> I!Receive(I!Entry(12),9), scope |-> Here, pin |-> Header(Initial,9),
         expected |-> <<>>, captured |-> 0, rows |-> <<>>, output |-> <<>>, valid |-> TRUE, event |-> "start"]
First ==
    /\ s.phase = "first" /\ Frame.sender = "alice" /\ ~Q!CanCall(Frame)
    /\ LET h == Header(Image,Now)
           data == IF Fault = "blockZero" THEN SelectSeq(Rows(Image),LAMBDA r: r.block # 0 \/ r.status # 4)
                   ELSE Rows(Image)
           head == IF Fault = "owner" THEN [h EXCEPT !.user = "bo"] ELSE h
       IN s' = [s EXCEPT !.phase = "pages", !.pin = head,
                !.expected = Rows(Image), !.captured = Now, !.rows = <<Head(data)>>, !.event = "captured"]

\* Actor probes use the concrete key ranges of the initial fixture.
\* A valid final cursor returns an empty success with no following page.
ProbeActor ==
    /\ s.phase = "first" /\ s.call.status = "received" /\ Now = 9
    /\ \E u \in {"visitor","guest","bo","alice"}, v \in {16,17}, k \in {0,2,4,9} :
       LET f == Read(u)
           p == RetiredPage(f,v,k)
           member == u \in {"bo","alice"}
           present == k = 4 \/ (u = "alice" /\ k = 9)
           code == CASE ~member -> 2 [] v # 17 -> 10 [] ~present -> 2 [] OTHER -> 0
           payload == IF u = "alice" /\ k = 4 /\ code = 0 THEN <<T(9,5)>> ELSE <<>>
           legal == /\ p.user = u /\ p.code = code /\ ~p.more /\ p.rows = payload
                    /\ p.revision = (IF member THEN 17 ELSE 0)
                    /\ Portfolio(f) = (CASE u = "alice" -> Retired [] u = "bo" -> BoRows [] OTHER -> <<>>)
       IN s' = [s EXCEPT !.phase = "probe", !.valid = legal,
             !.event = CASE ~member -> "hidden"
                         [] v # 17 /\ ~present -> "precedence"
                         [] code = 10 -> "stale"
                         [] code = 2 -> "unknown"
                         [] u = "bo" -> "otherOwner"
                         [] payload = <<>> -> "tail"
                         [] OTHER -> "range"]

\* Malformed pages test defensive validation independently of the
\* honest canister. Model the envelope's caller, revision and status.
Bad == {"foreign","rev","refused","duplicate","live","unfinished","kind","empty","oversized"}
Probe(p,kind) ==
    CASE kind = "foreign" -> [p EXCEPT !.user = "bo"]
      [] kind = "rev" -> [p EXCEPT !.revision = 16]
      [] kind = "refused" -> [p EXCEPT !.code = 2]
      [] kind = "duplicate" -> [p EXCEPT !.rows = <<s.rows[Len(s.rows)]>>]
      [] kind = "live" -> [p EXCEPT !.rows = <<T(s.pin.active.key,4)>>]
      [] kind = "unfinished" -> [p EXCEPT !.rows[1].status = 3]
      [] kind = "kind" -> [p EXCEPT !.rows[1].kind = 1]
      [] kind = "empty" -> [p EXCEPT !.rows = <<>>, !.more = TRUE]
      [] kind = "oversized" -> [p EXCEPT !.rows = <<Head(p.rows),T(10,6)>>]
      [] OTHER -> p
Valid(p) ==
    /\ p.user = Here.user \/ Fault = "foreign"
    /\ p.revision = s.pin.revision \/ Fault = "revision"
    /\ p.code = 0 \/ Fault = "refused"
    /\ Len(p.rows) > 0 \/ Fault = "empty"
    /\ Len(p.rows) <= 1 \/ Fault = "oversized"
    /\ \A i \in DOMAIN p.rows :
       LET r == p.rows[i]
       IN /\ r.kind = 2 \/ Fault = "kind"
          /\ r.status \in 4..7 \/ Fault = "unfinished"
          /\ r.key > Cursor \/ Fault = "duplicate"
          /\ r.key # s.pin.active.key \/ Fault = "live"
Abort(event) ==
    [s EXCEPT !.phase = "failed", !.event = event, !.rows = <<>>,
              !.output = IF Fault = "partial" THEN <<s.pin,s.rows>> ELSE <<>>]
Page ==
    /\ s.phase = "pages" /\ ~Q!CanCall(Frame)
    /\ \E kind \in IF NextPage.code = 0 THEN Bad \cup {"clean"} ELSE {"clean"} :
       LET p == Probe(NextPage,kind)
           clean == kind = "clean" /\ Mem.revision = s.pin.revision
           more == p.more /\ Fault # "truncate"
           update == IF Fault = "retime" THEN Header(Image,Now) ELSE s.pin
       IN /\ s' = IF Valid(p)
                  THEN [s EXCEPT !.rows = @ \o p.rows, !.phase = IF more THEN "pages" ELSE "ready",
                         !.pin = update, !.valid = clean, !.event = IF more THEN "advance" ELSE "last"]
                  ELSE [Abort(IF Mem.revision # s.pin.revision THEN "drift" ELSE kind)
                        EXCEPT !.valid = ~clean]
Fail ==
    /\ s.phase \in {"first","pages"} /\ s' = Abort("unavailable")

\* The complete file is private until a final scope check, including
\* the read generation. An account switch can race receipt of the file.
Switch ==
    /\ s.phase = "ready"
    /\ \E u \in IF s.scope = Here THEN {Guest,Bo,Other}
                 ELSE IF s.scope = Bo THEN {Back} ELSE {} :
       s' = [s EXCEPT !.scope = u]
Deliver ==
    /\ s.phase = "ready"
    /\ LET same == /\ s.scope.site = Here.site \/ Fault = "site"
                   /\ s.scope.user = Here.user \/ Fault = "user"
                   /\ s.scope.generation = Here.generation \/ Fault = "generation"
           payload == IF Fault = "leak" THEN <<s.pin,s.rows,"public depth">> ELSE <<s.pin,s.rows>>
       IN s' = IF same THEN [s EXCEPT !.phase = "shown", !.output = payload, !.event = "export"]
               ELSE Abort("scope")
Logout ==
    /\ s.phase = "shown"
    /\ s' = [s EXCEPT !.scope = Guest, !.phase = "cleared", !.event = "logout",
             !.rows = <<>>, !.output = IF Fault = "persist" THEN @ ELSE <<>>]
Next == Rotate \/ Age \/ First \/ ProbeActor \/ Page \/ Fail \/ Switch \/ Deliver \/ Logout \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

HistorySafety ==
    /\ s.valid
    /\ R!Replays(Initial,Owners,Reduce,s.chain)
    /\ Mem.revision = 17 + Len(s.chain.history)
    /\ Mem.cash.free + Mem.cash.locked = 5000000
    /\ (Mem.slot = Prepared) = (Mem.cash.locked = 1000000)
    /\ (s.phase # "shown" => s.output = <<>>)
    /\ (s.phase = "failed" => s.rows = <<>>)
    /\ (s.phase \in {"pages","ready","shown"} =>
         /\ s.pin.now = s.captured /\ s.pin.user = Here.user /\ s.pin.site = Here.site
         /\ s.pin.revision = (IF s.expected = Retired THEN 17 ELSE 18)
         /\ s.pin.active = (IF s.expected = Retired THEN Paid ELSE Prepared)
         /\ s.rows = SubSeq(s.expected,1,Len(s.rows))
         /\ (s.phase = "pages") = (Len(s.rows) < Len(s.expected)))
    /\ (s.phase = "shown" =>
         /\ s.scope = Here /\ s.output = <<s.pin,s.expected>>
         /\ s.pin.order.held = 101101000 /\ s.pin.cash.held = 101101000
         /\ s.pin.order.status = (IF s.pin.now < 10 THEN 1 ELSE 4)
         /\ s.pin.fills[2].id = 3)

NeverOriginal == ~(s.phase = "shown" /\ s.pin.revision = 17 /\ Mem.revision = 17)
NeverRotated == ~(s.phase = "shown" /\ s.pin.revision = 18 /\ Head(s.rows) = Paid)
NeverUncertain == ~(s.phase = "shown" /\ s.call.status = "done" /\ s.pin.revision = 18)
NeverRollback == ~(s.phase = "shown" /\ s.call.status = "rejected" /\ s.pin.revision = 17)
NeverMoved == ~(s.event = "drift" /\ s.pin.active = Paid /\ Mem.slot = Prepared)
NeverLater == ~(s.phase = "shown" /\ s.pin.revision = 17 /\ Mem.revision = 18)
NeverExpired == ~(s.phase = "shown" /\ s.pin.order.status = 4 /\ s.pin.cash.held = 101101000)
NeverAged == ~(s.phase = "shown" /\ s.pin.now = 9 /\ Now = 10 /\ s.pin.order.status = 1)
NeverPages == ~(s.event = "advance" /\ Len(s.rows) = 2 /\ s.phase = "pages")
NeverFailure == ~(s.event = "unavailable" /\ s.expected # <<>> /\ s.output = <<>>)
NeverGuest == ~(s.event = "scope" /\ s.scope = Guest)
NeverForeign == ~(s.event = "scope" /\ s.scope = Bo)
NeverBack == ~(s.event = "scope" /\ s.scope = Back)
NeverSite == ~(s.event = "scope" /\ s.scope = Other)
NeverCleared == ~(s.event = "logout" /\ s.output = <<>>)
NeverHidden == ~(s.event = "hidden")
NeverPrecedence == ~(s.event = "precedence")
NeverStale == ~(s.event = "stale")
NeverUnknown == ~(s.event = "unknown")
NeverTail == ~(s.event = "tail")
NeverRange == ~(s.event = "range")
NeverOther == ~(s.event = "otherOwner")
NeverChanged == ~(s.event = "rev")
NeverRefused == ~(s.event = "refused")
NeverReplay == ~(s.event = "duplicate")
NeverLive == ~(s.event = "live")
NeverEmpty == ~(s.event = "empty")
NeverPeer == ~(s.event = "foreign")
NeverWrongKind == ~(s.event = "kind")
NeverNotFinal == ~(s.event = "unfinished")
NeverOverflow == ~(s.event = "oversized")
=============================================================================
