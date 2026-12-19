# Exchange recovery and upgrade evidence

**Local release candidate with test principals. Public custody remains on hold.** The [review](REVIEW.md) concerned Wasm `c79849ad…`. The [successor](../exchange/artifacts/next/exchange.manifest.json) uses Wasm `c746918a5e6903c855abe71d3614f1ed8af4b715cfd16aca6f46cace0779c9ed`. The earlier Fable reviews covered the predecessor. The [evidence record](recovery-release.json) ties the checks to each build and to the five pinned local ledger instances.

## What customers can recover

| Prior outcome or risk | Observed on the candidate |
|---|---|
| An expired, uncertain payment stayed locked even when the ledger never paid. | In [withdrawal recovery](../exchange/test/exits.mjs), a stopped ledger, two attempts, an early scan and a failed page preserved the lock. After 25 hours, complete history returned the missing payment and fee once. A separate lost reply after actual payment posted the original block without another debit. |
| A cancelled protected withdrawal could consume the last available slot. | [Later proceeds](../verification/proceeds.mjs) filled all 48 general rows. Three customers made six payouts across ckUSDC and ckBTC. After two trades and complete exits, only protocol fees remained. An older replay never moved the balance. |
| Two customers could choose identical payment terms. | [Archived pull recovery](../verification/pull-recovery.mjs) credited only the payer with a matching ICRC-2 block. An unavailable archive stopped progress. Recovery resumed at the same cursor and joined archive rows 16–19 with live rows 20–21. |
| A customer could lose the recovery reply or change identity mid-case. | The [browser journey](../exchange/client/installed.mjs) exercised five viewport widths, three history pages, a dropped reply and a reload. Only the original principal recovered the 1.001 ckUSDC lock. Ledger balances did not move. |
| A reserve shortfall could leave trading open. | [Ledger rollback in a disposable test](../exchange/test/deficit.mjs) triggered a pause at one atom below the conservative floor. A payout refusal for insufficient exchange balance independently paused risk. An underfunded customer pull did not pause the venue. |
| An upgrade might lose prior decisions. | Both [KEEP rehearsals](../exchange/test/bridge.mjs) preserved balances and allowed five payouts. The new binary read the original installation’s cancelled and unresolved withdrawals. Reopening the successor preserved retired keys and a partially completed scan. The retained memory layout was unchanged. |

## How to interpret the checks

The [recovery design](../MULTIDEX.md#evidence-on-an-idle-ledger) relies on ordered requests from the same exchange to the same pinned ledger, immediate transfer application in the ledger's first message, and immutable history. The time gate closes all local sends. A clock reading alone cannot authorize release. Wallet-originated transfers require separate positive evidence.

The six [exchange design claims](../exchange/verification/ic-models.json) reached 70 witnesses and detected 55 deliberate faults. The [trace driver](../verification/traces/README.md) compared all 14 recovery witnesses with native runtime behavior. The [registered Takt settlement](../exchange/src/workflows/settlement/SettlementSafety.tla) remains conditional. Ledger execution, service order and trap rollback are partly modeled or supplied as inputs. This leaves real callback traps, cross-version schema migration and full implementation correspondence open.

The private receipt index rebuilds from the retained Rechain log. Its cost near 65,536 entries is unmeasured. An unavailable archive, ambiguous block or full journal can still keep a claim open. An operator must run the reserve comparison. Unassigned funds can mask a shortage, and automated pausing cannot decide which exits are backed. Independent attribution, governance, fee changes, certified history, verified identities and audited assets are still required. See the [parity register](../PARITY.md) for missing original journeys.

## Short local workload

The [measurements](candidate-workload.json) used 12 unprofiled and two separately profiled installations after the other project suites finished. Each cell below pools three fresh 96-order trials. All 1,152 timed orders and 576 fills completed with no unexpected refusal, timeout or backlog.

| Funded customers | Outstanding requests | Updates/s | Fills/s | p95 latency | Exchange cycles per update |
|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 225.58 | 112.79 | 5.66 ms | 10,169,827 |
| 2 | 6 | 380.93 | 190.46 | 14.21 ms | 10,169,827 |
| 12 | 1 | 195.18 | 97.59 | 6.40 ms | 10,310,900 |
| 12 | 6 | 360.60 | 180.30 | 15.54 ms | 10,310,900 |

The 12-customer burst trials ranged from 341.14 to 374.85 updates/s. These are PocketIC submit, tick and poll timings on one host. The profiles recorded zero outbound calls for order submission, fills, cancellation and sweeps. Pulls and withdrawals each issued one ledger request plus one timer dispatch. Recovery adds history reads only when requested. A 128-order lifetime cap precludes a sustained throughput claim.

## Reproduction and provenance

The [candidate source snapshot](recovery-sources.tar.gz) preserves the application inputs recorded in the manifest. The [release record](recovery-release.json) includes the original and successor identities, 62 native tests, three precision tests, the model results, individual installed receipts, 14 native witness traces and all 14 load tests. The combined check also runs the independent route arithmetic and inventory tests.

From the workspace root with the [local toolchain](../exchange/README.md) available, the original run used these directories.

```bash
bash verification/check.sh \
  multidex/target/check.5oLDzAYC \
  exchange/target/full-design \
  exchange/target/rehearsal.zCcRyq0q \
  exchange/target/exchange-load-EyIDEB \
  exchange/target/paths.CXYode23
```

Source checks bind to exact application files. A later source revision needs a new build, rehearsal and measurement set.
