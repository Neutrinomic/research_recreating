----------------------------- MODULE DeskGrowth -----------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES phase, oldCursor, low, endFlag, count, pending, keys, receipts, journal, progress
vars == <<phase,oldCursor,low,endFlag,count,pending,keys,receipts,journal,progress>>

\* One valid V1 desk in a V2 root. The full command and receipts are opaque
\* identities. An empty old journal is handled by the separate native V1 test.
Prefix == [i \in 1..32 |-> i+100]
Ring == [i \in 1..128 |-> 1000+i]
Audit == <<91,92,93>>
Sent == <<1129,31,1,132,90,7>>
Cursor == IF endFlag THEN 256 ELSE low
Init ==
    /\ oldCursor \in {0,63,64}
    /\ phase = "Old" /\ count = 32 /\ progress = 0
    /\ low = oldCursor /\ endFlag = FALSE
    /\ pending = Sent /\ keys = Prefix /\ receipts = Ring /\ journal = Audit

Keep ==
    /\ phase = "Old" /\ phase' = "Unknown"
    /\ low' = IF Bug = "Cursor" THEN 0 ELSE low
    /\ keys' = IF Bug = "Reindex" THEN [keys EXCEPT ![32] = 101] ELSE keys
    /\ receipts' = IF Bug = "History" THEN <<>> ELSE receipts
    /\ journal' = IF Bug = "Journal" THEN <<>> ELSE journal
    /\ pending' = IF Bug = "Pending" THEN <<>> ELSE pending
    /\ UNCHANGED <<oldCursor,endFlag,count,progress>>

\* This owner conversion may neither confirm nor resend. Abstract the
\* remainder of the old cycle only after the external evidence check.
ConfirmedAndIdle ==
    /\ phase = "Unknown" /\ phase' = "Growing"
    /\ pending' = <<>> /\ low' = 0
    /\ UNCHANGED <<oldCursor,endFlag,count,keys,receipts,journal,progress>>
Append ==
    /\ phase = "Growing" /\ count < 128
    /\ count' = count + 1
    /\ UNCHANGED <<phase,oldCursor,low,endFlag,pending,keys,receipts,journal,progress>>
RefuseAtLimit ==
    /\ phase = "Growing" /\ count = 128
    /\ count' = IF Bug = "Overflow" THEN 129 ELSE count
    /\ phase' = "Scanning"
    /\ UNCHANGED <<oldCursor,low,endFlag,pending,keys,receipts,journal,progress>>

\* One claim pass, both sides of every listed route. Progress is an
\* independent tally of selected sides. The legacy cursor saturates.
Scan ==
    /\ phase = "Scanning" /\ Cursor < 256
    /\ progress' = progress+1
    /\ low' = IF low = 255 THEN 255 ELSE low+1
    /\ endFlag' = (low = 255 /\ Bug # "Wrap")
    /\ phase' = IF low = 255 THEN "LastSent" ELSE "Scanning"
    /\ pending' = IF low = 255 THEN <<low \div 2, low % 2>> ELSE <<>>
    /\ UNCHANGED <<oldCursor,count,keys,receipts,journal>>
Reopen ==
    /\ phase = "LastSent" /\ phase' = "Reopened"
    /\ endFlag' = IF Bug = "Reopen" THEN FALSE ELSE endFlag
    /\ UNCHANGED <<oldCursor,low,count,pending,keys,receipts,journal,progress>>
NextPhase ==
    /\ phase = "Reopened" /\ phase' = "Reset"
    /\ low' = 0 /\ endFlag' = IF Bug = "Reset" THEN endFlag ELSE FALSE
    /\ pending' = <<>>
    /\ UNCHANGED <<oldCursor,count,keys,receipts,journal,progress>>

Next == Keep \/ ConfirmedAndIdle \/ Append \/ RefuseAtLimit \/ Scan \/ Reopen \/ NextPhase \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GrowthSafe ==
    /\ count \in 32..128 /\ low \in 0..255 /\ Cursor <= 2 * count
    /\ keys = Prefix /\ receipts = Ring /\ journal = Audit
    /\ (phase = "Unknown" => pending = Sent /\ Cursor = oldCursor)
    /\ (phase \in {"Scanning","LastSent","Reopened"} => Cursor = progress)
    /\ (phase \in {"LastSent","Reopened"} => pending = <<127,1>> /\ Cursor = 256)
    /\ (phase = "Reset" => Cursor = 0 /\ ~endFlag)
NeverPending == ~(phase = "Unknown" /\ Cursor = 64 /\ pending = Sent)
NeverExpanded == ~(phase = "Scanning" /\ count = 128 /\ Cursor = 0)
NeverLastSide == ~(phase = "LastSent" /\ Cursor = 256)
NeverReopen == ~(phase = "Reopened" /\ endFlag)
NeverReset == ~(phase = "Reset" /\ Cursor = 0)
=============================================================================
