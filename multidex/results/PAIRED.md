# Paired swaps on the local ledger exchange

**Release remains on hold.** The [manifest](../exchange/artifacts/paired/exchange.manifest.json) identifies local Wasm `3eecc4eed72ef4626d9218dfe55df06d3916dd14ca725176126b9c76c0cb9818`. All installed tests used PocketIC, test principals and valueless assets. The five ledgers are independent instances of the same pinned generic ICRC image. This work makes no claim about funds on public networks.

## Customer decisions

The [exact pair](../exchange/src/spot/route.rs) stays the default. The [new option](../exchange/client/paired.mjs) accepts a maximum sale, both price limits, an absolute output minimum, a full-sale minimum and an expiry. The desk discloses a consequential choice. If the largest affordable purchase misses a minimum, the exchange declines both legs even if a smaller sale would meet the rate. A customer who wants to sell to cash must review a new order.

The [installed observations](paired-cases.json) include the following.

| Scenario | What happened |
|---|---|
| [J-04](../verification/paired-view.mjs) | At 320 and 1280 pixels two tabs recovered two lost replies. One trade sold 0.16700034 of the authorized 1 ICP for 0.5 ckSOL, leaving 0.83299966 ICP and returning 0.000002 ckUSDC in surplus. A second decision stayed refused after depth returned. Exactly two paired updates reached the exchange. A later direct sale used a fresh approval. |
| [T-08](../verification/paired-edges.mjs) | Selling 2 ckSOL at 100.10 nets 199.9998 ckUSDC. Buying 2 ICP at 100 costs 200.20. The exact pair failed without spending the existing 25 ckUSDC, including a 20.02 hold. Under partial consent the exchange sold 1.999999991 ckSOL for 1.998 ICP. The remaining nine source atoms would have increased gross and fee together. |
| [T-09](../verification/paired-edges.mjs) | At 95 and 10.50 a 0.2 ckSOL request could buy 1.80590847 ICP. Both price limits passed but a 9.5 ICP per ckSOL minimum failed. Another case refused the maximal purchase even with a feasible smaller prefix. |
| [Twelve directions](../verification/paired-swaps.mjs) | Fourteen settled pairs, thirteen missing-depth outcomes, fourteen absolute-minimum refusals, thirteen rate refusals and two own-order stops produced 76 fills. All 56 decisions replayed. A separate hold and payout lock remained protected. At 127 or 128 live orders a new pair could not fit. |
| [Upgrade](../verification/keep-paired.mjs) | Root v5 to v6 retained two direct decisions, an exact route and a locked payout. Two compactions and another KEEP preserved private receipts, both minimum failures and global fill IDs. A later independent pair settled, one payout posted, and seven fills reconciled with 62 quote fee atoms. |
| [Keyboard submission](../verification/enter-overlap.mjs) | A new depth level arrived without disturbing the typed order or selection. Double Enter at confirmation sent one order. A second acknowledged order at the same price joined behind it. The first order received the next 0.5 ckSOL fill. The total hold before that fill was 30.78075 ckUSDC. |
| [Sign-out and expiry](../verification/departure-view.mjs) | Two five-second orders each kept the fill one second before expiry. Attempts exactly at and after expiry received no fill. The expired remainder was unmatchable while 10.01 ckUSDC was still held. The timer then released that hold. The test lost one cancellation before dispatch. |

The last two rows provide partial evidence for J-08 and J-13. The original staged release and the oracle-dependent refusal of a cancellation remain outside these continuous-book tests. T-04 also retains its original source-only play regression.

## Atomicity and recovery

The [venue reducer](../exchange/src/venue/reducer.rs) builds a private projection, allocates permanent fill ranges and publishes both tickets and the owner receipt inside one Rechain decision. The [private journal format](../exchange/DESIGN.md#partial-paired-swaps) is unchanged. For action 28 only, the configuration-only minter field stores a tagged 128-bit minimum. That payload grants no authority. The four public methods use ordinary numeric amounts. The 50 predecessor method signatures remain intact.

The [rollback fixture](../verification/paired/ROLLBACK.md) used an instrumented image with a full 128-slot book. Six named interruptions covered retirement of old tickets, the projected sale, the projected purchase, receipt insertion, successful dispatch and refused dispatch. Each failed attempt preserved account state, both keys and ledger history. After KEEP one retry archived 125 orders and committed exactly two fills. In the [retained controls](paired-rollback.json) the unmodified candidate committed one paid decision with 599,998 fee atoms and one separate killed decision with no fills or fees. A normally returned refusal can still process already due expiries in a separate recorded decision.

## Cost and proof scope

[One installed four-fill example](../verification/paired-cost.mjs) profiled six operations. Each produced one completed execution with zero outgoing calls. The fills transferred 4,000 ICP atoms for 3,994 ckBTC atoms and allocated eight ckUSDC fee atoms. Wallet funding and subsequent reserve audits are separate operations.

| Operation | IC instructions in this fixture |
|---|---:|
| Quote | 760,007 |
| Refused pair with terminal receipt | 1,845,219 |
| Paid pair | 1,856,559 |
| Read status | 339,598 |
| Replay | 819,732 |
| Read receipt page | 541,738 |

* The [ICP sizing check](../verification/sizing/README.md) explored 52 states from 25 fixtures, reached 27 witnesses and detected 24 deliberate faults. It compares price-time prefix selection with exhaustive choices on tiny books. The [consent check](../verification/netminimum/README.md) explored 118 states, reached 35 witnesses and detected 30 faults.
* [Sizing arithmetic](../verification/sizing/math/README.md) passed 17 integer obligations, 17 witnesses and 14 fault controls. Reference calculations covered 2,326 comparisons. The [minimum comparison](../verification/netminimum/math/README.md) checked 17,988 vectors, including 4,118 cases where both products exceeded 128 bits.
* [Native tests](../exchange/src/spot/route/partial/tests.rs) compared the actual reducer with an independent enumeration on 1,152 small books and exercised wide boundaries. The production arithmetic uses a scaled quotient and remainder. The independent comparator uses wide products. These checks cover stated domains. There is no general proof that live Rust executions refine all the models.

## Capacity and release decision

The [local record](paired-release.json) binds 263 application files in the [source archive](paired-sources.tar.gz) and 134 verification inputs. It records 142 native tests, 79 client and harness tests, 48 fresh installations, 16 KEEP scenarios including expected rejection, and 15 workload runs. All 41 selected scenario receipts match the [reviewed observations](paired-cases.json) from that run. Rechecking the [evidence archive](paired-evidence.tar.gz) verified 85 report and receipt hashes.

The exchange design run checked seven model groups with 83 reachable witnesses and 66 fault controls. The release checker also matched the earlier simulator model snapshot, ran 21 supplementary checks and replayed 14 native witness tests. The Takt settlement model explored 31,552 states. Its result remains **conditional**. Its eleven assumptions concern IC, Rust and SDK behavior, the memory, data, error and operations bindings, the Post handler, the operation model, composition and local resolution. The model-to-implementation correspondence remains unresolved.

The [upstream comparison](../reference/README.md) independently reproduced all 25 Motoko test files, eight Node suites with 2,052 checks, and the 1.81.0 client build using synthetic canister IDs. All 43 economic vectors matched [the pinned file](../reference/economics.json) byte for byte. This validates the reference used to evaluate changes. Only the installed RSX checks exercise the new exchange image.

The separate [oracle comparison](../reference/ORACLE.md) reproduced 29 known one-atom price differences across 518 examples, including ten that passed aggregate quality checks. The simulated integer median and the original float conversion can disagree on a limit-price boundary. This remains an open compatibility decision for staged orders. The installed continuous book uses customer limits and funded maker prices.

[One local sustained spot run](paired-workload.json) used 12 customer seats and up to six outstanding orders. It completed 1,152 updates with 576 fills in 3.461 seconds, without refusals or timeouts. Host wall time averaged 333 updates per second. Median latency was 14.7 ms and p95 was 18.3 ms. The average was 12.41 million cycles per update. The run crossed multiple working-book rollovers and replayed order 7. These timings measure this PocketIC harness on this host. They do not predict subnet performance or sustained paired-swap throughput.

The [journey register](../PARITY.md) records 14 of 106 cases verified locally. The strict gate still rejects the 75 partial and 17 open cases. The exchange retains a 16-customer limit, 48 ordinary transfer slots, 128 working orders and a finite 65,536-record journal. A full book of live orders can prevent an incoming trade. Conversion, custody and recovery evidence is specific to the tested schemas and ledger profiles.

Public login, ledger-specific acceptance, recovery for unmatched receipts, operating controls and end-to-end equivalence remain unresolved. The original oracle staging, margin, liquidity pools, insurance, Earn, seasons, archive and assistant journeys lack full ledger-backed implementations. No live release is authorized.

## Reproduce the local checks

Use the [local setup](../exchange/README.md) with the pinned CLI and SDK 0.1.5, cached ledger fixtures, PocketIC, Chromium, TLC and Z3. The arithmetic reference also requires the local Rust 1.91.1 toolchain. Substitute the absolute output directories from the corresponding scripts for the shell variables. The optional [rollback rerun](../verification/paired/ROLLBACK.md) uses a separate instrumented image and new control reports. Its retained evidence is bound to the reviewed candidate. The strict coverage command intentionally returns status 1 while open work remains.

```bash
manifest=artifacts/paired/exchange.manifest.json
python3 -B reference/run.py --offline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/paired/rollback.py --check results/paired-rollback.json
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/paired-release.json results/paired-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```
