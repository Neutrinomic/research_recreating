# Creator wallet and pool launch

For new sessions use the [creator wallet with decimal and prompt checks](pricing/README.md). The client described below accepts display decimals from the application. An interrupted confirmation can also leave an unsent request in its journal. Preserve existing receipts and review the current registry state on reconnect.

This headless client covers [J15 and J16](../../../SPEC.md). It uses the registry’s private manager wallet, independent of pool trading credit. It sends a single registry update for each confirmed review. Ledger access is read-only. The wallet application handles any ICRC approval or transfer outside this client.

For V5, the [durable journal and receipt finder](recovery/README.md) implement the creator journal contract and search the standard manager ledger for a pending movement. Keep existing applications on their original journal until their requests are resolved or migrated. After the last ordinary refusal, use the [terminal withdrawal wallet](exit-recovery/README.md) with its separate journal and receipt sequence.

## Connect

Import `creatorClient` from [client.mjs](client.mjs). Construct one session per signed-in principal and pair. Pass the following options.

| Input | Meaning |
| --- | --- |
| `owner`, `registry`, `manager` | Authenticated principal, registry canister principal and manager ICRC ledger principal |
| `base`, `quote` | Display-order token records containing trusted `ledger` principals and integer `decimals` |
| `feePpm`, `quotePerBase` | Tier 500, 3000 or 10000 and positive decimal text giving quote tokens per base token |
| `poolHash` | Independently approved pool Wasm SHA-256 as 64 lower-case hex characters |
| `connected()`, `now()` | Current wallet principal and trusted IC nanoseconds as a BigInt |
| `registryCall(id, owner)`, `poolCall(id, owner)` | Factories for the exact generated Wire clients. Each returns an async function accepting method name and positional arguments. Bind the supplied peer and authenticated wallet identity. |
| `ledger(id, owner)` | Manager ledger reader exposing `icrc1_fee`, `icrc1_balance_of` and `icrc2_allowance` |
| `journal` | Durable, shared storage supporting atomic `insert(key, plan)`, `read(key)` and compare-and-delete `discard(key, plan)`. Insert returns false on conflict. Preserve exact BigInts and share the store between tabs and reconnects. |

The journal key contains registry, owner and request ID. The test uses an in-memory implementation across client reconnections. A wallet must supply persistent storage. Call `invalidate()` on every disconnect, identity or network change. Each review consumes the previous prompt. Only pass the original frozen object to `confirm` after showing it and receiving permission. New prompts and stale account or price data invalidate outstanding confirmations.

## Launch and exit

1. Call `inspect()` first. It returns the manager balance and launch settings, current matching candidate count, and any pool for the canonical key. Active pool details include generation, current mode, price, active liquidity and whether the caller can provide liquidity. An empty pool needs liquidity before trading. The creator can have special deposit permission in restricted mode.
2. Call `review({action:'fund', via:'pull', expires})` or choose `via:'stage'`. Expiry is an absolute IC timestamp at most one hour ahead. Before proposing funding, issuance or creation, the client validates the fee tier, oriented decimal price, both enabled tokens, launch switches, Wasm hash, matching candidate count, existing pool and command capacity. [Price math](../../test/wallet/prices.mjs) inverts reversed pairs and computes Q96 using exact integers.
3. For `ledger-required`, use the displayed target in the wallet and obtain a fresh review after the ledger action. A pull requires an allowance covering the net shortfall plus the transfer fee. The approval amount is the total allowance to set. Check the observed prior allowance, spender, default subaccount and expiry. Staging uses the registry principal and the owner-derived 32-byte subaccount. Transfer only the indicated shortfall after subtracting the staged balance. Each external fee is separate from the manager transfer fee. No ledger recommendation can be passed to `confirm`.
4. A `review` result shows the exact proposed registry command. After explicit approval, call `confirm(review)` and check its result. Funding credits the manager wallet. Separately review and confirm `{action:'issue', expires}`. Keep the issuance **request ID**. The client uses its private receipt to obtain the globally scoped ticket.
5. Review and confirm `{action:'create', issuance, expires}`. A completed activation is checked with `pool_by_creation` and the target's `metadata` and `pool_terms`. If a competing creator already published, inspect the existing pool and return the unused code. A racing creation can also return an `existing` receipt without consuming the code.
6. Review and confirm `{action:'return', issuance, expires}` to return a ready code, including after repricing or disablement. Confirm the original price and linked ticket. This credits the manager wallet only. For a separate withdrawal, review and confirm `{action:'withdraw', gross, expires}`. The user receives gross less the manager ledger fee. Once the registry reserves its remaining capacity for exits, return or settle all outstanding rights and pending operations before withdrawing the entire wallet. The registry permits two withdrawal attempts per owner in that reserve.

## Recovery

`resume(id)` reads the caller's receipt and wallet without submitting a transfer. For a `pending` receipt, review and confirm `{action:'reconcile', request:id}` to ask the registry to verify the evidence. Include `block` as a BigInt to use `reconcile_at` on a ledger movement. Block zero is valid. An activation uses the exact peer status without a block hint. Incorrect evidence leaves the operation pending.

After transport loss, an absent receipt with a saved submission remains `unknown`. Keep the journal and recheck the same ID. An absent receipt never authorizes a resend or a refund. Wallet balances alone do not prove payment. An unresolved, unrecorded submission can prevent further submissions at that ID and may require operator investigation. A peer refusal and a registry rejection are distinct. Inspect the wallet before requesting a fresh operation. Launch checks observe availability without reserving a candidate. Concurrent callers or governance changes may still prevent admission. The registry performs the final target and controller checks.

## Local verification

From this directory use Node 24, locked RSX CLI 0.1.5, the reviewed parent wallet and registry test dependencies, and the original artifacts pinned in [scenario.mjs](scenario.mjs). The [proof plan](proof/verification.toml) expects `TLC_JAR` and `POCKET_IC_BIN` to point to local binaries, plus `POCKET_IC_LIBRARY_PATH` when needed. Use a fresh output directory for each run.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$PWD/target/review-new"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$PWD/target/full-new"
```

The pinned registry is `target/registry/candidate8-pin` under the parent pool project. The installed scenario verifies the matching `target/candidate8` pool manifest, generated client, Wasm and local ledger fixture. [Evidence](evidence.json) identifies the tested inputs. The finite one-owner model abstracts readiness and private receipt authority. Installed scenarios cover ledger behavior and two competing creators on PocketIC. These tests do not establish production readiness, universal correspondence, live deployment safety or eventual external settlement.

### Unseeded candidate9 and registry main9

The separate [candidate9 verification plan](candidate9/proof/verification.toml) checks the unchanged creator client against the unseeded pool and the registry with ICRC-21 consent. The [pins](candidate9/pins.json) cover both manifests, prepared Wasm images, generated Wire clients, the ledger fixture, local helpers, models and the earlier scenario and evidence. Review those inputs before running the plan. From the creator directory, with the same dependencies as above, use fresh report directories.

```sh
cd candidate9
node verify.mjs
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$PWD/../target/main9-review-new"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$PWD/../target/main9-full-new"
```

The [installed scenario](candidate9/scenario.mjs) acts as a wallet. It encodes each review independently, checks both ICRC-21 displays and compares the previewed method and bytes to the actual submission. A preview must leave the ledger log, balances, allowance, private receipts, passcodes and pool terms unchanged. Foreign and anonymous accounts cannot preview private returns, activations or reconciliations. The checks cover twelve submissions across six methods, including wrong-block recovery, a dropped issuance reply and a dropped activation reply. They also compare access for the creator and a competing user on the empty, restricted pool.

The [candidate9 evidence](candidate9/evidence.json) records the local results. This scenario uses the registry's test adapter for consent. A real wallet must request and show consent before submitting the reviewed bytes. The current ICRC-21 interface does not bind the candidate address or module hash in the signed creation payload. The client checks the configured hash during review and verifies the registry's published result after activation. Candidate selection and admission remain subject to the registry's policy at execution.
### Updated governance controls

The [guarded registry run](../../target/final9-creator.json) rechecks all 12 approved submissions with the current registry and the same unseeded pool. The original main9 pins above require the historical registry loader. The [preparation tool](../../tools/guarded_journeys.py) checks that the current loader and updated manifest match the reviewed hashes and writes a local scenario copy. Run from the application directory.

```sh
python3 -I -B tools/guarded_journeys.py
cdk-rsx test --artifact target/registry/guarded9-main/build/registry.manifest.json \
  --scenario services/creator/target/guarded.mjs --output target/repeated-creator.json
```
