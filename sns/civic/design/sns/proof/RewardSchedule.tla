-------------------------- MODULE RewardSchedule --------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES profile, state, day, response, delayed, denied
vars == <<profile,state,day,response,delayed,denied>>

\* Profiles name public launch choices. "Fixed" denotes the original
\* immutable mint on a legacy ledger. "Default" omits the reward settings.
\* A configured inflationary ledger has a separate governance mint identity.
Disabled == {"Default","Fixed"}
Enabled == {"Constant","Decline","Immediate","TwoDays","Sunset"}
Bad == {"ColdMint","SharedMint","UnusedMinter","Rising","TooHigh","NoPeriod","TooLong"}
Accepted == Disabled \cup Enabled
First == CASE profile \in Disabled \cup {"UnusedMinter"} -> 0
           [] profile = "TooHigh" -> 10000
           [] profile = "Constant" -> 500
           [] profile = "Sunset" -> 800
           [] OTHER -> 700
Last == CASE profile \in Disabled \cup {"UnusedMinter","Sunset"} -> 0
          [] profile = "Rising" -> 701
          [] profile = "Constant" -> 500
          [] OTHER -> 100
Span == IF profile \in {"Decline","TwoDays","Sunset"} THEN 4 ELSE 0
Period == CASE profile = "NoPeriod" -> 0
            [] profile = "TooLong" -> 366
            [] profile = "TwoDays" -> 2
            [] OTHER -> 1
Mint == CASE profile \in Disabled \cup {"ColdMint"} -> "fixed"
          [] profile = "SharedMint" -> "treasury"
          [] OTHER -> "dedicated"
Valid == /\ Period*86400 \in 1..31557600
         /\ Last <= First /\ First<10000
         /\ (Fault="AnyMint" \/ Mint=(IF First=0 THEN "fixed" ELSE "dedicated"))

\* One nominal day, annual rate in basis points. A supply of 7,305,000
\* atomic units means each annual basis point yields exactly two daily
\* units. This reduction keeps the TLC products within 32-bit integers.
DailyUnit == (7305000*4) \div (1461*10000)
Allowance(t) ==
    LET unit == DailyUnit * Period
        diff == First-Last
        left == Span-t
    IN IF Span=0 \/ t>=Span THEN
          unit*(IF Fault="IgnoreEnd" THEN First ELSE Last)
       ELSE IF Fault="Linear" THEN unit*(Last+(diff*left) \div Span)
       ELSE IF Fault="RoundBasis" THEN unit*(Last+(diff*left*left) \div (Span*Span))
       ELSE unit*Last + (unit*diff*left*left) \div (Span*Span)

\* These vectors are computed independently for elapsed days 1 to 5.
\* The first shrinking step yields 437.5 basis points or 875 units.
Expected == CASE profile = "Constant" -> <<1000,1000,1000,1000,1000>>
              [] profile = "Decline" -> <<875,500,275,200,200>>
              [] profile = "Immediate" -> <<200,200,200,200,200>>
              [] profile = "TwoDays" -> <<1000,400>>
              [] profile = "Sunset" -> <<900,400,100,0,0>>
              [] OTHER -> <<>>

Init ==
    /\ profile \in Accepted \cup Bad
    /\ state = [phase |-> "New", active |-> FALSE, issued |-> <<>>]
    /\ day=0 /\ response=0 /\ delayed=FALSE /\ denied=FALSE
Launch ==
    /\ state.phase="New"
    /\ state'=[state EXCEPT !.phase=IF Valid THEN "Active" ELSE "Rejected",
                     !.active=(Valid /\ First>0)]
    /\ UNCHANGED <<profile,day,response,delayed,denied>>

\* A code change or later request cannot turn an old fixed-supply DAO
\* into an issuing DAO. No issuance is backdated to prelaunch activity.
Reconfigure ==
    /\ state.phase="Active" /\ ~state.active /\ ~denied
    /\ state'=IF Fault="Reconfigure" THEN [state EXCEPT !.active=TRUE] ELSE state
    /\ denied'=TRUE
    /\ UNCHANGED <<profile,day,response,delayed>>
Tick ==
    /\ state.phase="Active" /\ day<5 /\ day'=day+1
    /\ UNCHANGED <<profile,state,response,delayed,denied>>

\* A timer or helper samples an authenticated supply. A delayed response
\* targets only a completed round. A repeated response cannot reopen it.
Request ==
    /\ state.active /\ response=0 /\ day>=Period
    /\ response'=day \div Period
    /\ UNCHANGED <<profile,state,day,delayed,denied>>
Settle ==
    /\ response>0
    /\ LET id == Len(state.issued)+1
           next == [state EXCEPT !.issued=Append(@,Allowance(id*Period))]
           ready == id<=response \/ (Fault="Replay" /\ id=response+1)
       IN \E ok \in BOOLEAN :
          /\ state'=IC!Commit(state,next,ok,ready)
          /\ delayed'=(delayed \/ id<response)
          /\ response'=IF ok /\ ~ready THEN 0 ELSE response
    /\ UNCHANGED <<profile,day,denied>>
Next == Launch \/ Reconfigure \/ Tick \/ Request \/ Settle \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

ScheduleSafe ==
    /\ (state.phase # "New" => (state.phase="Active")=(profile \in Accepted))
    /\ state.active=(state.phase="Active" /\ profile \in Enabled)
    /\ (profile \in Disabled => state.issued= <<>> /\ response=0)
    /\ Len(state.issued)*Period<=day
    /\ Len(state.issued)<=Len(Expected)
    /\ \A i \in DOMAIN state.issued : state.issued[i]=Expected[i]

NeverFixed == ~(profile="Fixed" /\ day=5 /\ denied /\ state.issued= <<>>)
NeverDefault == ~(profile="Default" /\ day=5 /\ denied /\ state.issued= <<>>)
NeverDecline == ~(profile="Decline" /\ delayed /\ state.issued=Expected)
NeverConstant == ~(profile="Constant" /\ state.issued=Expected)
NeverImmediate == ~(profile="Immediate" /\ state.issued=Expected)
NeverTwoDays == ~(profile="TwoDays" /\ day=5 /\ state.issued=Expected)
NeverSunset == ~(profile="Sunset" /\ state.issued=Expected)
NeverRefused == ~(profile="ColdMint" /\ state.phase="Rejected")
=============================================================================
