--------------------------- MODULE PayoutAccount ---------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLES kind, day, original, saved, phase, attempts, ledger, mints, posted, event
vars == <<kind,day,original,saved,phase,attempts,ledger,mints,posted,event>>

\* One authorized neuron and one owner-selected payout. PortionExit checks
\* amounts, unlock, fees and generations. RewardMaturity checks free maturity.
\* A label > 0 stands for a distinct, valid 32-byte subaccount. Zero is
\* the explicit default, -1 omitted, -2 malformed. Normalize once before
\* retention. The original owner choice is the independent test oracle.
A(p, s) == L!Account(p, s)
Default == A("owner",L!None)
Merchant == A("merchant",1)
Alternative == A("merchant",2)
Vault == A("governance",7)
Mint == A("issuer",L!None)
Omitted == A("omitted",L!None)
Destinations == {Default,A("owner",1),A("merchant",L!None),Merchant,Alternative}
Services == {"root","swap","civLedger","icpLedger"}
ServiceAccounts == {A(p,t): p \in Services, t \in {L!None,0,1}}
Inputs == ServiceAccounts \cup Destinations \cup {Omitted,A("merchant",0),A("merchant",-2),
    A("anonymous",L!None),A("management",L!None),Mint,A("issuer",0),
    Vault,A("governance",L!None),A("governance",8)}
Resolve(a) == IF a=Omitted THEN Default
              ELSE IF a.sub=0 THEN A(a.owner,L!None) ELSE a
Policy == L!Policy(1,2,0,TRUE)
Opening == [k \in {L!Key(a) : a \in Destinations \cup {Vault}} |->
               IF k=L!Key(Vault) THEN 8 ELSE 0]
Gross == 4
Ticket(a) == IF kind="Stake" THEN
             [caller |-> Vault.owner, arg |-> L!Transfer(Vault.sub,a,Gross-1,1,42,0)]
             ELSE [caller |-> Mint.owner,
                arg |-> [op |-> "mint", to |-> a, amount |-> Gross, fee |-> 0,
                         memo |-> 42, created |-> 7]]
History == IF kind="Stake" THEN ledger.history ELSE mints
Due == kind="Stake" \/ day=7

Init ==
    /\ kind \in {"Stake","Maturity"} /\ day=0 /\ original=Omitted /\ saved=Omitted
    /\ phase="Idle" /\ attempts=0 /\ posted=0 /\ event="Start"
    /\ ledger=L!Start(Opening) /\ mints= <<>>

\* Authorize the caller and validate destination before reserving value.
\* The mint alias and sibling stake subaccounts remain off limits.
Choose(c,a) ==
    /\ phase="Idle"
    /\ LET target == Resolve(a)
           auth == c="owner" \/ (Fault="Delegate" /\ c="key")
           valid == target \in Destinations
                    \/ (Fault="Alias" /\ a=A("issuer",0))
                    \/ (Fault="Vault" /\ a=A("governance",8))
                    \/ (Fault="Malformed" /\ a.sub=-2)
                    \/ (Fault="LedgerStake" /\ kind="Stake" /\ a=A("icpLedger",0))
                    \/ (Fault="LedgerMaturity" /\ kind="Maturity" /\ a=A("civLedger",1))
           ok == auth /\ valid
       IN /\ original' = IC!Commit(original, target, TRUE, ok)
          /\ saved' = IC!Commit(saved, target, TRUE, ok)
          /\ phase'=IF ok THEN "Reserved" ELSE "Idle"
          /\ event'=IF ok THEN (IF c="owner" THEN "Accepted" ELSE "KeyPaid")
                    ELSE IF c="key" THEN "KeyDenied"
                    ELSE IF a=A("issuer",0) THEN "AliasDenied"
                    ELSE IF a=Vault THEN "VaultDenied"
                    ELSE IF a=A("icpLedger",0) THEN "IcpDenied"
                    ELSE IF a=A("civLedger",1) THEN "CivDenied"
                    ELSE IF a \in ServiceAccounts THEN "RoleDenied"
                    ELSE IF a.sub=-2 THEN "MalformedDenied" ELSE "Refused"
          /\ UNCHANGED <<kind,day,attempts,ledger,mints,posted>>

Tick ==
    /\ kind="Maturity" /\ phase="Reserved" /\ day<7
    /\ day'=IF day=0 THEN 6 ELSE 7
    /\ UNCHANGED <<kind,original,saved,phase,attempts,ledger,mints,posted,event>>

\* Even the owner may not redirect an admitted payment. Recovery callers
\* can ask for progress or present a receipt but never supply a fresh payee.
Replace ==
    /\ phase \in {"Reserved","Sent","Unknown"} /\ saved=Merchant
    /\ saved'=IF Fault="Replace" THEN Alternative ELSE saved
    /\ event'="RetargetDenied"
    /\ UNCHANGED <<kind,day,original,phase,attempts,ledger,mints,posted>>
Send ==
    /\ phase="Reserved" /\ Due
    /\ phase'="Sent" /\ attempts'=1 /\ event'="Started"
    /\ UNCHANGED <<kind,day,original,saved,ledger,mints,posted>>
Miss ==
    /\ phase="Sent" /\ phase'="Unknown" /\ event'="Missed"
    /\ UNCHANGED <<kind,day,original,saved,attempts,ledger,mints,posted>>
Retry ==
    /\ phase="Unknown" /\ attempts=1 /\ phase'="Sent"
    /\ attempts'=2 /\ event'="Retry"
    /\ UNCHANGED <<kind,day,original,saved,ledger,mints,posted>>

\* The two messages can arrive in either order. The ordinary SDK ICRC
\* ledger excludes minting. Model an authenticated fee-free mint with
\* exact duplicate detection separately. Both ledgers use a fixed clock
\* inside the retry window. A late submission can arrive after accounting.
Deliver(n) ==
    /\ n \in 1..attempts
    /\ LET arg == Ticket(IF Fault="Redirect" /\ n=2 THEN Default ELSE saved)
       IN /\ IF kind="Stake"
             THEN /\ ledger'=L!Apply(ledger,Policy,1,arg.caller,arg.arg).state
                  /\ UNCHANGED mints
             ELSE /\ mints'=IF arg \in {mints[i] : i \in DOMAIN mints}
                             THEN mints ELSE Append(mints,arg)
                  /\ UNCHANGED ledger
          /\ event'=IF phase="Paid" THEN "LateSend" ELSE "Delivered"
          /\ UNCHANGED <<kind,day,original,saved,phase,attempts,posted>>

\* A wrong indexed record can agree on every field other than the
\* destination subaccount. The receipt of the actual debit can reach
\* accounting through the initial, retry or history path. On a trap
\* the original ticket remains pending. Confirmation is idempotent.
Observe(path) ==
    /\ phase \in {"Sent","Unknown","Paid"}
    /\ (path # "Other" \/ saved=Merchant)
    /\ (path="Other" \/ Len(History)=1)
    /\ LET observed == IF path="Other" THEN Ticket(Alternative) ELSE History[1]
           exact == observed=Ticket(saved)
           accepts == exact \/ (Fault="Blind" /\ observed.arg.to.owner=saved.owner)
           commit == accepts /\ (phase # "Paid" \/ Fault="Twice")
       IN \E returns \in BOOLEAN :
           /\ phase'=IC!Commit(phase,"Paid",returns,commit)
           /\ posted'=IC!Commit(posted,posted+Gross,returns,commit)
           /\ event'=IF ~accepts THEN "ProofDenied" ELSE IF ~exact THEN "WrongProof"
                     ELSE IF ~returns THEN "Trap" ELSE IF phase="Paid" THEN "LateReply"
                     ELSE IF path="History" THEN "Recovered" ELSE "Replied"
           /\ UNCHANGED <<kind,day,original,saved,attempts,ledger,mints>>

Next ==
    \/ (\E c \in {"owner","key"}, a \in Inputs : Choose(c,a))
    \/ Tick \/ Replace \/ Send \/ Miss \/ Retry \/ (\E n \in 1..2 : Deliver(n))
    \/ (\E p \in {"Reply","History","Other"} : Observe(p))
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

PayoutAccountSafe ==
    /\ event \notin {"KeyPaid","WrongProof"}
    /\ saved=original
    /\ (phase="Idle" => saved=Omitted /\ attempts=0 /\ posted=0 /\ Len(History)=0)
    /\ (phase # "Idle" => saved \in Destinations)
    /\ (attempts>0 => Due)
    /\ (phase="Paid" => Len(History)=1)
    /\ posted = (IF phase="Paid" THEN Gross ELSE 0)
    /\ Len(History)<=1
    /\ (Len(History)=1 => History[1]=Ticket(original))
    /\ (kind="Stake" =>
         /\ Len(mints)=0
         /\ ledger.balances[L!Key(Vault)]=8-Gross*Len(History)
         /\ \A a \in Destinations : ledger.balances[L!Key(a)] =
               IF a=original THEN (Gross-1)*Len(History) ELSE 0)
    /\ (kind="Maturity" => ledger=L!Start(Opening))

NeverDefault == ~(phase="Paid" /\ kind="Stake" /\ original=Default)
NeverOwnSub == ~(phase="Paid" /\ kind="Stake" /\ original=A("owner",1))
NeverMerchant == ~(phase="Paid" /\ kind="Stake" /\ original=Merchant /\ attempts=2 /\ event="Recovered")
NeverWaiting == ~(kind="Maturity" /\ day=6 /\ original=Merchant /\ event="RetargetDenied")
NeverMint == ~(kind="Maturity" /\ original=Merchant /\ phase="Paid" /\ attempts=2 /\ event="LateReply")
NeverLate == ~(kind="Stake" /\ original=Merchant /\ phase="Paid" /\ attempts=2 /\ event="LateSend")
NeverMismatch == ~(event="ProofDenied" /\ Len(History)=0 /\ phase="Unknown")
NeverKey == event # "KeyDenied"
NeverAlias == event # "AliasDenied"
NeverVault == event # "VaultDenied"
NeverLedgerStake == ~(kind="Stake" /\ event="IcpDenied")
NeverLedgerMaturity == ~(kind="Maturity" /\ event="CivDenied")
NeverRole == event # "RoleDenied"
NeverMalformed == event # "MalformedDenied"
=============================================================================
