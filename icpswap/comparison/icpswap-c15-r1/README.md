# ICPSwap V3 and RangeSwap C15 • local comparison

[Open the comparison](../../info/index.html#comparison) · [Reusable protocol](../../info/RSX-COMPARISON.md) · [Frozen criteria](plan.json) · [Measurement records](metrics.json)

December 19, 2026. Both pools were installed and run using local PocketIC with test assets. The scope was a DEX with treasury and governance controls. Ballots, quorum, a browser signing experience and live network behavior fall outside this comparison. Nothing was deployed publicly.

**Release remains blocked.** Of 22 specification journeys, six have matched outcome samples on both products, two appear during setup, and 14 have no paired sample here. The earlier RangeSwap-only exercise of all 22 journeys is separate. The original 263-method mapping still reflects evidence through build 13. See [journey mapping](inventory.jsonl), [declarations](methods.jsonl) and the [historical matrix](../../PARITY.md).

## Read the results

| Question | ICPSwap 5975bb2 | RangeSwap C15 | Scope |
|---|---:|---:|---|
| Additional outcomes | 7 of 7 | 7 of 7 | [Two orders on fresh installations](outcomes/README.md) |
| Wallet p95 | 71.540 ms | 38.161 ms | Median of three 32-trade runs, excluding quote and approval |
| Pool cycles per wallet swap | 344.00 M | 116.74 M | Includes callback drain and a status probe per batch |
| Pool cycles per credit swap | 227.78 M | 27.60 M | Same accounting, prefunded |
| Replicated pool instructions per wallet swap | 209.00 M | 20.88 M | [Separate profile](profiles/README.md) with 24 complete windows |
| Four staged credit calls, 104 prior trades | 20.46/s | 177.05/s | [Closed-loop local completions](scale/README.md), shared host |
| Total pool memory after wallet swaps | 12.05 MB | 35.49 MB | IC status values in decimal units |
| Four quiet days | 6.625 B cycles | 7.101 B cycles | Single simulated period with daily probe corrections |
| Partial weighted index | 70.8 / 100 | 94.8 / 100 | 11 of 12 categories covering 96% of the weight |

The index summarizes the reviewers’ answers to narrow questions. It cannot estimate a probability of loss, a percentage improvement in safety or readiness to handle real assets. Sustained throughput, long-lived state rollover, whole-fleet costs and the original-to-rewrite migration remain unmeasured. The current review covers the applications as built. It cannot isolate how much of a difference came from RSX, compiler targets or the application design.

### What the runs measure

- [Pinned manifest](manifest.json) and [input hashes](inputs.sha256). The original is the clean Motoko checkout at `5975bb2b3467c08d3e6efff057cc0582ca0342f8`, built from reviewed sources using the [relative-path recipe](../../rangeswap/evidence/COMPARISON.md). The RSX pool is the staged C15 overlay, with V7 registry, V5 receiver and V2 catalog evidence kept separately. The workspace root alone builds a different version. The [source inventory](source.sha256) identifies the files checked at reconciliation, including staged source, locks and the actual pool binaries. Paths beginning with `../../` resolve here. Other paths resolve under the temporary parent of the original checkout.
- [Active adapter](bench/active.mjs). Both sides used a single market, two isolated ICRC-2 fixtures, a fee of two atoms per transfer, a 3,000 ppm trade fee, ticks −60 and 60, and 6,000 atoms of available credit per asset. The original's external notification target was a disposable sink. That excludes the activity pipeline. No upstream shell script or bundled binary was run. The local wrapper mounted the reviewed adapter at the original scenario path read-only in a network-isolated namespace. CLI receipts therefore name the mounted path. Compare the digest to the adapter here.
- The four-trade pilot selected local bands and is excluded. Each of three fresh pairs ran 32 credit swaps followed by 32 wallet swaps of 100 atoms each. Trade order repeated AB, AB, BA, BA. The total is 192 per side. The [raw observations](runs.jsonl) preserve individual timings and each end-of-route price and state. Each route stores one common closing snapshot after the adapter asserts equality. C15 credit calls are checked by admission and terminal state. The [integer calculation](collect.py) separately checks gross totals, wallets, balances, vaults, allowances, liquidity and prices with rounding at tick zero. It does not independently reconstruct every intermediate transition.
- Credit latency ends at the update response. Wallet latency includes polling for the expected net payment and an extra C15 paid-receipt check. It excludes quote, approval and signing. The ordered observation at position 31 of 32 is each run’s p95. Per-run wallet p95 varied by more than 10% on both sides. Timings include shared-host scheduling. The cost window includes five simulated seconds and 16 ticks of drain. Ledger and other canister debits are excluded.
- The [quiet-period adapter](bench/idle.mjs) advanced four simulated days at 12 ticks per simulated minute. A consecutive no-time status pair calibrated one probe at 1,566,000 cycles per side. Closing balances matched after expiration of the allowances. The interactive calculator adds average active costs to this one quiet baseline. Trades can restart timers. It is an illustration.
- [Scale](scale/README.md), [instructions](profiles/README.md) and idle are supplementary. While collecting scale evidence an out-of-order request from one owner was refused. Another probe stopped at a tick-zero rounding discrepancy with a single-step oracle. The separate boundary check confirmed 96 on both sides. The completed schedule used four owners and a different warm-up. A truncated instruction pilot was also excluded. The folders retain all these attempts.
- The verification section of the [report](../../info/index.html#verification) describes older model, induction and installed evidence. The [campaign model](../../rangeswap/services/journeys15/model.json) still marks implementation correspondence unresolved. This comparison checked the retained evidence. It did not rerun the model checkers or certify either application.

## Independent reviews and reconciliation

[Review instructions](review-brief.md) · [Astra](reviews/astra/original.json) · [Fable](reviews/fable/original.json) · [Neon](reviews/neon/original.json) · [Differences](disputes.jsonl)

Discovery and scoring used separate contexts. Discovery notes live in `reviews/`. Astra’s discovery file summarizes its source walk. Fable's initial discovery was narrower on the rewrite. Neon’s discovery finished after the plan was frozen. No criterion changed after the pilot. Fresh scoring contexts inspected both products and checked the same raw results independently. They were instructed to avoid each other's files and earlier verdicts. Isolation here is procedural. The shared workspace provided no separate access control. The three reviewers used the same runs, with no claim of independent lab replication. The provider reported Neon as `gemini-4-neon-xhigh`.

The [decision records](detail.json) precede the [overview](overview.json). The original reviews remain unchanged and hashed. The published text removes host paths. Fable’s C02 adapter locator cited lines beyond the file end. The display uses the actual assertions at lines 98–123, 132–161 and 178–205. C03 adds a clarification on the original guard. The original’s 24-hour age test concerns specific in-flight states and does not apply universally to failed withdrawals.

All reviewers agreed on C02, C04–C06 and C08–C11, including the unknown result for C11. On C01, C03, C07 and C12, original-side scores differed by one. The report preserves each judgment and the source checks for the timing of LP reservations, failed records, upgrade task retention and historical boundaries. No two reviewers gave opposite directions of change. No missing or unknown score earned zero. The median for each side is weighted over exactly the same 96 points. The report also shows equal weights and the individual reviewer views.

### What still blocks a decision

| Gate | Required evidence |
|---|---|
| G1 · matched outputs | Passed within the tested fixture only. Retest any changed image. |
| G2 · payment recovery | Exercise the same delayed receipt and exit on both services. Confirm a single transfer and a reconciled balance. |
| G3 · authorization | Verify liabilities, surplus and privileged changes across populated peers. |
| G4 · migration | Rehearse a populated migration or an explicit exit and restart, followed by restore and owner reconciliation. |
| G5 · independent review | Tie the model claims and findings to exact release images, complete independent review and retest fixes. |

The full [release map](../../info/index.html#roadmap) covers additional RangeSwap dependencies.

## Reproduce the report offline

Review the code before running it. Run from this directory. The report builder reads frozen receipts and the pinned application evidence in this workspace. It writes derived data and a local candidate. It leaves the original `info/index.html` untouched.

```sh
sha256sum --check --quiet inputs.sha256
python3 -IB build.py
python3 -IB qa/controls.py
bash qa/offline.sh
cmp publish/index.html ../../info/index.html
```

- [Builder](build.py), [collector](collect.py), [renderer](renderer.js), [HTML region](section.html) and [common evidence](context.json). The builder verifies the baseline digest, recalculates both views, and merges only one navigation link and one marked section. Adding the same section again must produce identical bytes. The [previous report](backup/index.html) is retained.
- [Accounting recheck](qa/accounting.py) reads 384 active observations, 768 staged trade completions and 402 profiled executions. It uses a separate calculation from the primary collector. The coordinator performed this second check after a separate recheck agent stopped at a usage limit.
- [Control results](qa/controls.json) include malformed merge, scoring and measurement cases. [Browser results](qa/browser.json) cover six widths, keyboard input, all reviewer modes, comparison tabs, original report controls, replay, print and literal rendering of markup in a test comment. [Browser runner](qa/offline.sh) uses the prepared host’s Bubblewrap, Playwright and Chrome paths. The original failed verdict-rendering check is recorded in [first attempt](qa/first-failure.json). A fresh document for the markup test also avoids redeclaring the original report’s script bindings.
- To collect fresh samples, review [the wrapper](bench/run.sh) and both adapters. Use distinct output names such as `bash bench/run.sh pair4 pair5 pair6 idle2` with the reviewed binaries in place. The wrapper will refuse to reuse an output directory. The other experiment folders document their own prerequisites. Keep new evidence under a new comparison ID before scoring it. Never reuse these scores for changed images.
- The [validated HTML](publish/index.html) is self-contained. Only that HTML is needed for the site. Keep raw records, local adapters and private submissions outside the public directory. The [validation record](publish/validation.json) identifies the handoff digest.
