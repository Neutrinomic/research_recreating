# Wallet funding checks

The [wallet reader and funding helper](../../test/wallet/README.md#recover-a-wallet-funding-request-after-reconnecting) cover the initial approval or staging transfer for J3 and J8, and recovery of that wallet step for J17. The optional helper uses a private, persistent SQLite file. The base wallet still works without it. Both use the time of confirmation for a ledger send.

## What the checks cover

The [model](proof/WalletFunding.tla) considers one signed owner, pool and network, two callers, two request numbers and at most two attempts. Time is abstracted to four values around a quote and its deadline. Concurrent previews can observe the same journal revision. Claiming a funding request stores the terms and checks the revision atomically. A reload clears previews and retains the marker. Evidence may never arrive.

TLC explored 3,204 distinct states. Six witnesses exercise a competing caller, reload after payment, recovery of an approval and a transfer, a fresh attempt after refusal, and a delayed confirmation. Seven controls violate the invariant by recording too late, reusing an ID, racing another caller, accepting an old preview, releasing after expiry, accepting unrelated evidence or stamping the quote time on a delayed send.

The [unit tests](../../test/wallet/funding.test.mjs) open independent database connections. They check a marker visible before the actor receives the request, duplicate attempts, conflicting amounts, changed routes and request numbers, clock rollback, expiry, failure to open or commit the journal, stale evidence and duplicate block use. The [PocketIC scenario](../../test/wallet/funding-scenario.mjs) discards the successful wallet responses for a staging transfer on one ledger and an approval on the other. Each is the ledger's first transaction. After a reload, the client checks the original transfer details at block zero before separately authorizing the pool operation. A staged 100 credits 98. A swap of 1,000 delivers 994 after fees.

## Limits

These are finite checks for a trusted journal, correctly pinned actors and a trusted receipt reader. The model omits arithmetic and ledger encoding. The installed fixture tests the transaction encoding used by the local peer. It does not verify a live certificate chain, prove crash durability of an arbitrary filesystem or establish universal implementation equivalence. The journal only coordinates callers sharing the same file and stable identity. A failure immediately after writing a marker can leave a request held indefinitely, including a request that never reached the ledger. Absence of a receipt, changes to balances, timeouts and stale approvals cannot resolve that uncertainty.

## Reproduce

From the RangeSwap application root use Node 24, the installed locked test dependencies, CDK RSX 0.1.5, Java 21, the pinned TLC JAR in `TLC_JAR`, and PocketIC 16.1.0 in `POCKET_IC_BIN`. On the Nix test host also set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib`. Prepare the [fixture ledger](../../peers/ledger/README.md) and verified local pool build under `target/expanded8`. Review the [plan](proof/verification.toml), [staging helper](stage.py) and the JS modules before running.

```sh
work="$(python3 verification/wallet_funding/stage.py)"
cd "$work"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir design-evidence
cdk-rsx proof doctor
cdk-rsx proof check --out-dir evidence
```

The helper stages the source and a copy of the input manifest. Verification and installation use the original manifest in its recorded build directory. The plan runs the wallet unit suite, artifact verification and two PocketIC scenarios as custom checks against that existing build. It performs no deployment, rebuild or workflow qualification.
