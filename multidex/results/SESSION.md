# Local trading desk and accounting checks

The [session manifest](../exchange/artifacts/session/exchange.manifest.json) binds the updated client and tests to 225 application inputs. The exchange Wasm is byte-for-byte identical to the [maker build](MAKER.md). The manifest digest changed to `c68272e99dba25435fa0c2775b911b6ec070e612003f38bd006b9e676055ecc6`. No public release is authorized. The checks use five local ICRC fixtures and valueless balances.

## What changed for a customer

The old desk selected Alice immediately. The [new desk](../exchange/client/README.md) opens a public market with no active account, including after reload. A historical market link selects the corresponding test pair and shows the actual symbol, precision, fee and ledger principal. Switching markets or using Back clears both price and amount. Entering a public estimate, reading a book or opening any of the twenty guide topics requires no wallet operation.

When two local tabs review different deposits for Alice, the first confirmation saves its instruction while holding a browser lock for the installation and caller. The lock ends before sending. The other review closes. If the approval succeeds and the reply disappears, Alice can recover the same receipt. Switching to Bo clears the private view immediately. A later reply for the previous identity cannot restore stale amounts. Signing out leaves accepted orders, holds and payments in effect.

## Retained observations

The [records](session-cases.json) include the manifest, simulator, test hashes, ordered commands, expected decisions, counterparties, balances, times, receipts and browser assertions. The [case decisions](../coverage/local.json) qualify J-01, J-07, T-02 and D-02 for this build only. At this checkpoint 83 cases were partial and 19 were open. The [full inventory](../PARITY.md) includes the subsequent [operations checks](OPERATIONS.md). The strict check must still fail.

| Journey | Observation |
|---|---|
| [Guest and outage](../exchange/client/session-check.mjs) | First connection failed. Refresh returned a public book. Four market reads made zero wallet requests. Back cleared the estimate and Account restored keyboard focus. |
| [Review and recovery](../exchange/client/session-check.mjs) | Refresh preserved price, amount, focus and selection. Failed storage prevented dispatch. One confirmed order held 1,252 ckUSDC atoms. A delayed pre-cancellation snapshot arrived after a return to the same account. The cancellation stood. Two distinct orders ended with zero holds and the original 154,884,000 free atoms. |
| [Concurrent tabs](../exchange/client/tabs-check.mjs) | The second tab changed to Bo and switched markets while Alice's first approval was delayed. The ledger recorded one approval and one pull. One ckUSDC arrived, Alice paid two ledger fees, Bo’s balance stayed unchanged and the second request had no receipt. |
| [Thinner destination book](../exchange/client/swap-change.mjs) | After review, a maker removed 0.03 of 0.05 ckBTC. The paired FOK failed and the reply was lost. Restored liquidity could not reopen either ticket. Both keys were recovered with no fill or fee. |
| [Execution boundaries](../verification/execution.mjs) | A funded ask for 20 ckBTC at 0.50 and one for 1 at 0.51 could not deliver 20 plus one atom in full. FOK preserved both makers. An ordinary order filled 20. Six fills across the full test produced 15,008 quote fee atoms. A taker at the maker's exact deadline could not consume the remainder. |
| [Conservation](../verification/conservation.mjs) | A fixed seed drove 154 checks on 11 deposits, 72 orders, 30 fills and 16 payouts. The three customers finished with zero claims. The reserve retained 170,387 ckUSDC fee atoms. The API exposes combined protocol fees. The independently calculated split cannot attest to the individual stored beneficiary balances. |

## What the proof covers

The [combined result](session-release.json) matches the [archived inputs](session-sources.tar.gz) and original reviewed observations. All 96 native and 18 JavaScript tests passed. The runner verified 19 fresh installed scenarios, eight KEEP rehearsals including expected rejection, 14 recovery traces with 86 observations, and 14 separate load installations. All 1,152 timed orders completed with 576 fills. The [profile](session-workload.json) recorded zero outbound calls for sampled local orders, cancellations and sweeps. Each ordinary sampled payment used one ledger dispatch and one timer self-dispatch. Wallet calls are separate. These short PocketIC runs cannot establish sustained production throughput.

The [session model](../verification/session/README.md) checked 3,055 states, 23 reachable examples and 24 injected faults. The [two-tab model](../verification/tabs/README.md) checked 1,090 states, 16 examples and 18 injected faults. Both use the SDK IC rules, ingress and Rechain. The second includes ICRC ledger execution. The model assumes cooperating tabs and immutable keys. The browser accepts an acknowledgment by installation, caller and key. The model compares the full pending record. Browser storage is visible to anyone using that local profile. No real identity verification or cross-device coordination is provided.

The [settlement proof](../exchange/src/workflows/settlement/SettlementSafety.tla) remains conditional. Ledger compatibility, storage capacity, unavailable history, recovery of unmatched deposits, emergency operation and omitted products remain release blockers. See the [release gates](../MULTIDEX.md#g-release-gates).

## Reproduction scope

This report describes the archived client. The current desk and acceptance scripts include new cancellation checks. Use the [current reproduction steps](OPERATIONS.md#reproducing-the-checks) for the current candidate. The original [session inputs](session-sources.tar.gz) and [observations](session-cases.json) remain separate.
