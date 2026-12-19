---- MODULE GrantSafety ----
EXTENDS WorkflowOperations
G == INSTANCE GrantOps

GrantOnce ==
    /\ G!Safe(owner)
    /\ PhysicalCalls = 0 /\ LogicalCalls = 0 /\ PendingAddresses = 0
    /\ ChildBindings = 0

\* Use --compose 2 --interleave. The witnesses distinguish a repeated
\* claimant, different claimants, refusal, blocked result and deposit race.
BothAccepted == owner.accepted = Executions /\ (\A e \in Executions : Phase(e) = "Succeeded")
NeverShared == ~(BothAccepted /\ owner.caller[1] = owner.caller[2] /\ Len(owner.chain.history) = 1)
NeverSeparate == ~(BothAccepted /\ owner.caller[1] # owner.caller[2] /\ Len(owner.chain.history) = 2)
NeverRefused == ~(event = "Refuse" /\ Len(owner.chain.history) = 0)
NeverBlocked == ~(event = "StorageLimit" /\ Phase(execution) = "Blocked"
                  /\ owner.chain.memory.venue[owner.caller[execution]].origin = "Grant")
NeverReserved == ~(event = "Refuse" /\ Phase(execution) = "Failed"
                   /\ owner.chain.memory.venue[owner.caller[execution]].origin = "Deposit")
====
