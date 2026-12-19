# Trader and owner receipts on build 14

An unseeded pool on the local V5 registry matched the [build 13 example](../../journeys13/trader.json) on both fresh installations. [Saved evidence](evidence.json) includes checks that the two wallet views agree during and after a missed reply. It uses a fault-injecting local ICRC fixture. No funds or external wallets were involved.

1. The registry installed build 14 from chunks. The two tokens shared a symbol. The wallet confirmed ledger identities and rejected a different fee spacing or signer.
2. The maker supplied 2,996 atoms through an approval and minted a single-sided position. The trader staged a transfer. After reconnect, the wallet found it and credited 4,000 without repeating the transfer.
3. Full execution was unavailable. The trader accepted a partial fill of 3,015 including 10 in swap fees, kept 985 available and received 2,995 in pool credit.
4. The owner withdrew the 2,995 to a non-default subaccount. The ledger delivered 2,993 after fees, then lost the reply. Both clients showed 2,995 reserved and zero spendable on that side. The pool refused a second debit, another signer's reconciliation and a wrong block.
5. The correct block 7 closed transaction 5. The old owner activity cursor expired. A fresh page contained the receipt and no next action. Repeating the original submission preserved the ledger balance and completion count.

## Local checks

Use the [prepared workspace](../../../README.md#run-the-local-pool) with the pinned CLI, PocketIC, installed dependencies and retained paths. Review the [generator](scenario.py), [scenario](registered.mjs), [input list](inputs.sha256) and [verifier](verify.py). From `rangeswap/services/journeys14`, check the two saved runs and six deliberately changed records.

```sh
set -euo pipefail
cd trader
sha256sum --quiet -c inputs.sha256
python3 -I -B scenario.py | cmp - registered.mjs
python3 -I -B verify.py | cmp - evidence.json
```

For an independent fresh run from `rangeswap/services/journeys14`, use a separate directory. A missing receipt on another ledger may require further evidence indefinitely.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
cd trader
sha256sum --quiet -c inputs.sha256
python3 -I -B scenario.py | cmp - registered.mjs
dir=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx test --artifact ../../../target/reg14-strict/final/build/registry.manifest.json \
  --pocket-ic "$POCKET_IC_BIN" --scenario registered.mjs --output "$dir/report.json" > "$dir/run.log" 2>&1
python3 -I -B verify.py "$dir" | cmp - evidence.json
echo "Checked $dir"
```

## Automatic refunds around the transfer fee

The [six installed cases](threshold.json) cover two independent sets of three unseeded pools. Each uses the [same setup](threshold.mjs) as the direct trade, switches to an allowance-funded swap and spends 3,015. The input fee is 3. The output fee is 2. Numbers below are atoms.

| Unused input | Available in pool | Reserved for refund | Refund delivered to wallet | Total input in wallet after the later withdrawal |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 2 | 0 | 0 | 9 |
| 3 | 3 | 0 | 0 | 10 |
| 4 | 0 | 4 | 1 | 8 |

The ledger accepted the pull and lost its reply. The test raised both fixture fees while the owner sought the exact funding block. Once the trade completed, each payment large enough to send was held for the agreed fee. The ledger balances confirmed no payment had arrived. The owner could spend neither the 2,995 promised output nor the four-unit refund. Retrying under the changed fees failed.

After the fees returned to their original values, the owner resumed delivery. The output ledger paid 2,993 but lost the reply. A wrong block kept the 2,995 reserved. The trader deposited 10 more input atoms and withdrew the entire available input balance, including any dust, while the other token stayed reserved. The final column includes this withdrawal less its fee of 3 plus any earlier refund. Dust incurred no separate transfer fee and had no block. Confirming output block 7 and replaying the swap produced no extra transfers.

The first exploratory run tried to observe an unsent transfer by polling after each simulator round. The ledger could already have paid by the first visible fill. The retained cases use an explicit fee refusal so the pre-payment balances are observable. The [pool decision](../../../src/book/mod.rs) determines whether a payment is dust or reserved. These checks cover balances before successful payment and after reconciliation. They cannot observe every internal scheduling transition.

[The verifier](threshold.py) checks the imported driver as well as each small wrapper, report and log. To repeat from `rangeswap/services/journeys14` with the pinned tools, inspect the scripts first. The last line adds the new run to the checks and compares the recorded summary.

```sh
set -euo pipefail
cd trader
export CARGO_NET_OFFLINE=true npm_config_offline=true
python3 -I -B threshold.py | cmp - threshold.json
sha256sum --quiet -c inputs.sha256
dir=$(mktemp -d "$PWD/target/boundary-XXXXXXXX")
echo "$dir"
for name in below equal above; do
  cdk-rsx test --artifact ../../../target/reg14-strict/final/build/registry.manifest.json \
      --pocket-ic "$POCKET_IC_BIN" --scenario "$name.mjs" --output "$dir/$name.json" > "$dir/$name.log" 2>&1 || { tail -n 26 "$dir/$name.log"; exit 1; }
  grep '^THRESHOLD14 ' "$dir/$name.log"
done
python3 -I -B threshold.py "$dir" | cmp - threshold.json
```

## What the balance proof establishes

[Balance.smt2](Balance.smt2) models one ordinary swap leg, either output or refund. The [runner](proof.py) uses the [installed observations](threshold.json) as inputs to two copies of that rule. The input copy takes a deposit and a gross debit while the output copy retains an unresolved payment. It checks the wallet net after the later withdrawal separately from the gross debit. The [21 solver results](proof.json) include ten general obligations, two reachable examples, three deliberately broken balance rules and six comparisons with the three cases above.

For any nonnegative gross and signed fee, the model starts with either a reservation or available credit. Induction over its events preserves the account split, transfer count and treatment of the agreed fee. A ledger transfer with a lost reply has already moved physical funds, while the liability remains unavailable to the owner. The conservation calculation counts this transfer once. The fourth definitive fee refusal returns the gross to available credit. Confirming an unrelated deposit or spending available credit cannot discharge the unresolved obligation.

The final six checks alternate between finding a history with the measured balances and asking whether the same inputs and events could yield different balances. The first is satisfiable in each case and the second is unsatisfiable. Charging the whole refund as a fee, crediting a reservation immediately and releasing on timeout all violate the invariant.

The model assumes atomic account updates, independent assets, unbounded integer arithmetic and honest evidence matching the transfer. It abstracts the AMM, funding, ledger authentication, dispatcher, controller permissions, quotas, renewals and time to resolution. It gives no general proof that compiled code refines these rules. See the [earlier single-payment and shared-vault proofs](../../../ARITHMETIC.md) for complementary checks.

From this directory with the pinned Z3 4.15.4 executable and an inspected runner, run the following.

```sh
set -euo pipefail
python3 -I -B threshold.py | cmp - threshold.json
python3 -I -B proof.py | cmp - proof.json
```
