# Choose staging or an allowance on an existing pool

Use this [local operator and wallet client](review.mjs) to check whether a ledger supports an ICRC-2 pull on the original market. A wallet can choose staging again for the next request. An operator's check moves no funds and grants no spending authority. **Use disposable PocketIC accounts only.**

## What changes on RangeSwap

The upstream [pool update](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L2858-L2897) checks controller permission and the token address. For an ICP or ICRC1 label it looks for ICRC-2 support, replaces the adapter and retains balances. The upstream [factory update](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L335-L397) checks the administrator, reads the pool, checks the ledger, calls the pool, verifies the result and changes the registry label under the same key.

RangeSwap already selects [both methods](../../src/ledger.rs) through the [route in each request](../../src/book/memory/v1.rs). Its [registry records](../registry/src/book/memory/v1.rs) store ledger principals, fees, enablement and the registered creation. Neither service stores a mutable standard label. Changing how a future deposit is funded requires no update to the market key, custody, balances or prior instructions. The client never invokes a standard-change update.

This is **partial functional coverage** for `upgradeTokenStandard` and `upgradePoolTokenStandard`. It covers capability review and the user’s choice on an existing ICRC market. It supplies neither Motoko endpoint, a legacy ICP adapter migration, nor a privileged fleet-wide switch. The operator reads public metadata. The pool enforces its own caller policy at admission and dispatch.

## Operator check

Call `reviewStandard(options, input)` using the selected ledger principal. Supply an independently trusted network identifier, registry and pool principals, creation number as BigInt, recorded pool Wasm SHA-256 as lowercase hex, and `pair` constructed from both ledger principals, decimals and fee tier. Bind `registryCall(id, method, ...args)`, `call(id, method, ...args)` and `ledger(id)` to authenticated clients for those principals. [The installed scenario](scenario.mjs) shows the required bindings.

The reader checks the active registry creation by ID and by pair, the recorded module hash, original pool metadata, creator, activation, policy epoch and both cached fees. It reads `icrc1_supported_standards`, decimals and fee from the selected ledger and compares the registered fee. It reads the market again to catch observed changes. Compare `fee`, `registered`, `cached`, `feesMatch` and `names` in the report. The route list describes a capability. A wallet still needs an eligible account, sufficient funds and consent. The client blocks a changed fee. The ledger may still refuse a supported operation.

## Wallet actions

Provide `owner`, `session()` returning the active owner and network, `now()` returning nanoseconds as BigInt and a private [funding journal](../../test/wallet/funding-journal.mjs). Open the same absolute database path after reconnecting. Use `openFundingJournal(path, {create:true})` once for a new installation. Reopen with `openFundingJournal(path)`. Keep the journal private and call `journal.close()` on shutdown. Use a single signer and journal for this owner on this pool.

1. Call `standardWallet(options).inspect(input)`. Show both ledger IDs, wallet funds, staging subaccount, available credit, reservations, fees, current allowance, spender, expiry and pending work. The spender is the original pool's default account. Missing ICRC-2 support leaves staging available. Failed or malformed reads stop the review.
2. On that same wallet instance, call `preview(request)` with a fresh BigInt `id`, input principal, decimal amount string, nanosecond expiry and explicit route. Choose `route.stagedDeposit`, `route.pullDeposit`, `route.stagedSwap` or `route.pullSwap`. Swaps use the existing [quote and minimum checks](../../test/wallet/wallet.mjs). Display `market`, `plan.intent`, `plan.budget`, `plan.swap`, destination and any refund before signing.
3. Ask the owner to confirm exactly one displayed action. Pass the original preview object and the approved string to `confirm(proposal, action)`. A `stage` pays only the shortfall into the caller-derived pool subaccount. An `approve` replaces a short or short-lived allowance using the expected current allowance, exact debit and request expiry. An adequate existing allowance skips approval. A grant lasting exactly through the request deadline is sufficient. Show the remaining allowance. Existing approval can be revoked separately with the [wallet client](../../test/wallet/README.md).
4. After a successful wallet action, preview the same request again and obtain separate consent for `submit`. After submission inspect `status(id)` for the individual funding, output and refund outcomes. Signing a new request never edits an earlier one. A submitted request may still await its ledger receipt.

The existing [funding wallet](../../test/wallet/funding.mjs) records top-ups and approvals before dispatch. A separate journal scope records pool submissions. A lost wallet reply requires `fundingStatus(id)` and a trusted receipt reader for `reconcileFunding(id, block)`. A lost pool reply requires `pendingSubmission()` and `inspectSubmission()`. The latter checks the original owner row, displayed terms, route and inbound gross and fee. It proves consumption of the request number only. The pool status omits the unused fee on the other asset. An absent or conflicting row keeps the marker open. An unresolved funding leg also blocks a new route. An unrelated held payout can remain pending.

The host binds the network, signer and actor factories. Reads are sequential observations. The client cannot certify query replies, detect every change between observations or atomically bind a ledger response to a pool update. A missing journal, unavailable reply or permanently ambiguous payment can require manual investigation. Never switch routes to retry an unknown request.

## Local evidence

The [proof plan](proof/verification.toml) passed 11 checks. The [bounded model](proof/StandardReview.tla) explored 273 states and reached all nine witnesses. Seven controls detected bypassing prior work, assuming support, rewriting original terms, skipping a required grant, implicit consent, stale approval and duplicate dispatch. The retry control sent twice after losing a response. These small-state assumptions cover one new request and one prior payout. They do not prove correspondence for all executions.

The [seven host tests](review.test.mjs) include ICRC-1-only fallback, grant expiry, one-step previews, stale signers and lost replies. The [fresh PocketIC run](target/checked/installed.log) used the build 10 registry and pool, the published [March DFINITY ledger](../../test/official/README.md) and a deterministic second ledger. All images were verified. On the original creation, an owner staged 100 and kept 98 after the sweep fee. The owner then approved 102 and pulled 100. Available credit and the ledger vault both reached 198. The wallet moved from 10,000 to 9,794. Four fees of two account for the difference. A separate 70-atom withdrawal remained reserved. A dropped pool reply was recovered from owner history without resubmission. The original signed operation, registry row and registry configuration stayed unchanged.

The installed ledger already advertised both standards. An exploratory installation advertised ICRC-2 even with the feature flag set to false, and an immediate local upgrade attempt hit the installation rate limit. The final scenario used the enabled flag throughout. The ICRC-1-only case uses a test double. No ledger upgrade or live action is claimed. See the [evidence snapshot](evidence.json), [installed report](target/checked/installed.json) and [full report](target/checked/report.json).

## Repeat

Use Node 24, CDK RSX 0.1.5, Java 21, the pinned TLC JAR and local PocketIC 16.1. Set `TLC_JAR` and `POCKET_IC_BIN` to absolute paths. On the Nix host set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib`. Prepare the [pinned artifacts and clients](proof/dependencies.sha256), including the parent wallet and registry test dependencies and the cached DFINITY release. Review all commands and imports first. Run in this directory.

```sh
set -eu
mkdir -p target
out=$(mktemp -d "$PWD/target/review.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$out/design"
npm ci --ignore-scripts --offline --no-audit --no-fund
sha256sum --check proof/dependencies.sha256
cdk-rsx verify ../../target/reg10/qualified1/build/registry.manifest.json
cdk-rsx verify ../../target/candidate10/rangeswap.manifest.json
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/checked"
```
