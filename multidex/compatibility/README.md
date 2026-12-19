# Upstream canister journey checks

[The runner](check.sh) builds the original [MULTI/DEX 1.81.0 source](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec) in a temporary directory. [The scenarios](journeys.mjs) call installed Motoko canisters through bindings generated from the published Candid files. These checks supply expected behavior for [the RSX specification](../MULTIDEX.md). They provide no execution evidence for the Rust implementation. For independent Motoko unit tests and economic vectors, see [the reference suite](../reference/README.md).

## Replay

From this directory, with a copy of the upstream repository at the supplied path, run the following.

```bash
./check.sh /tmp/public-multidex > /tmp/multidex-upstream.json &&
  diff -u reference.json /tmp/multidex-upstream.json
```

The runner uses Git, Bash, Node 24, npm, Mops, Motoko 1.9.0, didc 0.5.3 and PocketIC server 16.1.0. It accepts absolute `MOC` and `POCKET_IC_BIN` overrides. It checks the upstream Mops lock and reuses the [PocketIC client lock](../multidex/test/package-lock.json). Initial package installation can need registry access. The canisters, caller identities, clock advances and upgrades stay in disposable PocketIC instances. There are no real payments, external identity challenges or production deployments.

[Recorded output](reference.json) lists 19 successful groups across two installations, covering 17 distinct groups. Numeric balances use decimal strings of atoms at 100,000,000 atoms per unit.

- **Play.** The unmodified backend and Bridge run the first two groups. These check the four markets, the profile and preferences, five simulated deposit addresses and the refusal to fund an unverified player.
- **Development.** The runner changes only the two deployment-mode declarations in a disposable copy. It repeats the first two groups, then uses upstream controller fixtures for test email binding and price samples. Timers stay paused except during a dedicated dead-man check. Every deposit still uses the Bridge, confirmation and claim. The backend creates its own Archive. The script checks registration, lifetime allowance, duplicate claims, balances and fee history through the canisters.

## Reading the results

| Spec area | Observations on the reference canisters |
| --- | --- |
| §§1.2, 4.1–4.4 | A two-SOL bid at 101 holds 202.202 ICPUSD. Requoting the old price leaves it sealed. A newly published price releases one SOL at 100. The buyer retains 149.90 and one SOL. The seller started with one SOL and no cash, so finishes with 99.95. Treasury and vault each receive 0.075. Cancelling by the original receipt releases no extra money. |
| §§2–3, 8.4 | A simulated withdrawal does not reset allowance. After the SOL mark moves from 100 to 110, all 52 holders who only deposited one SOL have zero profit. A holder beyond the top 50 can still read their own rank. |
| §4.4 | A timed order expires, a bulk pair rests, replacement closes the old order and market-wide cancellation clears both. A separate inactivity timer removes a resting wallet order. |
| §4.5 | A direct sale of 0.5 SOL produces 49.95 ICPUSD. A cross swap over thin destination depth waits for two fresh price samples. The partial result and cash change are detailed below. |
| §§6–7 | An unsuccessful entry leaves a funded pool recoverable. A later financed long opens with debt, closes at the mark and repays the loan. A two-asset LP deposit mints 20,000 shares. Redeeming half pays 49.8 SOL and 4,980 ICPUSD. Insurance rejects an undersized first stake and enforces the cooldown before redemption. |
| §9 | The backend ships events. The caller's prior events appear in the archive. The archive reports intact links and matching head metadata. Same-Wasm upgrades of the Bridge and backend preserve the tested balances, registration, preferences, claim watermark and archive index. |

### Cross-swap difference to preserve in tests

A trader requests up to 0.5 ETH for ICP with partial fills allowed, 5% slippage, 25 existing ICPUSD and L0 fees. A maker bids for 0.5 ETH at 100 and offers only 2 ICP at 10. The upstream result sells 0.2 ETH, delivers 1.99800199 ICP and leaves **24.98000009 ICPUSD**. The sale nets 19.98 after fees. The purchase costs 19.99999991 including fees, consuming 0.01999991 of the existing cash.

The [RSX safety rule](../SAFETY_AND_FAIRNESS.md) requires preserving all 25 ICPUSD. Given the same sale and unconstrained atomic quantity steps, the largest affordable purchase is 1.99600399 ICP. It leaves 7 additional ICPUSD atoms. The upstream values in the JSON document the original behavior only.

## Limits

These are deterministic examples. They cover selected actor paths, including the development equivalents of player journeys. They do not check a real Internet Identity bundle, browser navigation, external oracle responses, liquidation under stress, a live deployment, a schema-changing upgrade or an independent certificate validation. A returned certificate and the archive's own chain report do not establish end-to-end authenticity. Production readiness requires separate evidence.
