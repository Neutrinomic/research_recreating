# J9–J16 headless wallet replay

The [receipt](evidence.json) covers 37 Node tests and nine fresh PocketIC
scenarios with the existing [liquidity](../../liquidity-client/README.md)
and [creator](../../creator/README.md) clients. The runner verifies both
manifests locally and checks these Wasm SHA-256 values.

| Image | SHA-256 |
| --- | --- |
| Unseeded pool, candidate13 | `b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711` |
| Registry V4, reg13-strict/final/build | `c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4` |
| Local ledger fixture | `cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b` |

## Reproduce locally

Use the reviewed checkout at its original path with both artifact trees,
Node 24.22.3, cdk-rsx 0.1.5, PocketIC and the locked dependencies already
installed in `test`, `services/registry/test`, `services/creator` and
`services/liquidity-client`. Review [run.mjs](run.mjs) and
[handoff.mjs](handoff.mjs) before running from the workspace root.

```sh
cd rangeswap/services/journeys13/wallet
export PATH=/run/current-system/sw/bin:$PATH
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
node run.mjs replay
cmp evidence.json target/replay/evidence.json
```

Give each run a fresh lowercase name. Full reports, logs and test journals
stay under `target/<name>`. The runner checks [input hashes](inputs.json),
copies the fixtures, and updates historical image references and pins in
those copies. The creator pin list also uses the current registry test
helper. Client code and business assertions stay unchanged. The
`installed` entries identify the exact scenario scripts. Receipt generation
requires every test and all image checks to pass.

## Results

- **Handoff.** After a lost activation reply the winning creator resumed,
  staged token 0, approved token 1 and minted position 1 without opening the
  pool. Restricted mode stayed at 1. Liquidity was 973636 with debits of
  2825 and 12000 atoms. The test checked ledger balances, excess and fees.
  A funded second wallet could not start a deposit.
- **Funding, positions and replacement.** The owner recovered lost replies
  across two tabs and a restart, repriced within a signed floor, increased
  and reduced liquidity, collected fees, approved and transferred a position,
  and placed and cancelled an order. The replacement case checked automatic
  execution and recovered a payout by block on creation 10 after creation
  15 took over the pair. The owner closed the old range before minting on
  the new pool. Each creation had its own position 1.
- **Creator, authorization and consent.** Staged and approved funding,
  repricing, competing creators and original-price passcode returns ran
  through the registry. The wallet compared both ICRC-21 displays and
  exact Wire bytes for 12 submissions across six methods. Private previews
  denied anonymous and foreign callers. Preview attempts left state unchanged.
- **Indexed and recovery.** The growth client checked 261 receipts, high
  request IDs and activation. The registry exit client recovered one net
  payment after four ordinary and sixteen protected refusals and two lost
  replies. The recovery case exercises the registry and ledger only.

## Limits

The historical creator example provides 8 and 6 display decimals to the
creator client. **Both fixture ledgers actually report 8 decimals.**
The signed price is 4 token 1 atoms per token 0 atom. In reversed display
order that means 25 with the illustrative scales and 0.25 with the actual
scales. The LP client rejected the first scale before funding. The handoff
then used 8 and 8 with a 0.248–0.252 range. The creator client relies on its
caller for decimal metadata. The creation payload signs the initial price
while candidate selection still depends on registry policy.

These are local tests with simulated principals, injected ledger faults and
test journals. They do not establish production signing, cross-device
journal durability, live ledger compatibility or eventual settlement.
Funding and mint are separate commits. Unknown outcomes can require
independent receipts. The original creator client still uses its legacy
128-admission assumption. The indexed and exit cases exercise the separate
growth and recovery clients.
