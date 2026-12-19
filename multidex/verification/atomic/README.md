# T-08 cross-swap rollback and retry

[Atomic.tla](Atomic.tla) checks the [exact cross-swap](../../MULTIDEX.md#atomic-cross-swap) using the IC target of CDK RSX 0.1.5. The local scenario is a customer selling 2 ckSOL at 100.10 ckUSDC each and buying 2 ICP. Alice has 25 ckUSDC, including 20.02 held by a separate resting bid. Bo provides both opposing orders. These are valueless local assets.

The sale supplies exactly 199.9998 after fees. At 100 per ICP the purchase requires 200.20. Both swap tickets must close unfilled, even though Alice has another 4.98 free. At 99.90 the whole purchase fits exactly. One ICP of available depth or an empty book also kills both legs. A terminal refusal records the two linked tickets together. A trap leaves no tickets.

| Successful trade | Before | After |
|---|---:|---:|
| Alice free / held ckUSDC | 4.98 / 20.02 | 4.98 / 20.02 |
| Bo free / held ckUSDC | 49.5998 / 200.4002 | 249.40 / 0 |
| Alice ckSOL / ICP | 2 / 0 | 0 / 2 |
| Bo ckSOL / ICP including holds | 0 / 2 | 2 / 0 |
| Vault / treasury ckUSDC | 0 / 0 | 0.30 / 0.30 |

## What survives a trap

The [route planner](../../exchange/src/spot/route.rs) credits the taker and applies the first maker fill in a private projection. The first fault interrupts this work before the second maker settles. The second fault occurs after [Rechain dispatch](../../exchange/src/venue/mod.rs) and before a successful IC return. The model applies `ICRules!Commit` at each boundary. No external transfer belongs to this synchronous turn.

`AtomicSafety` requires the entire state to match a separate table of expected results, including the fee pools, both holds, fill order, linked terms, revision and original journal action. It checks each asset separately, applies the Rechain frame rule and replays all committed actions from the starting book. Reserve movement stays fixed. Where a maker cutoff is armed, only a new committed action renews it. ICIngress distinguishes a rejected turn from a committed ingress whose reply is subsequently forgotten. A retry uses a fresh envelope and the same business keys.

The `NeverProbe` witness follows [the installed test](../route-trap.mjs) with the maker cutoff disarmed. The [temporary probe](../route/probe.py) supplies both fault points in a separate local image.

| Step | Required outcome |
|---|---|
| 43/44, interrupted after the projected sale | The committed image stays unchanged. |
| 45/46, interrupted after dispatch | No journal entry, debit, fee or fill survives. |
| KEEP restart | The candidate recovers the original funded book. |
| 45/46, same request | One record commits both fills and 600,000 fee atoms. |
| 45/46, same request again | Success without another state change. |
| 45/46, one ICP atom less | Conflict, with the original terms intact. |

Other paths cover journal admission refusal, an over-budget turn, forgotten replies, changed partner keys and retry at exact order expiry. A prior receipt takes precedence over expiry. A request with no receipt at expiry cannot execute.

## Reproduce locally

From the workspace root with the pinned CLI, Java and TLA+ tools 1.7.4 available, run the following command. The runner defaults to `multidex/target/tools/tla2tools.jar` and also accepts `TLC_JAR`.

```sh
out=$(mktemp -d)
python3 -B verification/atomic/check.py "$out/atomic" --check
```

The [reviewed summary](summary.json) records 87 distinct states, 17 reached witnesses and 14 detected faults. The [runner](check.py) checks loaded SDK inputs, source and configuration digests, the empty safety queue, expected action sequences, witness failures and the invariant refuted by each control. The controls include using existing quote cash, settling one leg, moving a hold, misallocating a fee, leaking a trapped owner write or journal entry, accepting a changed payload and losing records on restart.

This is a finite design check. Five initial books, one taker, one counterparty and a single new swap record bound the search. Time is abstract. The model assumes funded, eligible orders, no competing expiry sweep, fixed fee rules and an intact KEEP image. The reserve owner represents the three involved assets. Calls, busy results and the instruction budget are abstract choices. The [integer checks](../route/README.md) cover wider slice arithmetic. The installed rehearsal checks a specific execution history. General correspondence to compiled code, upgrades with damaged state and progress during outages remain unresolved.
