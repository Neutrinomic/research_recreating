# Civic V8 local verification

Historical record for the [V8 migration](../../civic/README.md#rehearse-a-local-upgrade). The original receipts, replay scripts and archive instructions stay with the V8 evidence package. For V12, see the [current report](../../info/index.html).

**Use test assets only.** V8 passed the CDK RSX qualification. The SNS parity check still fails. All executions used local fixtures, native tests, model checks or disposable PocketIC installations. No mainnet testing or deployment took place.

The qualified manifest and two earlier ordinary builds produced Wasm SHA-256 `819701456f78f63d84dff7e58f5883b0486c86c78d54070617f2d21e22ad7481`. The app source retains the candidate wording present at build time. Use this report for the full check results.

## Member journeys

The five terminal sessions ran 69 commands plus quit. The terminal audit checks the selected image, scenario hashes and displayed results, including the two wallet balances. The local replay follows the 36 commands in the ordinary member session. Each step shows the commands for a fresh `bash play.sh members` session from the assurance directory.

| Member action | Local result |
|---|---|
| Deposit test ICP and confirm a bid | An escrow balance alone did not count toward the sale. An abort returned the available funds once. A duplicate refund was refused. |
| Split 20 CIV and add time | The child received 19.9999 CIV. Adding a minute to a fixed lock kept it fixed. Adding 1,800 seconds to a running countdown moved its deadline exactly 30 minutes. |
| Withdraw 15 CIV to member 2 | After unlock the recipient received 14.9999 CIV. The remaining 4.9999 CIV was unlocked. |
| Relock the remainder for one year | The child’s new motion ballot recorded 5.62488750 voting power. It had no ballot on the simultaneous fee change. |
| Vote and execute | Two distinct eligible owners supported the fee change. Both decisions passed. The one-day wait preceded execution. The next rejection fee was 2 CIV. |
| Dissolve again and exit | The owner received 4.9998 CIV. The child’s stake and vault reached zero. The split and two payouts cost 0.0003 CIV in total. |
| Check a payment whose reply was lost | The paid transfer was credited once. Releasing a different unpaid transfer preserved the rejection fee owed. |

The old duration command can still restart a countdown on expired stake. Use `increase SECONDS` for a live lock or `relock SECONDS` for an explicit new fixed lock. A fixed lock needs a separate dissolve command before the countdown begins. A top-up now dilutes the full elapsed age before applying the four-year bonus limit. Older accepted actions replay under the original math.

A separate withdrawal comparison reproduced nine of 13 SNS owner outcomes. Civic refused an amount above the available stake, two requests at or below the transfer fee, and a request leaving exactly one fee in the vault. The SNS fixture accepted all four. For the two debt cases, payouts and remaining stakes matched. SNS burned the rejection charge. Civic sent it to governance less a transfer fee, then continued to the payout in a separate call.

The seven additional journeys covered recovering a buyer, queuing payments, protecting grant recipients, locating receipts, extending the quiet period, letting a blocked grant expire and using the public sale. The ordinary recovery workload checked 10,480 transfers as the ledger grew. A separate full queue cleared 128 holds and paid 129 members.

## Models and implementation

* The original SNS comparisons cover eight delay cases, seven age and power cases and five small-balance voting weights at DFINITY revision `49a94778d9`. The three related bounded models explored 6,006 states in aggregate, reached 40 witnesses and detected 32 deliberate faults.
* The evidence audit and additional checks cover 122 SDK checks with no skips, 187 native tests, 52 installed entries, seven Takt workflows, 19 checkpoints, 71 induction obligations and 363 projected transitions. These counts overlap. A passing model depends on its assumptions, bounds, mapping and tested assertions.
* The V7 migration preserved existing age and ballots. A partially built roll kept its old eligibility rule through the upgrade. The V6 exercise preserved an archived scan and a partial withdrawal. The interrupted upgrades tested V5, V6, V7 and V8. The older V5 payment remained held. The other three versions recovered and exited once.
* A reduced-capacity test copy protected exit records earlier than the ordinary release. All 128 search slots filled, one was reused, and 129 distinct payouts completed in 259 checks with no remaining holds. A search through 10,000 transfers finished in 79 rounds. A failed upgrade preserved the search. The upgrade completed after the hold cleared. Timer recovery and Council history limits used separate instrumented builds.

## Scale and fairness

| Ordinary PocketIC buyers | Settled | Sale receipts | Member votes | Maturity merges | Delayed payouts |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 1,000 | 2,000 | 500 | 16 | 16 |
| 10,000 | 10,000 | 20,000 | 5,000 | 16 | 16 |

Both groups executed a fee change and a withdrawal. In a separate aborted sale, a one-unit shortfall triggered 1,000 confirmed refunds. All 1,000 escrows were empty afterward and 25 duplicate requests were refused. The growth test went from 1,000 buyers to 10,000 seats with 100 exits and restakes. All 10,000 voted in one decision. Sixteen simultaneous grants received 4,096 direct votes and produced 16 distinct executions while a waiting member completed an operation. The separate profile measured 128 and 1,264 tally pages at the two sizes. Its seeded workload and local instruction counts apply to that fixture.

## Remaining release blockers

* The SNS inventory covers 167 interface items. Five have matching local examples, 52 are partial, 58 missing and 52 depend on other services. An item can share a test with others. Fifteen of 19 proposal actions are missing, including changes to the registered app set, governed service upgrades and custom functions. The permission system is narrower.
* An unpaid V5 withdrawal can block migration indefinitely. A V6 search can exhaust its ordinary history before reaching the upgrade. A newer image cannot repair an installation that refuses it. An unavailable or incomplete ledger can keep funds held.
* Three simultaneous 5% grants reproduced two payments and one expiry under the 10% rolling cap. Approval alone never guarantees payment. Spending limits use opening balances. A per-owner limit cannot establish one human per principal. Voting on additional motions can still change shares of a reward round.
* The small-balance voting change applies to new motions. The critical eligibility threshold, minimum for adding follows and spendable reserve when proposing remain deliberate Civic differences. Reclaiming a seat can retain its prior auto-stake preference.
* The permanent seat limit, finite history and limited open slots still constrain participation. After the growth workload the measured ordinary Council space could cover at most 200 more full-turnout rolls of that size. The count can drop as other actions consume history.
* Independent security review, production ledger and archive assumptions, long-term capacity and controller handoff remain open. Local verification gives no production authorization.
