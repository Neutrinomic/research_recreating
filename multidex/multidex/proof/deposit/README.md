# Inbound custody and ICRC-3 indexing

[Deposit.tla](Deposit.tla) asks when a payment to a custody subaccount can become spendable trading balance. This is a finite design check. It makes no network calls and does not establish that a deployed canister implements the design.

## One transfer through the book

Alice has one intent per ledger for subaccount 17 on the custody canister, payer subaccount 3, memo 41, and a fixed gross amount. Two pinned ledger principals serve the same asset in succession. The replacement uses the same block numbers and account labels as its predecessor. The exact ledger, version, asset, decimals, fee and custody mode form the configuration.

| Global block | Source and destination | Disposition |
| --- | --- | --- |
| 0, archive | Eve pays the correct amount to 17 | Quarantine for payer mismatch |
| 1, archive | Alice pays the correct amount to 17 | First matching transfer, pending sweep |
| 2, local | Alice pays unassigned subaccount 18 | Quarantine for unknown recipient |
| 3, local | Alice sends 9 atoms to 17 | Quarantine for amount mismatch |
| 4, local | Alice sends a second payment for the same intent | Keep separate as repeat funding |
| 5, local | Alice uses memo 42 | Quarantine for memo mismatch |

The SDK `ICRCHistory` reader pins a fresh authenticated tip for the requested ledger and walks blocks 5 through 0, checking each global index, schema, parent link and the join to genesis. Only a complete batch can update the checkpoint. Dispositions are assigned in ascending block order. The SDK `ICRules!Commit` operation models rollback of a trapped index update or credit. An invalid batch leaves the whole book unchanged. A genuine transfer that fails intent matching instead gets a durable disposition so the cursor can advance.

On L1 the payer sends 101 atoms plus the payer's own network fee. The custodian sweeps 100 atoms to its vault, burning one atom from the deposit. L2 receives 201 and sweeps 200. If the callback is lost after the external commit, no credit is available. The only recovery modeled is an identical dated request inside the duplicate window, followed by a check that the authenticated ledger's duplicate index 6 contains the exact sweep. These operations use the SDK `ICRCLedger` peer.

A posting writes the net balance and the unique receipt for the ledger principal and global block index together. A different client key cannot obtain another credit. Replacement is blocked until the accepted payment in the pinned prefix has posted. The old book and its quarantined funds remain separate. A stale L1 index result or posting cannot authorize an L2 credit.

## What TLC checks

`DepositSafety` compares the actual dispositions, balances, ledger history length, fees burned and receipt fields with an independently specified fixture. It checks the complete local book on rejected actions. Total external balances plus fees must equal the initial 2,000 atoms on each ledger, and spendable credit must be covered by that ledger's vault. After a sweep, three gross payments plus 9 atoms remain on subaccount 17 and one gross payment remains on subaccount 18.

The 23 reachability checks cover successful posting, changed-key replay after an upgrade, repeated funding, mistaken beneficiaries, invalid evidence, traps, an unresolved sweep and its recovery, replacement and the same index on both ledgers. The 15 control configurations deliberately weaken specific checks.

| Control | Error exposed |
| --- | --- |
| `blind`, `walk` | Accept an untrusted certificate verdict or altered archived payload |
| `scope`, `old`, `staleClaim` | Accept a different configuration, a previous ledger's batch or its posting |
| `payer`, `target`, `amount`, `memo`, `reuse` | Misclassify a transfer or use one intent twice |
| `owner`, `userKey`, `forget` | Credit another claimant, key uniqueness by client ID or discard the upgrade receipt |
| `early`, `fee` | Release credit while unresolved or credit the gross amount |

For a standalone check, run this from the app directory with the project's TLC jar available.

```sh
out=$(mktemp -d)
cdk-rsx model check --target ic --standard icrc \
  --model proof/deposit/Deposit.tla \
  --witness NeverReceiptReplay --witness NeverBoth \
  --tlc-jar "$PWD/target/tools/tla2tools.jar" --out-dir "$out/positive"
```

## Boundaries

The certificate's authenticity and freshness are inputs. A symbolic sequence digest stands for the parent chain. Wire decoding, production certificate verification and archive transport require separate checks. The model fixes one six-block prefix per ledger, a single configuration replacement, one beneficiary, two client keys and at most one abstract upgrade after credit. It omits incremental catch-up, chain growth during reads, concurrent intents, actual storage migration, fee changes, expired deduplication, refunds, withdrawals, trading and liveness. Production reconciliation must also account for later arrivals at past addresses. The model does not authorize discarding or spending their balances.
