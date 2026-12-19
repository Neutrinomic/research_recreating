# Wallet consent for recovery and trading

The ICRC-21 handler checks canonical Wire arguments. The authenticated sender
can see their own retained terms. An anonymous sender can preview a fresh
transaction using the signing account as a placeholder. An unknown position
and another owner's position have the same generic range explanation.

| Request | Information a signer can verify |
| --- | --- |
| `return_staged` | Pair ledger, pool staging subaccount, exact full balance, transfer fee, net receipt, wallet and deadline |
| `withdraw_mistransfer` | The same terms for an approved foreign ledger |
| `return_refused` | Caller-owned request and payment leg, original fee, gross credit and cancellation of delivery |
| Wallet swap | Minimum receipt if delivered, zero-minimum warning and risk of the whole output staying in the pool |
| Direct swap | Minimum available pool credit, including a warning if the minimum is zero |
| Range order | Both endpoints for an owned position, current side and the actual far boundary required to close |

A recovery preview reads local records. The signed balance and fee still
require live ledger checks before sending. A fee-refusal return carries
only an ID and leg. Without a matching unassigned hold, the preview is
unavailable because the amount cannot be established. For a known exact
replay, the saved fees apply even if the configured fees have changed.
Earlier payments can remain pending.

The model covers one preview, three ownership classes, an integer range
[1, 3) with interior limit 2, fees from 0 to 3 and minima from 0 to 4.
Its controls try to reveal a private payout, mistake changed terms for a
replay, omit a fee, use the interior limit as a trigger, and spend a probe.
It assumes correct decoding, owner lookup and initial balances.

Run the model from this directory using the pinned TLC JAR.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only
```

From the project root, build the local fixture and test ledger as described
in the project README. Use fresh output paths for each run.

```sh
cargo test --locked --offline --lib consent::tests
cdk-rsx test --artifact target/local/rangeswap.manifest.json \
  --scenario test/consent.mjs --output target/check-consent.json
cdk-rsx test --artifact target/local/rangeswap.manifest.json \
  --scenario test/consent-recovery.mjs --output target/check-consent-recovery.json
```

These scenarios check actual request bytes, returned fields, local account
isolation and ledger effects. Their coverage is finite. A wallet must still
match the sender, canister, method, argument, certificate and freshness
before signing, as specified by [ICRC-21](https://github.com/dfinity/ICRC/blob/main/ICRCs/ICRC-21/ICRC-21.md).
