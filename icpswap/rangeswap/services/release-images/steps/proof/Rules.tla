---- MODULE Rules ----
EXTENDS Naturals
\* Labels [opcode, session, actor, parameter]. 1 and 2 are uploaders.
\* Role 3 approves. 4 controls configuration. The first upload is split.
GraphActions == {
 <<0,0,4,0>>,
 <<1,1,1,1>>, <<1,1,1,2>>, <<1,2,2,1>>, <<1,3,1,1>>,
 <<2,1,1,1>>, <<2,1,1,2>>, <<2,1,2,1>>,
 <<3,1,1,0>>, <<3,2,2,0>>, <<3,3,1,0>>,
 <<4,1,1,1>>, <<4,1,2,1>>, <<4,1,3,2>>, <<4,1,3,3>>,
 <<4,2,2,3>>, <<4,3,3,3>>,
 <<5,1,1,1>>, <<5,1,3,1>>, <<5,2,3,1>>, <<5,2,3,2>>,
 <<5,3,3,1>>, <<5,3,3,2>>, <<5,3,3,3>>
}
GraphInitial == [ready |-> 0, high |-> 0, owner |-> 0, claimed |-> 0, count |-> 0,
    sealed |-> 0, current |-> 0, version |-> 0, cleared |-> 0, first |-> 0]
Parts(i) == IF i=1 THEN 2 ELSE 1
Drop(s) == [s EXCEPT !.owner=0, !.claimed=0, !.count=0, !.sealed=0]
Ok(s) == [kind |-> "commit", state |-> s, reply |-> 0]
No(s,r) == [kind |-> "refusal", state |-> s, reply |-> r]
GraphStep(s,a) ==
 LET cmd == a[1]
     id == a[2]
     who == a[3]
     arg == a[4]
     own == who=s.owner
     same == id=s.high
     empty == s.owner=0
 IN CASE cmd=0 -> IF s.ready=0 THEN Ok([s EXCEPT !.ready=1]) ELSE No(s,2)
      [] cmd#0 ->
     IF s.ready=0 THEN No(s,3)
     ELSE IF cmd \in {1,2}
     THEN IF empty
          THEN IF cmd=1 /\ id=s.high+1
               THEN Ok([s EXCEPT !.owner=who, !.claimed=arg, !.count=1, !.high=id])
               ELSE No(s,2)
          ELSE IF ~own THEN No(s,3)
          ELSE IF cmd=2 /\ same /\ arg=s.claimed /\ s.sealed=0 /\ s.count=1
               THEN Ok([s EXCEPT !.count=2]) ELSE No(s,2)
     ELSE IF empty THEN No(s,2)
     ELSE IF cmd=3
          THEN IF ~own THEN No(s,3)
               ELSE IF ~same \/ s.sealed=1 THEN No(s,2)
               ELSE IF s.count#Parts(id) THEN No(s,4)
               ELSE IF s.claimed#1 THEN No(s,5)
               ELSE Ok([s EXCEPT !.sealed=1])
     ELSE IF cmd=4
          THEN IF ~own /\ who#3 THEN No(s,3)
               ELSE IF ~same \/ arg#(IF s.sealed=1 THEN 3 ELSE s.count) THEN No(s,2)
               ELSE Ok([Drop(s) EXCEPT !.cleared=id])
     ELSE IF who#3 THEN No(s,3)
          ELSE IF ~same \/ arg#s.version+1 THEN No(s,2)
          ELSE IF s.sealed=0 THEN No(s,4)
          ELSE Ok([Drop(s) EXCEPT !.current=id,!.version=arg,!.first=IF @=0 THEN id ELSE @])
GraphLabel(a) == a
GraphProject(s) == <<s.ready,s.high,s.owner,s.claimed,s.count,s.sealed,s.current,s.version,s.cleared,s.first>>
GraphResult(r) == <<r.reply>>
GraphInvariant(s) ==
    /\ (s.sealed=1 => (s.claimed=1 /\ s.count=Parts(s.high)))
    /\ (s.owner=0)=(s.count=0)
    /\ s.first <= s.current /\ s.version <= s.current /\ s.current <= s.high
    /\ (s.version=0)=(s.first=0)
    /\ (s.owner#0 => (s.current<s.high /\ s.cleared<s.high))
    /\ (s.cleared>0 => s.cleared # s.current /\ s.cleared # s.first)
====
