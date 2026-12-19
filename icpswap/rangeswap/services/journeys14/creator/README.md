# J15 and J16 on the C14 pool and V5 registry

[The retained results](evidence.json) cover 29 Node tests and four fresh
PocketIC installations. Each installation uses the unseeded C14 Wasm,
ordinary V5 approval and queueing, two local ICRC fixtures, and the unchanged
[guarded creator client](../../creator/pricing/client.mjs). No live accounts,
durable wallet database or remote query authentication are exercised.

| Installed case | Checks |
|---|---|
| Activation and independent repeat | Both ledgers report eight decimals. The 8/6 display at 25 is refused for staged and allowance funding. The corrected reversed price of 0.25 at 8/8 gives the same signed Q96. The test checks both scale changes after review and insertion, recovery during a decimal read outage, exact ICRC-21 consent bytes, V5 activation, pool identity, restricted starting mode and permission to add liquidity. Both installations produced identical reports. |
| Overlapping prompts | A real issuance refusal arrives after a new wallet prompt. The request ID becomes reusable. The accepted issuance reply also arrives late and its journal entry survives. Reconnection finds the right by ID and the owner returns it before withdrawing. |
| [Identity and return](identity.mjs) | The connected owner changes during the last decimal read. The prompt expires without sending. A fresh session buys at three atoms. Governance increases the price to five and disables creation. The outdated return review fails and a fresh ICRC-21 preview shows a three-atom credit. After the test drops the successful return reply, another session verifies the original receipt and rejects a second return. An explicit withdrawal refusal restores eight atoms. A fresh request pays six net once at block 5. |

The wallet tests simulate delayed delivery, dropped replies and display
faults at the client boundary. Their journals are in memory. The two
activation runs each publish a pool. The other cases return an unused
right and leave their candidate unactivated.

The [separate creator recovery runs](../../creator/recovery/README.md) use a durable SQLite journal and published ledger modules for the creation wallet. They include actual archived payments and two owners using the same request number.

## Reproduce in this workspace

Run from this directory. The default check reads the retained reports under
`target/current/` and performs no installations.

```sh
python3 -I -B verify.py | cmp - evidence.json
```

For a fresh local campaign, keep the installed Node dependencies, PocketIC,
RSX CLI, prior pricing report, and pinned release directories in place.
Prepare the copies and inspect the differences before running. The two
`diff` commands should report differences.

```sh
python3 -I -B verify.py --prepare
diff -u ../../creator/pricing/scenario.mjs target/inputs/scenario.mjs
diff -u ../../creator/pricing/overlap.mjs target/inputs/overlap.mjs
python3 -I -B verify.py --run fresh | cmp - evidence.json
python3 -I -B verify.py fresh | cmp - evidence.json
```

Choose an unused label in place of `fresh`. The [verifier](verify.py)
checks the prior pricing proof's input hashes and the unchanged clients,
fixtures, dependencies and test names. It reconstructs both copied scenarios
byte for byte with substitutions limited to import paths, artifact locations,
release hashes, comments and log labels. It checks each new release manifest,
Wasm and generated Wire file, the local tool binaries, every scenario hash,
the installed registry hash and all four RSX reports. The evidence omits
Node test durations and run-specific log paths. The original finite design
checks remain the [pricing suite's](../../creator/pricing/README.md) evidence.
