----------------------------- MODULE OwnerFeed -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Bug
VARIABLES caller, cap, initial, rest, version, now, phase, filtered, output, complete
vars == <<caller,cap,initial,rest,version,now,phase,filtered,output,complete>>
\* Each lane has its own ascending numbers. B's row is interleaved.
\* A's first renewal of token 1 can arrive between calls.
Owner == <<"A","B","A","A","A","A","A">>
Lane ==  <<1,1,1,2,1,2,3>>
Id ==    <<1,1,4,1,7,2,1>>
Open(t,rev) == t \in {3,4,7} \/ (t=5 /\ rev=0)
Eligible(who,bound,clock) ==
    {i \in 1..clock : (Owner[i]=who \/ Bug="leak") /\ Id[i] <= bound[Lane[i]]}
Max(S) == IF S={} THEN 0 ELSE CHOOSE i \in S : \A j \in S : i>=j
Heads(R) == [k \in 1..3 |-> Max({Id[i] : i \in {s \in R : Lane[s]=k}})]
Visible(R,rev) == IF filtered THEN {t \in R: Open(t,rev)} ELSE R
Init ==
    /\ caller \in {"A","B","visitor"} /\ filtered \in BOOLEAN
    /\ cap = <<9,9,9>> /\ initial={} /\ rest={} /\ version=0
    /\ now \in {6,7} /\ phase="start" /\ output={} /\ complete=FALSE
Begin ==
    /\ phase="start" /\ phase'="page" /\ version'=0
    /\ initial'={i \in 1..now: Owner[i]=caller} /\ rest'=initial'
    /\ UNCHANGED <<caller,cap,now,filtered,output,complete>>
Arrive ==
    /\ phase="page" /\ rest # initial /\ now=6 /\ now'=7
    /\ UNCHANGED <<caller,cap,initial,rest,version,phase,filtered,output,complete>>
Change ==
    /\ phase="page" /\ rest # initial /\ version=0 /\ version'=1
    /\ UNCHANGED <<caller,cap,initial,rest,now,phase,filtered,output,complete>>
Page ==
    LET rows == Eligible(caller,cap,now)
        head == Max(rows)
        choose == IF Bug="reverse" /\ head>0 THEN CHOOSE t \in rows : \A s \in rows : t<=s ELSE head
        scan == rows \cap {choose}
        show == Visible(scan,version)
        left == rows \ scan
        stop == left={} \/ (Bug="empty" /\ show={})
        invalid == version # 0 /\ Bug # "stale"
    IN  /\ phase="page"
        /\ phase'=IF invalid THEN "restart" ELSE IF stop THEN "done" ELSE "page"
        /\ complete'=(stop /\ ~invalid)
        /\ output'=IF invalid THEN {} ELSE output \cup show
        /\ rest'=rest \ {Max(rest)}
        /\ cap'=IF Bug="repeat" THEN cap
                ELSE IF Bug="alias" THEN [i \in 1..3 |-> IF head=0 THEN 0 ELSE Id[head]-1]
                ELSE IF Bug="untouched" /\ head # 0 THEN [cap EXCEPT ![Lane[head]]=Id[head]-1]
                ELSE Heads(left)
        /\ UNCHANGED <<caller,initial,version,now,filtered>>
Next == Begin \/ Arrive \/ Change \/ Page \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeFeed ==
    /\ (phase="page" => output = Visible(initial \ rest,0))
    /\ (phase="page" /\ rest # initial => cap=Heads(rest))
    /\ (phase="restart" => output={} /\ ~complete)
    /\ (complete => phase="done" /\ rest={} /\ output=Visible(initial,0) /\ version=0)
NeverOverlap == ~(complete /\ {1,4,7} \subseteq output)
NeverEmpty == ~(phase="page" /\ rest # initial /\ filtered /\ output={})
NeverNew == ~(complete /\ now=7 /\ caller="A" /\ 7 \notin initial)
NeverFilter == ~(complete /\ filtered /\ output={3,4,5,7})
NeverOther == ~(complete /\ caller="B" /\ output={2})
NeverCancel == ~(phase="restart" /\ rest # {})
=============================================================================
