# KEEP with an open order and unsettled withdrawals

[This scenario](upgrade.mjs) exercises two different upgrade outcomes on
fresh PocketIC instances. Both run the same exchange Wasm before and after
the attempted upgrade. They use [the pinned local ICRC fixtures](ledgers.mjs)
and synthetic balances. Only the exchange is upgraded. The ledger canisters
and archive keep their identities and histories.

## Run both checks

Use the [local ledger test setup](ICRC.md) from `exchange/`. Use CDK RSX
0.1.5, Node.js 24, PocketIC Server 16.1.0, `didc` and the installed test
dependencies. On this Nix host, set `POCKET_IC_LIBRARY_PATH` to
`/run/current-system/sw/lib`. Set `manifest` to a completed local build.

```bash
set -euo pipefail
export POCKET_IC_BIN="$(command -v pocket-ic)"
manifest=artifacts/markets/exchange.manifest.json
mkdir -p target
reports=$(mktemp -d "$PWD/target/keep-ledgers.XXXXXXXX")
cdk-rsx upgrade preflight --baseline "$manifest" --candidate "$manifest"
cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
  --scenario test/upgrade.mjs --output "$reports/keep.json"
cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
  --scenario test/upgrade.mjs --output "$reports/rollback.json" \
  --expect-rejection 'Takt shutdown requires drained physical and logical work'
printf 'Reports in %s\n' "$reports"
```

Check for `status: PASS` and a verified stage in both reports. The rollback
stage must also identify the expected shutdown trap and show
`stableUnchanged: true`.

## Successful KEEP

Alice holds 100.10 ckUSDC against a bid for one ckBTC. She has a separate
prepared 20 ckUSDC withdrawal plus its 0.001 fee. Bo uses the same request
key for a ckSOL withdrawal. A deliberately stopped local ledger causes a
transport failure. The exchange retains his lock. A separate direct ckSOL
deposit sits in the ledger's archive awaiting a claim. Its amount exactly
explains the surplus in that ledger's reserve audit.

The controller pauses trading and SDK dispatch separately. After KEEP,
the old and new clients must read identical private orders, transfer
receipts and wallets. SDK calls work again without a manual resume. The
trading pause still blocks new risk. Alice can cancel her bid without
touching her withdrawal lock. The prepared payout and Bo's dated retry
each reach one ledger block. The test checks the block fields and the
recipient balance, then repeats the request to detect a duplicate payout.

A foreign claim on the archived deposit fails. Bo's claim clears the
surplus once. The test then reopens trading, submits a new ICRC-2 pull
for one ckETH plus one native atom, waits for its Takt posting and checks
all five reserve totals against the independent ledgers.

## Rejected KEEP and recovery

The second run pauses SDK dispatch after an additional withdrawal leaves
the exchange. The ledger has already paid Alice, and the exchange has
admitted the receipt. Both physical callback counters reach zero while
the Takt posting remains queued. The test requires the exchange to reject
KEEP at this point. It also checks that the original image retained the
queued debit and the other users' state.

After manual SDK resume, Takt must post the **existing** ledger block.
The test checks the unchanged creation time, attempt count, key, amount
and fee. The ledger block count must remain unchanged after a repeated
execution. The trading pause and independent withdrawal locks survive.

These executions cover the selected local message order and the same
prepared image. They do not establish cross-version compatibility, behavior
after a ledger's retry window, or safety of real funds.
