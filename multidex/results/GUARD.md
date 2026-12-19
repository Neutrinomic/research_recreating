# Reviewing a limit on the local ICRC exchange

**Public release is on hold.** The [v14 build](../exchange/artifacts/guard/exchange.manifest.json) uses PocketIC principals and five independent valueless ICRC ledger instances. Its [case register](../PARITY.md) still has 24 locally verified cases, 65 partial cases and 17 open cases. No public asset conversion, ledger profile or deployment authority is established.

## Try it locally

After [local setup](../exchange/README.md), run this command from the workspace root.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs --guard
```

The launcher explicitly opts the exchange into one synthetic USD tick per test ckUSDC tick. It supplies test publications for all four markets. The conversion stays active when publishers rotate or the image is upgraded. Unconverted installations keep the old policy. An installed price service on its own grants no pricing authority.

For the guarded profile, every fresh numerical limit must lie between one hundredth and one hundred times the accepted mark. If the limit would cross the best live opposing price, it must also be within 5% of the mark in either direction. A quote exactly on a boundary passes. A pending breaker candidate cannot replace the last accepted price. Observation age of 180 seconds passes. One nanosecond later the publication is stale and the market cannot accept new risk. Cancellation, recovery and withdrawal stay available.

## What happens to a replacement

| Observation | Customer outcome |
|---|---|
| A different best opposing price or a new publication since review | Request a fresh review. The replacement leaves the original alone. Expiry or a publisher reset may independently release it. |
| Mark 10, opposing ask 10, approved bid 10.50000001 | The original is cancelled and its unused hold is released. The successor is refused with code 26. The exchange retains a private receipt. |
| Same market, approved bid 10.50 | The price check passes. Funding and queue eligibility still apply. In the [staged browser run](../verification/guard-browser.mjs) the order filled later at 10. |
| Missing update reply | Check the saved receipt and price evidence. Do not send a second instruction or assume the old order is still open. An empty lookup leaves the outcome unresolved. |
| Deadline code 12 | Read the cancellation flag. A deadline already elapsed at admission stops the replacement. A still-future window that does not fit the staged policy may be refused after cancellation. |

The customer can always choose ordinary cancellation instead. Replacing forfeits the parent's remaining priority. A guarded approval binds the epoch, publication round, mark and opposing price along with the order terms. It does not fix the identity of the maker or depth available at that price. See the [customer contract](../MULTIDEX.md#review-a-limit-against-the-mark) and the [RSX owner and reducer map](../exchange/DESIGN.md#price-authority-and-replacement-review).

## Evidence from the local candidate

The [manifest](../exchange/artifacts/guard/exchange.manifest.json) has SHA-256 `addf458c17b19165dd8b62e2b3b44b88fa46e24619f9870855292ebbe63891cf`. The installed Wasm has SHA-256 `99c7e34ba4502a371b78e5cc40a6b80bae8ef02ffba8c07bab512bdf52b9df93`. All 84 prior Wire methods retain their schemas. Two queries and three updates add the [guarded profile](../verification/guard/PLAN.md).

- The [installed order and swap checks](../verification/guard-orders.mjs) measured ten updates with no outgoing call. Seven fills generated 83,998 ckUSDC fee atoms. A protected withdrawal paid 1,003.963 test ckUSDC once while the price was stale. The fixture pauses scheduler dispatch while measuring those updates. It does not measure continuous subnet throughput.
- [Six replacement decisions](../verification/guard-trade.mjs) replayed after rotation. Changed terms conflicted. A one-atom shortfall and three price refusals conserved wallet balances.
- The [immediate browser check](../verification/guard/immediate.mjs) recovered a lost reply. The [staged browser check](../verification/guard-browser.mjs) retained a pending marker through a mismatched read and recovered both missing responses.
- [Changed and repeated KEEP](../verification/keep-guard.mjs) preserved three legacy decisions and four new decisions. A rotated epoch returned a waiting hold once. The older endpoints still replay prior outcomes.
- The [guarded rollback exercise](guard-guarded-traps.json) interrupted seven steps on a full 128-slot queue. Recovery preserved both wallets, a withdrawal lock, a funded pool and all five ledger histories. One valid placement and one cancellation-only decision left 127 staged limits.
- Three [accessibility runs](guard-accessibility.json) used a private AT-SPI session and eSpeak NG. The resting order and cancellation generated one announcement each. Price-warning expiry remained silent. These runs cover that keyboard route only.

## Model scope and open risks

| Local check | Distinct states | Witnesses | Deliberate faults detected |
|---|---:|---:|---:|
| [Price arithmetic and replacement consent](../verification/priceadmission/model/README.md) | 90 | 27 | 37 |
| [Activation, publisher rotation, upgrade and replay](../verification/guard/activation/README.md) | 347 | 20 | 15 |

The [compiled Rust comparison](../verification/guard/bands.py) matched 1,514 positive-mark observations from the original Motoko predicate and 330,752 arithmetic cases. On the ten inputs with missing or zero marks, the original skipped the check. The activated local profile stopped the instruction. [Native integration](../exchange/src/venue/tests/guard.rs) also replayed 18 economic actions without reading live prices.

**The check applies to the submitted price.** On upgrade a bid at the 120 mark filled at an older maker's authorized 105 ask. The rule cannot guarantee execution within 5% of the current mark. Actual market-order slippage, multi-pass execution and AMM quotes remain [separate journeys](../verification/marketconsent/REFERENCE.md). Two-leg numerical limits are validated on both books at submission. An exact cross-swap estimate on the desk cannot guarantee admission.

Ordinary order records retain the binding marks. Their histories cannot independently prove publisher freshness. Replacements retain additional evidence, including observed and applied times. A full history has up to 65,536 actions, and the maximum rebind cost remains unmeasured. Model checks cover finite schedules and specific faults. They do not prove all Rust or Wasm behaviors, the independence of publishers, ledger solvency outside the fixtures or readiness for public money.
