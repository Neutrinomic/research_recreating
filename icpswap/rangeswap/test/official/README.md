# Two DFINITY ledgers and an archive

Run the [installed scenario](scenario.mjs) from the RangeSwap application directory. It uses the two published, ordinary ICRC ledger modules from DFINITY [2026-03-09](https://github.com/dfinity/ic/releases/tag/ledger-suite-icrc-2026-03-09) and [2026-02-02](https://github.com/dfinity/ic/releases/tag/ledger-suite-icrc-2026-02-02). See the [IC ledger guide](https://docs.internetcomputer.org/guides/digital-assets/ledgers/) for the artifact format.

## Get the exact inputs

The following shell commands download six files. They execute no downloaded scripts. The [release pins](release.mjs) use GitHub's SHA-256 metadata for each ledger, the shared Candid interface and each release's checksum file. Verification checks both the saved digests and the corresponding published checksums. The scenario also checks the installed module hashes of both ledgers and the archive created by the March ledger.

```sh
set -eu
mkdir -p target/official
for tag in 2026-03-09 2026-02-02; do
  for asset in SHA256SUMS ledger.did ic-icrc1-ledger.wasm.gz; do
    curl --proto '=https' --proto-redir '=https' --fail --location --max-time 60 \
      --max-filesize 2097152 --retry 2 \
      "https://github.com/dfinity/ic/releases/download/ledger-suite-icrc-$tag/$asset" \
      --output "target/official/$tag-$asset"
  done
done
node --input-type=module <<'JS'
import {releases, verified} from './test/official/release.mjs';
for (const item of releases) {
  await verified(item);
  console.log(item.tag, item.ledger);
}
JS
```

## Run locally

Use Node 24, the installed test dependencies from `test/package-lock.json`, CDK RSX 0.1.5 and PocketIC 16.1.0. Install test dependencies with `npm ci --ignore-scripts --prefix test` before going offline. Supply a fresh pool image built from the current application, with the receipt verification endpoints. Change the artifact and report paths as needed.

```sh
export POCKET_IC_BIN="$(command -v pocket-ic)"
cdk-rsx test --artifact target/expanded2/rangeswap.manifest.json \
  --scenario test/official/scenario.mjs --output target/official/run.json
```

The test uses the local PocketIC API only. Both ledgers start with 2,996 atoms in the pool and 10,000 in the user's default account. Transfer fees are 2 and 3 atoms. The constructor uses a Candid subtype shared by both releases. The ledger methods use the standard ICRC subset of the existing [client](../../peers/ledger/idl.mjs). No fixture controls, test mint calls or custom transfer lookup are needed.

## Expected observations

- A top-up creates no pool credit. A second owner cannot sweep the sender's staged funds. Depositing 100 staged atoms credits 98. Pulling 100 under an allowance of 102 credits 100. A withdrawal of the combined amount pays 196 to an explicit subaccount.
- A partial swap spends 3,015 of 4,000. The wallet receives 2,992 output atoms and a 983-atom refund. A replay has no further effect. A conflicting request number fails. A revoked grant cannot fund a deposit.
- The March ledger archives five blocks at a time once six are local. The pool verifies historical transfers before and after the move. Both ledgers encode transfers using the transaction's `op` and optional `spender` without `btype`. The client independently checks the callback, block ID and transfer fields.
- Stopping the local ledger during a second withdrawal creates an uncertain outcome. After restart the older archived withdrawal has the same owner, destination, amount and fee. The pool accepts its index for the original operation only. The second 198 stays reserved. No retry or release follows from a missing or unrelated block.
- The final logs contain 14 and 3 blocks. The test checks physical wallet, staging, vault and destination balances, burned fees, total supply and pool liabilities individually.

The run trusts the configured ledger and its archive callbacks. It does not validate ledger certificates, establish archive retention guarantees, or demonstrate that all uncertain transfers eventually settle. The deliberately interrupted withdrawal ends with its full amount held. The local PocketIC run makes no live transactions.
