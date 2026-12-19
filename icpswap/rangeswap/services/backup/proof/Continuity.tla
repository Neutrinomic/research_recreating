------------------------------ MODULE Continuity ------------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
H == INSTANCE ICRCHistory
CONSTANT SkipBinding, PublishPartial
VARIABLES disk, online, resumed, refused, published
vars == <<disk, online, resumed, refused, published>>
Owners == <<"reserve">>
Initial == [reserve |-> 0]
Reduce(owner, old, amount) == R!Accept(amount)
Apply(s, amount) == R!Dispatch(s, Owners, amount, Reduce, TRUE, FALSE).state
Book == Apply(Apply(R!Start(Initial), 2), 0)
Hash(b) == Append(b.phash,b.value)
Chain == H!Add(H!Add(H!Start, Book.history[1], Hash), Book.history[2], Hash)
Origin == "A"
Revision == 2
Certificate == [ledger |-> Origin, authentic |-> TRUE, fresh |-> TRUE,
                last_block_index |-> Revision-1, last_block_hash |-> H!Tip(Chain,Hash).hash]
Start == H!Pin(H!Reader(H!Tip(H!Start, Hash)), Origin, Certificate)
Valid(b) == b.value \in {0, 2}
Bound(p) == p.pool = Origin /\ p.revision = Revision
Check(r,p) ==
    IF Bound(p) \/ SkipBinding THEN H!Present(r,p.id,p.body,Hash,Valid) ELSE r
\* No progress counter is trusted after interruption. Re-read stored pages.
Reader == CASE Len(disk) = 0 -> Start
            [] Len(disk) = 1 -> Check(Start,disk[1])
            [] OTHER -> Check(Check(Start,disk[1]),disk[2])
Init ==
    /\ disk = <<>> /\ online = TRUE /\ resumed = FALSE
    /\ refused = FALSE /\ published = FALSE

\* Atomic create either fails before persistence or stores the whole page.
\* A lost reply can interrupt the client immediately after publication.
Save ==
    /\ online /\ ~published /\ Len(disk) < Revision
    /\ \E pool \in {"A","B"}, revision \in 1..2, id \in 0..1, changed \in BOOLEAN :
        LET original == H!Blocks(Chain)[id+1]
            page == [pool |-> pool, revision |-> revision, id |-> id,
                     body |-> IF changed THEN [original EXCEPT !.value = 9] ELSE original]
            accept == Check(Reader,page) # Reader
        IN /\ disk' = IF accept THEN Append(disk,page) ELSE disk
           /\ refused' = ~accept
           /\ online' \in BOOLEAN
    /\ UNCHANGED <<resumed,published>>
Restart ==
    /\ ~online /\ online' = TRUE
    /\ resumed' = (resumed \/ Len(disk) = 1)
    /\ UNCHANGED <<disk, refused, published>>
Publish ==
    /\ online /\ ~published
    /\ (Reader.phase = "verified" \/ (PublishPartial /\ Len(disk) > 0))
    /\ published' = TRUE
    /\ UNCHANGED <<online, disk, refused, resumed>>
Next == Save \/ Restart \/ Publish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeBackup ==
    /\ \A i \in DOMAIN disk :
        /\ Bound(disk[i]) /\ disk[i].id = Revision-i
        /\ disk[i].body = H!Blocks(Chain)[Revision+1-i]
    /\ (published =>
        /\ Len(disk) = Revision
        /\ H!Finish(Reader).batch = H!Blocks(Chain)
        /\ R!Replays(Initial, Owners, Reduce, Book))
NeverInterrupted == ~(~online /\ Len(disk) = 1)
NeverResumed == ~(resumed /\ published)
NeverRejected == ~(refused /\ Len(disk) = 1 /\ ~published)
===============================================================================
