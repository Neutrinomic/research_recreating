---- MODULE SettlementSafety ----
EXTENDS WorkflowOperations
S == INSTANCE SettlementOps

SettlementOnce ==
    /\ S!Safe(owner)
    /\ LogicalCalls = 0 /\ PhysicalCalls = 0 /\ PendingAddresses = 0
    /\ ChildBindings = 0

\* Run with --compose 2 --interleave. Each witness must be reachable.
BothAccepted == owner.accepted = Executions /\ (\A e \in Executions : Phase(e) = "Succeeded")
NeverBoth == ~(BothAccepted /\ FS!Cardinality(S!Posted(owner)) = 2)
NeverReplay == ~(BothAccepted /\ owner.inputs[1] = owner.inputs[2]
                 /\ owner.inputs[1].block = 0 /\ FS!Cardinality(S!Posted(owner)) = 1)
NeverCollision ==
    ~(event = "Refuse" /\ Phase(execution) = "Failed"
      /\ owner.inputs[1].who # owner.inputs[2].who
      /\ owner.inputs[1].block = owner.inputs[2].block
      /\ FS!Cardinality(S!Posted(owner)) = 1)
NeverRecovered ==
    ~(\E i, j \in DOMAIN owner.chain.history :
        /\ i < j /\ owner.chain.history[i] = S!Unknown(2)
        /\ j \in S!Posted(owner) /\ owner.chain.history[j].who = 2)
NeverBlocked ==
    ~(event = "StorageLimit" /\ Phase(execution) = "Blocked"
      /\ (\E i \in S!Posted(owner) : owner.chain.history[i] = S!Post(owner.inputs[execution])))
NeverRolledBack == ~(event = "Trap" /\ Observation.name = "Post" /\ S!Posted(owner) = {})
====
