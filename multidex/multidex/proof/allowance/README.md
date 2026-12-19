# An owner-approved ICRC-2 deposit

[AllowancePull.tla](AllowancePull.tla) exercises the proposed exchange against the RSX external ledger model. It sends no ledger transactions. The fee, approval lifetime, ledger identity, memo and subaccount numbers are fixture inputs. Actual token configuration and ledger behavior must be checked before enabling a deposit.

The customer reviews the ledger, source, spender, destination, amount, separate fees, intent and deadline. Alice authorizes the wallet approval from her subaccount 7. The exchange uses a unique spender subaccount 9 for this intent. The exchange’s reserve subaccount 11 receives the principal. Its right to use a grant is limited by the saved consent, even if a different customer requests the same transfer. In particular, the exchange must check who requested the pull. Its own authenticated caller identity at the ledger cannot establish which customer authorized it.

| Successful path at eight decimals | Atomic units |
|---|---:|
| Starting source balance | 300,000,000 |
| Desired reserve increase | 100,000,000 |
| Explicit fee per ledger instruction | 10,000 |
| Approval amount covering principal plus pull fee | 100,010,000 |
| Total customer debit including the approval fee | 100,020,000 |
| Remaining source balance | 199,980,000 |

Approval expects zero existing allowance. Any nonzero change before execution must stop the approval. A later revocation can prevent a pull even if dispatch occurred earlier. Both instructions supply explicit fees. If the fee rises after approval, a rejected pull leaves the approval fee spent and a live allowance until expiry or revocation. A fresh quote requires new consent.

## What TLC checks

The invariant compares the ledger against exact permitted instruction histories, balances, effective allowance and the reviewed intent. In addition to ordinary settlement it exercises a changed allowance, revocation after dispatch, expiry at equality, an increased fee and conflicting instructions. A scope probe varies caller, ledger, intent, source principal, source subaccount, spender subaccount, recipient and amount. Rejection preserves the approved request.

Two recovery paths are particularly important.

- A transfer commits, the reply disappears, the owner independently replenishes the grant and the exchange upgrades. The exact dated retry must return a duplicate and preserve the new grant. Even a second fully funded pull cannot happen for this intent.
- A retried pull can return too old after an earlier transfer committed. Keep that outcome under review. An authenticated exact history match can establish the payment. Absence alone does not establish a final failure.

Six controls admit a foreign caller, overwrite a changed grant, silently accept a higher fee, alter the retry memo, replace the spender across an upgrade or treat a later pull refusal as definitive. Each must violate the named property.

## Scope

One ledger, ordinary fee-burning accounts, two calls with at most one retry each, one optional independent customer approval with its own separate fee and one upgrade while uncertain. The five clock values represent ordering around expiry at 3 and the final duplicate window tick at 3. No new request is sent from expiry onward. A request sent earlier can execute later. A first attempt can drop or lose a successful reply. No two peer attempts execute concurrently. A retry of the wallet approval requires the original owner.

The check assumes trusted ledger identity, raw argument preservation, authenticated history, one unique spender and a durable consent record. The upgrade step tests preservation of that record abstractly. It leaves ledger onboarding, account encoding, real certificates, overlapping calls, consent UI, deployed upgrades and eventual recovery open. A confirmed transfer still needs separate, exactly-once exchange credit and custody reconciliation.
