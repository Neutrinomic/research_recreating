# Receiver credits across a registered KEEP

[Collector.tla](Collector.tla) models J19 and J21 on one registered C14 pool, one V7 registry and a V5 receiver. The pool remains fenced through installation and verification of the new C15 pin. This is a finite design check, independent of the installed scenario.

## What is counted

Binding the receiver allocates an account even if its balance and its request count are both zero. An accepted position transfer can do the same for its beneficiary. The reviewer takes the union of operation owners, confirmed receiver and transfer beneficiaries. An approval alone does not allocate an account. No participant counts twice. A test substitutes an unrelated observer for one actual owner, receives a refusal and resubmits the correct identities.

The model assumes trusted identities from the original history, an immutable receiver if configured and complete evidence for active or settled requests and accepted transfers. The model's set of actual accounts is a reference for the test. The on-chain user count alone cannot identify its members. No rebinding, capacity exhaustion, stale ledger fee or concurrent change of owner occurs during verification.

## From credit to payout

Ten starting histories and five conditional reply outcomes yield 31 initial states. At most one eligible pair of counters is discharged, before or after KEEP. A short complete local prefix supports reconstruction of the pre-upgrade credit. Replay restores the gross pair without paying or crediting it again. A repeated trigger can interleave with submission, an ambiguous response, proof and observation of the paid operation. There is no fresh accrual during retries.

- The first side is zero or 11 atoms. A full withdrawal reserves 11. One accepted transfer with a fee of two delivers nine. The receiver can report nine only after the pool records a receipt.
- The second side is zero, one or two atoms. Dust at or below the fee stays available. A credit alone consumes no owner request.
- An unknown reply may hide a successful transfer or no effect. Until exact evidence is available, the pool keeps the gross reserve. The conservation check counts a proven debit once. It never adds an uncertain ledger effect to an outstanding reserve as if both were separate funds.

The model abstracts fee realization, scheduler timing, registry identity and evidence verification. It assumes the configured canisters and ledger are trusted and that a valid payment proof can only refer to the committed request. [The safety plan](verification.toml) checks 526 distinct states, 15 witnesses and 20 faults. The faults cover incomplete or duplicated owners, an equal-count substitution, lost or replayed credits, stale registration, premature reserve release, repeated submission, wrong public or payout amounts and spent dust.

## Progress assumptions

[Fair.cfg](Fair.cfg) adds weak fairness of a non-stuttering step. In this finite acyclic workflow, the selected outcome and a single retry eventually reach the final observation. That observation can show an unresolved reserve. It does not imply eventual payment or a time bound. [Unfair.cfg](Unfair.cfg) removes this assumption only while the receiver waits to wake. TLC finds the registered pool can remain ready indefinitely. The tests do not establish scheduler or ledger liveness on deployed infrastructure.

## Run locally

Review the proof commands and [checker](../models.py). Use RSX CLI 0.1.5, Java 21, TLC 1.7.4 and Python 3.11 or later. Set TLC_JAR to the absolute path of the retained jar. From the collector15 directory run

```sh
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR"
out=$(mktemp -d)
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$out/design"
python3 -I -B models.py --report "$out/design"
```

[The retained run](../target/design/report.json) records the safety checks. Running the checker without a report verifies that copy. The checker reruns both temporal configurations in a fresh temporary directory. A missing wake must produce a temporal counterexample specifically at the ready state.
