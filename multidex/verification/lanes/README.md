# Isolating unresolved payment slots

[The scheduler](../../exchange/proof/scheduler/ExchangeScheduler.tla) separates a live callback from its unresolved payment. [Lanes](Lanes.tla) checks admission to the unresolved set. A stopped peer can leave the payment pending after its physical permit has returned.

The [exchange reducer](../../exchange/src/engine.rs) counts dispatched and uncertain instructions together, across pulls and withdrawals. A fresh request must leave at most eight unresolved globally, seven per ledger and six per owner. A fresh pull also requires fewer than six unresolved globally before dispatch. Declining a fresh send preserves the prepared instruction and its attempt count. An eligible retry changes the existing instruction without acquiring another logical slot. The physical call permit and other checks still apply.

## Customer case

With six unresolved Alice pulls on ckUSDC, Alice cannot dispatch a seventh payment on ckBTC. Bo can still use one ckUSDC withdrawal slot. At that point a second Bo withdrawal on ckUSDC must wait, while Bo can withdraw ckBTC. If ckBTC also stalls, the two ledgers together can reach eight unresolved payments. The ninth is refused. When the original six pulls include a retry, settling one frees a slot for another ckUSDC exit.

[The pressure scenario](../pressure.mjs) checks the healthy ckBTC payout while ckUSDC is stopped. It then stops both peers, reaches seven plus one pending instructions, restarts them and checks ledger blocks, external balances, approvals, fees, internal holds and reserve totals. The [native tests](../../exchange/src/engine/tests.rs) also exercise eight existing obligations from a prior release on the same ledger and owner. All eight can reuse their existing slots. New admission remains constrained.

## Reproduce

From the exchange directory, using the project's pinned CLI and TLC jar, choose a fresh output directory.

~~~sh
out=$(mktemp -d)
model=../verification/lanes/Lanes.tla
jar="$PWD/../multidex/target/tools/tla2tools.jar"
cdk-rsx model check --target ic --model "$model" --tlc-jar "$jar" --out-dir "$out/ok" \
  --witness NeverOwnerBlocked --witness NeverHealthyExit --witness NeverFullRetry --witness NeverDrain
for fault in owner asset pull total retry; do
  if cdk-rsx model check --target ic --model "$model" --tlc-jar "$jar" \
    --config "../verification/lanes/$fault.cfg" --out-dir "$out/$fault"
  then
    exit 1
  fi
  grep -F 'Invariant Isolation is violated' "$out/$fault/Safety.log" || exit 1
done
cargo test --locked --lib engine::tests
node --check ../verification/pressure.mjs
~~~

The bounded IC run checked 203 distinct states. Four witnesses show owner refusal, another ledger's available exit, a retry at global capacity and a freed slot filled again. Dropping each of the four admission limits or treating retry as new work violated the invariant.

The model starts with five equivalent unresolved pulls. It covers two owners, two ledgers, twelve fixed request identities, a single retry and one settlement. Each admission is an IC commit. Resource accounting, callback ordering, valid financial evidence and physical permits are separate checks. An owner means one principal. Multiple principals and multiple unavailable ledgers can still fill the pool. The limits alone give no eventual service guarantee.
