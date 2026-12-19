------------------------ MODULE DigestRotation ------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES pc, drift, sampled, pin, revision, writes, target, source, depth

vars == <<pc, drift, sampled, pin, revision, writes, target, source, depth>>
Local == {"Revoked", "Batch", "Retired", "Paused", "Stale", "WrongOld", "WrongId", "Unapproved", "UnknownCodec"}
Remote == [i \in 1..4 |-> CASE i = 1 -> {"Controllers", "WrongModule"}
                          [] i = 2 -> {"Reinstall", "Truncated", "Origin", "Uninstall"}
                          [] i = 3 -> {"WrongCreation"}
                          [] OTHER -> {"Version", "Controllers", "WrongModule"}]
\* A reviewed image can be a history peer without being a valid successor.
\* 1 is the test predecessor, 2 is candidate8, and 3 is candidate9.
\* 4 is the supported successor built against candidate8 only.
\* 5 is the successor built against candidate9 only.
\* 6 is fresh candidate10. 7 and 8 are its new successors from 6 and 5.
\* 9 is fresh candidate11. 10 is the second reviewed fixture predecessor.
\* 11 is an unreviewed digest. 12,13,14 are the distinct successors from
\* 9,7,8 respectively. 15 is a new image which is install-only.
\* Depth counts earlier deployments after admission. The longest reviewed
\* chain before build 13 starts at candidate9, passes 5 then 8 and ends at 14.
\* Images 16..19 are built against 15,12,13,14 respectively. Image 20
\* is a fresh history peer only. The longest path is 3,5,8,14,19.
Series == {"MissingInner","SkippedInner","InterposedController","RepeatedInner","Swapped","WrongIssuerFirst","WrongAnchorFirst"}
linked == depth > 0
LongMiddle == {"MissingFirst", "WrongOldest", "CrossedFirst", "ControllerGap", "ReversedOrder"}
Middle == {"MissingBase", "WrongIssuer", "Clock", "VersionOrder", "ControllersBetween", "ReinstalledBase", "Skipped"}

Init == /\ target \in (2..9) \cup (12..20)
        /\ source \in 1..20 /\ source # target
        /\ depth \in (CASE source = 14 -> 0..3 [] source \in {8,13} -> 0..2
                       [] source \in {5,7,12} -> 0..1 [] OTHER -> {0})
        /\ pc = 0 /\ drift = "None" /\ sampled = "None" /\ pin = source
        /\ revision = 1 /\ writes = 0
Race == /\ pc \in 0..4 /\ drift = "None" /\ drift' \in Local
        /\ UNCHANGED <<pc, sampled, pin, revision, writes, target, source, depth>>
Compatible == <<source,target>> \in {<<1,2>>, <<10,3>>, <<2,4>>, <<3,5>>, <<6,7>>, <<5,8>>, <<9,12>>, <<7,13>>, <<8,14>>,
                                    <<15,16>>, <<12,17>>, <<13,18>>, <<14,19>>}
Candidate == Compatible \/ Fault = "Source"
            \/ (Fault = "WrongNine" /\ source = 4 /\ target = 5)
            \/ (Fault = "Fresh" /\ source = 3 /\ target = 6)
            \/ (Fault = "Reverse" /\ source = 5 /\ target = 3)
            \/ (Fault = "CrossTen" /\ source = 5 /\ target = 7)
            \/ (Fault = "FreshEleven" /\ source = 6 /\ target = 9)
            \/ (Fault = "Opaque" /\ source = 11 /\ target = 3)
            \/ (Fault = "CrossTwelve" /\ source = 8 /\ target = 13)
            \/ (Fault = "FreshTwelve" /\ source = 9 /\ target = 15)
            \/ (Fault = "CrossThirteen" /\ source = 14 /\ target = 18)
            \/ (Fault = "FreshThirteen" /\ source = 15 /\ target = 20)
Valid == drift = "None" /\ revision = 1 /\ pin = source
LocalOK == (Valid /\ Candidate) \/ (Fault = "Stale" /\ pc = 4 /\ drift = "Batch")
Observe ==
    /\ pc \in 0..3 /\ LocalOK
    /\ \E reply \in Remote[pc + 1] \cup {"OK"} \cup (IF linked /\ pc = 1 THEN Middle ELSE {})
                       \cup (IF depth >= 2 /\ pc = 1 THEN LongMiddle ELSE {})
                       \cup (IF depth = 3 /\ pc = 1 THEN Series ELSE {}) :
        /\ LET accepted == reply = "OK" \/ (Fault = "Lineage" /\ reply = "Reinstall")
                              \/ (Fault = "SkipStep" /\ reply = "MissingBase")
                              \/ (Fault = "WrongIssuer" /\ reply = "WrongIssuer")
                              \/ (Fault = "ReverseClock" /\ reply = "Clock")
                              \/ (Fault = "MissingFirst" /\ reply = "MissingFirst")
                              \/ (Fault = "WrongOldest" /\ reply = "WrongOldest")
                              \/ (Fault = "CrossedFirst" /\ reply = "CrossedFirst")
                              \/ (Fault = "ControllerGap" /\ reply = "ControllerGap")
                              \/ (Fault = "ReversedOrder" /\ reply = "ReversedOrder")
                              \/ (Fault \in Series /\ reply = Fault)
           IN pc' = IF accepted THEN pc + 1 ELSE 6
        /\ sampled' = IF reply = "OK" THEN sampled ELSE reply
    /\ UNCHANGED <<pin, revision, drift, writes, target, source, depth>>
Reject == /\ pc \in 0..4 /\ ~LocalOK /\ pc' = 6
          /\ UNCHANGED <<sampled, pin, revision, drift, writes, target, source, depth>>
Record ==
    /\ pc = 4 /\ LocalOK
    /\ pc' = 5 /\ pin' = target /\ revision' = revision + 1 /\ writes' = writes + 1
    /\ UNCHANGED <<drift, sampled, target, source, depth>>
Repeat == /\ pc = 5 /\ ~Valid /\ pc' = 7
          /\ UNCHANGED <<sampled, pin, revision, drift, writes, target, source, depth>>
Next == Observe \/ Race \/ Reject \/ Record \/ Repeat \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GuardedDigest ==
    /\ writes <= 1 /\ revision = writes + 1 /\ pin = (IF writes = 0 THEN source ELSE target)
    /\ (pin = target => Compatible /\ drift = "None" /\ sampled = "None" /\ pc \in {5, 7})
NeverRecorded == ~(pc = 7 /\ target = 2)
NeverCandidate9 == ~(pc = 7 /\ target = 3)
NeverSuccessor == ~(pc = 7 /\ target = 4)
NeverNineTen == ~(pc = 7 /\ target = 5 /\ source = 3)
NeverFreshToIndexed == ~(pc = 7 /\ target = 7 /\ source = 6)
NeverSuccessorToIndexed == ~(pc = 7 /\ target = 8 /\ source = 5 /\ ~linked)
NeverChained == ~(pc = 7 /\ target = 8 /\ source = 5 /\ linked)
NeverWrongMiddle == ~(pc = 6 /\ sampled = "WrongIssuer" /\ linked)
NeverMissingBase == ~(pc = 6 /\ sampled = "MissingBase" /\ linked)
NeverCrossedImage == ~(pc = 6 /\ target = 7 /\ source = 5 /\ drift = "None")
NeverFreshEleven == ~(pc = 6 /\ target = 9 /\ source = 6 /\ drift = "None")
NeverOpaque == ~(pc = 6 /\ target = 3 /\ source = 11 /\ drift = "None")
NeverFreshElevenToTwelve == ~(pc = 7 /\ target = 12 /\ source = 9)
NeverTenToTwelve == ~(pc = 7 /\ target = 13 /\ source = 7 /\ depth = 1)
NeverNineToTwelve == ~(pc = 7 /\ target = 14 /\ source = 8 /\ depth = 2)
NeverShortNine == ~(pc = 7 /\ target = 14 /\ source = 8 /\ depth = 1)
NeverCrossTwelve == ~(pc = 6 /\ source = 8 /\ target = 13 /\ drift = "None")
NeverMissingFirst == ~(pc = 6 /\ sampled = "MissingFirst" /\ depth = 2)
NeverGap == ~(pc = 6 /\ sampled = "ControllerGap" /\ depth = 2)
NeverFreshTwelveToThirteen == ~(pc = 7 /\ target = 16 /\ source = 15)
NeverElevenToThirteen == ~(pc = 7 /\ target = 17 /\ source = 12 /\ depth = 1)
NeverTenToThirteen == ~(pc = 7 /\ target = 18 /\ source = 13 /\ depth = 2)
NeverNineToThirteen == ~(pc = 7 /\ target = 19 /\ source = 14 /\ depth = 3)
NeverShorterSeries == ~(pc = 7 /\ target = 19 /\ source = 14 /\ depth = 2)
NeverWrongTargetThirteen == ~(pc = 6 /\ source = 14 /\ target = 18 /\ drift = "None")
NeverFreshThirteen == ~(pc = 6 /\ source = 15 /\ target = 20 /\ drift = "None")
NeverShortened == ~(pc = 6 /\ sampled = "MissingInner" /\ depth = 3)
NeverSwapped == ~(pc = 6 /\ sampled = "Swapped" /\ depth = 3)
NeverRepeated == ~(pc = 6 /\ sampled = "RepeatedInner" /\ depth = 3)
NeverInnerDrift == ~(pc = 6 /\ sampled = "InterposedController" /\ depth = 3)
NeverWrongNine == ~(pc = 6 /\ target = 5 /\ source = 4 /\ drift = "None")
NeverFresh == ~(pc = 6 /\ target = 6 /\ source = 3 /\ drift = "None")
NeverReverse == ~(pc = 6 /\ target = 3 /\ source = 5 /\ drift = "None")
NeverWrongSource == ~(pc = 6 /\ target = 4 /\ ~Compatible /\ drift = "None")
NeverLocked == ~(pc = 6 /\ drift = "Batch")
NeverRevoked == ~(pc = 6 /\ drift = "Revoked")
NeverWrongVersion == ~(pc = 6 /\ sampled = "Version")
NeverReinstall == ~(pc = 6 /\ sampled = "Reinstall")
NeverMissingActivation == ~(pc = 6 /\ sampled = "WrongCreation")
NeverUnknownCodec == ~(pc = 6 /\ drift = "UnknownCodec")
=======================================================================
