# Owner receipt lookup, J4, J5 and J17

[Lookup.tla](Lookup.tla) models **one unresolved request** on the original pool. A wallet can search certified ICRC-3 history without a block number from its owner. A search result is a hint. Only the pool can confirm settlement against its stored transfer.

## Scope of the bounded check

| Lane | State at review | Actions permitted after review |
| --- | --- | --- |
| Paired staging return | Unknown | `reconcile_staged_return_at` |
| Trusted foreign return | Unknown | `reconcile_mistransfer_at` |
| Renewal withdrawal | Unknown | `verify_renewal_receipt`, followed by a separately approved `reconcile_renewal_at` |

The finder waits for in-flight rows to leave the sent state. Both return handlers also support direct reconciliation while sent.

The [return handler](../../../../src/recovery/mod.rs), [renewal methods](../../../../src/book/renewal.rs) and [shared evidence resolver](../../../../src/lib.rs) reconstruct a transfer from the owner's row. The model represents the extra information available to the pool with `TrueMatch`. A unique public candidate can still fail that check. The original owner, ledger, network, pool, generation, lane, request and terms must agree independently. The terms label represents the transfer details visible to the wallet, including asset, destination, amount, fee and public memo fields. Generation and network belong to trusted wallet context. The ledger need not encode those fields in its blocks.

The [certified reader](../../certified.mjs) supplies the trust and completeness checks. The model abstracts verification outcomes. It covers two single-block pages, starting at genesis or continuing from an intact prior scan through block zero. The renewed scan combines earlier matches with the new page. Checkpoint and matches change together only after a complete scan. A gap, broken link, invalid tip or conflicting checkpoint leaves them unchanged. Neither zero nor multiple matches offers an update. A missing match gives no authority to release funds. A newly matching block at index two appended during approval invalidates an earlier unique choice.

`LookupSafe` requires fresh consent and an unchanged signer, request and hint. The model treats a change after approval as a refusal and a change during the evidence call as a failed pool recheck. Each review permits at most one call of each applicable kind. The interrupted case covers a restart after recording intent but before sending. The lost reply cases cover both possible effects and a conflicting paid block after restart. Restart reads state. Only a paid response for the matching block confirms delivery. An unreadable or conflicting status can leave the wallet unresolved even if the pool settled. No path initiates a payment.

## Local reproduction

From `rangeswap/services/receipts/finder`, use the pinned cdk-rsx 0.1.5 binary and set `TLC_JAR` to the local TLC 1.7.4 jar. Use a fresh output directory for each run.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$PWD/target/design-confirmed"
```

[The plan](verification.toml) checks 986 distinct states. Its 33 reachability checks run the negated `Never…` predicates to produce concrete traces, including success on block zero in each lane, a resumed scan with conflicting candidates and an approval change after verification. The 32 separate fault configurations each bypass one safeguard. A control passes only if the resulting execution violates `LookupSafe` after the initial state.

The final state count excludes renewal-only verification failures from paired and foreign runs. Each run varies one scenario with at most one restart. The checker assumes an honest ledger, authentic replies, protected local storage, accurate confirmation text and correct certificate verification by the existing SDK. It does not establish eventual recovery, behavior under arbitrary concurrent writers, cryptographic properties, or correspondence between this model and a wallet or installed canister.

