------------------------------ MODULE Catalog ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES v, keys, retained, retired, pref, snap, removed, version, ticket,
          pc, race, rejected, who, limit, cursor, scanned, listed, valid
vars == <<v,keys,retained,retired,pref,snap,removed,version,ticket,
          pc,race,rejected,who,limit,cursor,scanned,listed,valid>>
Old == {32,64}
Order == <<32,64,65,90,110,128>>
Payload == [position |-> 41, holder |-> 1, staged |-> 42, feed |-> <<5,8>>,
            saved |-> 1, hiddenOwner |-> 2]
Cap == IF v=1 THEN 2 ELSE 4
Pair(i) == CASE i \in {32,65} -> 1 [] i \in {90,110} -> 2 [] OTHER -> i
Live(i) == i \in keys /\ ~(i=32 /\ retired)
Conflict(i) == \E j \in keys : Live(j) /\ Pair(i)=Pair(j) /\ i # j
Eligible(i) == Cardinality(keys)<Cap /\ i \notin keys /\ ~Conflict(i)
\* Two outstanding authorized requests sampled in the same initial state.
\* A second principal encoding the same pair competes with the first.
Second == CASE race="id" -> 90 [] race="pair" -> 110 [] OTHER -> 128
Local(i) == /\ (Cardinality(keys)<Cap \/ (pc="second" /\ Fault="Last")
                                   \/ (pc="full" /\ Fault="Full"))
            /\ (i \notin keys \/ (pc="second" /\ Fault="Duplicate")
                              \/ (pc="retired" /\ Fault="RetiredKey"))
            /\ (~Conflict(i) \/ (pc="second" /\ Fault="Pair")
                             \/ (pc="new" /\ Fault="Active"))
RegView == SelectSeq(Order,LAMBDA i : i \in keys)
\* Owner 1 has a position in the original pool. The larger keys have
\* independent, explicitly shown memberships. Owner 2 hides the original.
Visible(i) == who=1 /\ (i \in {65,128} \/
                      (i=32 /\ (pref="show" \/ (pref="auto" /\ snap>removed))))
After == SelectSeq(RegView,LAMBDA i : i>cursor)
Page == SubSeq(After,1,IF limit<Len(After) THEN limit ELSE Len(After))
Filter(s) == SelectSeq(s,LAMBDA i : Visible(i))
Init ==
    /\ v=1 /\ keys=Old /\ retained=Payload /\ retired=FALSE
    /\ pref="auto" /\ snap=7 /\ removed=0 /\ version=1 /\ ticket=0
    /\ pc="old" /\ race="none" /\ rejected=FALSE
    /\ who=1 /\ limit=2 /\ cursor=0 /\ scanned= <<>> /\ listed= <<>> /\ valid=TRUE
Keep ==
    /\ pc="old" /\ v'=2 /\ pc'="new"
    /\ retained'=IF Fault="Drop" THEN [retained EXCEPT !.saved=0] ELSE retained
    /\ UNCHANGED <<keys,retired,pref,snap,removed,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
Retire ==
    /\ pc="new" /\ retired'=TRUE /\ pc'="retired"
    /\ retained'=IF Fault="Retire" THEN [retained EXCEPT !.position=0] ELSE retained
    /\ UNCHANGED <<v,keys,pref,snap,removed,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
Replace ==
    /\ pc="retired" /\ Eligible(65) /\ pc'="replaced"
    /\ keys'=IF Fault="Reuse" THEN (keys \ {32}) \cup {65} ELSE keys \cup {65}
    /\ UNCHANGED <<v,retained,retired,pref,snap,removed,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
BeginRace ==
    /\ pc \in {"new","replaced"} /\ pc'="first"
    /\ race' \in (IF pc="new" THEN {"id","pair"} ELSE {"last"})
    /\ UNCHANGED <<v,keys,retained,retired,pref,snap,removed,version,ticket,rejected,who,limit,cursor,scanned,listed,valid>>
First ==
    /\ pc="first" /\ Eligible(90) /\ Eligible(Second) /\ pc'="second"
    /\ \E first \in {90,Second} :
        /\ keys'=keys \cup {first}
        /\ ticket'=IF first=90 THEN Second ELSE 90
    /\ UNCHANGED <<v,retained,retired,pref,snap,removed,version,race,rejected,who,limit,cursor,scanned,listed,valid>>
SecondReply ==
    /\ pc="second" /\ pc'="raced"
    /\ keys'=IC!Commit(keys,keys \cup {ticket},TRUE,Local(ticket))
    /\ rejected'=~Local(ticket)
    /\ UNCHANGED <<v,retained,retired,pref,snap,removed,version,ticket,race,who,limit,cursor,scanned,listed,valid>>
Full ==
    /\ pc="replaced" /\ Eligible(128) /\ keys'=keys \cup {128} /\ pc'="full"
    /\ UNCHANGED <<v,retained,retired,pref,snap,removed,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
Probe ==
    /\ pc \in {"old","full","new","retired"}
    /\ \E id \in {32,65,90} :
        /\ ~Eligible(id)
        /\ rejected'=~Local(id) /\ keys'=IC!Commit(keys,keys \cup {id},TRUE,Local(id))
    /\ pc'="refused"
    /\ UNCHANGED <<v,retained,retired,pref,snap,removed,version,ticket,race,who,limit,cursor,scanned,listed,valid>>
Hide ==
    /\ pc \in {"full","checking"} /\ pref'="hide" /\ version'=version+1
    /\ pc'=IF pc="checking" THEN "changed" ELSE "hidden"
    /\ retained'=IF Fault="Hide" THEN [retained EXCEPT !.position=0] ELSE retained
    /\ UNCHANGED <<v,keys,retired,snap,removed,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
RemoveStart ==
    /\ pc="full" /\ Visible(32) /\ pc'="checking" /\ ticket'=version+1 /\ version'=version+1
    /\ UNCHANGED <<v,keys,retained,retired,pref,snap,removed,race,rejected,who,limit,cursor,scanned,listed,valid>>
RemoveReply ==
    /\ pc \in {"checking","changed"}
    /\ \E empty \in BOOLEAN :
        LET ok == (empty \/ Fault="Held") /\ (ticket=version \/ Fault="Stale")
        IN /\ pref'=IF ok THEN "auto" ELSE pref
           /\ removed'=IF ok THEN 8 ELSE removed
           /\ pc'=IF ok THEN IF empty THEN "removed" ELSE "invalidRemoval" ELSE "denied"
           /\ retained'=IF ok /\ Fault="Remove" THEN [retained EXCEPT !.position=0] ELSE retained
    /\ UNCHANGED <<v,keys,retired,snap,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
Republish ==
    /\ pc="removed" /\ snap'=9 /\ pc'="restored"
    /\ UNCHANGED <<v,keys,retained,retired,pref,removed,version,ticket,race,rejected,who,limit,cursor,scanned,listed,valid>>
StartPage ==
    /\ pc \in {"full","hidden","removed","restored"}
    /\ who' \in {0,1,2} /\ limit' \in 0..3
    /\ valid'=(who'#0 /\ limit' \in 1..2)
    /\ pc'=IF valid' THEN "page" ELSE "invalid"
    /\ UNCHANGED <<v,keys,retained,retired,pref,snap,removed,version,ticket,race,rejected,cursor,scanned,listed>>
Read ==
    /\ pc="page" /\ After # <<>>
    /\ LET last == Page[Len(Page)]
           rows == Filter(Page)
           stop == Len(After)=Len(Page) \/ (Fault="Empty" /\ rows= <<>>) \/ (Fault="OldLimit" /\ last=64)
       IN /\ cursor'=last
          /\ scanned'=scanned \o Page
          /\ listed'=listed \o rows
          /\ pc'=IF stop THEN "done" ELSE "page"
    /\ UNCHANGED <<v,keys,retained,retired,pref,snap,removed,version,ticket,race,rejected,who,limit,valid>>
Next == Keep \/ Retire \/ Replace \/ BeginRace \/ First \/ SecondReply \/ Full \/ Probe
        \/ Hide \/ RemoveStart \/ RemoveReply \/ Republish \/ StartPage \/ Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
CatalogSafe ==
    /\ Old \subseteq keys /\ Cardinality(keys)<=Cap /\ retained=Payload
    /\ pc # "invalidRemoval"
    /\ (65 \in keys => retired)
    /\ \A i \in keys : Live(i) => ~Conflict(i)
    /\ (pc \in {"raced","refused"} => rejected)
    /\ (pc="removed" => ticket=version /\ removed=8 /\ ~Visible(32))
    /\ (pc="restored" => Visible(32))
    /\ (pc="hidden" => ~Visible(32))
    /\ (pc="invalid" => ~valid /\ scanned= <<>>)
    /\ (pc \in {"page","done"} =>
           /\ valid /\ scanned \o After = RegView /\ listed=Filter(scanned)
           /\ (pc="done") = (After= <<>>))
NeverPreserved == ~(v=2 /\ pc="new" /\ retained=Payload)
NeverFull == ~(pc="refused" /\ v=2 /\ Cardinality(keys)=4)
NeverLast == ~(pc="raced" /\ race="last" /\ rejected)
NeverDuplicate == ~(pc="raced" /\ race="id" /\ rejected)
NeverPair == ~(pc="raced" /\ race="pair" /\ rejected)
NeverReplaced == ~(pc="replaced" /\ ~Live(32) /\ Live(65) /\ retained.position=41)
NeverRemoved == ~(pc="removed" /\ ~Visible(32) /\ retained.position=41)
NeverRestored == ~(pc="restored" /\ Visible(32))
NeverEmpty == ~(pc="page" /\ who=1 /\ cursor=64 /\ listed= <<>> /\ limit=2)
NeverBeyond == ~(pc="done" /\ who=1 /\ listed= <<65,128>> /\ limit=2)
NeverInvalid == ~(pc="invalid" /\ who=0 /\ limit=2)
NeverStale == ~(pc="denied" /\ ticket<version /\ pref="hide" /\ removed=0)
=============================================================================
