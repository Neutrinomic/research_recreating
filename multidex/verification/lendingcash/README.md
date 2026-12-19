# Debt-free cash in the LP vault

**Local design check only.** [LendingCash.tla](LendingCash.tla) covers a quote-only branch of [Earn, §7.2–7.3](../../MULTIDEX.md#72-deposit-or-redeem-lp). It models an LP claim on unloaned ckUSDC in an internal vault. It gives the venue no authority to lend, transfer externally, spend other collateral or promise a yield. None of E-01, E-02 or E-03 is complete on this evidence.

## How to reproduce

From the repository root with the pinned CLI 0.1.5, Java, Python and the cached TLC 1.7.4 JAR, run

```sh
bash verification/lendingcash/rehearse.sh
```

[The checker](check.py) runs TLC on the IC target and verifies the reviewed module, runner, configuration and JAR digests, exact witness steps and fault traces, and an empty search queue. It compares with [summary.json](summary.json). The script then runs the [RSX plan](verification.toml) offline in a fresh temporary directory. This second pass independently checks all witnesses and the trap control. It expects a design-only result with application correspondence unresolved. Neither pass installs a canister or contacts a subnet.

## What customers authorize

Two funded seats have separate order holds, payout locks, segregated pools and wallet balances. Only available cash can be reserved. The caller supplies one owner-scoped key per intention. Switching seats with the same numeric key selects another namespace. Changing terms under an occupied key fails. An exact repeated request recovers its pending status or immutable terminal result. A dropped response grants no further spending authority.

1. Reserve a quote deposit and keep its gross amount outside the vault until decision. The owner still owns that cash. Only one deposit can be pending per seat.
2. Consume a trusted price decision for the BTC admission market. A dispatch at submission or a pending jump leaves the reservation pending. A cancellation at two seconds is refused. At three seconds the fixture permits cancellation with no in-flight guard. At 300 seconds expiry refunds even if the mark would otherwise qualify. A pause blocks new deposits and refunds a reserved deposit on a fresh decision.
3. On decision, recheck supply, value, free cash, minimum outputs and share issuance. When an earlier investor burns the last shares before the next mint, reapply the first-mint minimum. A rejected or cancelled request releases exactly the original reservation. A trapped decision preserves the pre-message reservation.
4. Redeem from the signed-in owner's unlocked LP. Only cash is held, so there is no noncash market to wait for. The model combines burn admission and resolution in a single update. It checks both possible full-exit orders at every reachable prefix, including paused and journal-constrained states. A partial exit requires ordinary journal capacity. Each funded holder reserves a full exit. Each staged deposit reserves its resolution and a possible new full exit. Budget is measured **after** the existing 1,024 recovery records and funded collateral pool rights.

The model assumes authenticated entry, trusted dispatch and controller facts. Its price outcomes summarize timing evidence. It does not implement dispatch, breaker certification, simultaneous fetch guards or an oracle. A later implementation must bind each decision to its concrete request, caller, amount, limits and authorization. A status query by another owner can never reveal the first owner's receipt.

## Arithmetic and proposed protections

The upstream reference is commit `087d668bfece20ccdc0646e284c55848b8d407ec`. See `src/backend/main.mo` at lines 18353–18557, 19959–20000 and 21594–22131, and the functions `mintAmount`, `feeMultiplier` and `redeemLeg` in `src/backend/lib/VaultMath.mo`. The [Motoko comparison](../lendingreference/) and [integer checks](../lendingbounds/) cover different evidence from this bounded timing model.

- Let `H` denote cash holdings, `S` total shares and `V` the proposed contribution. Net value equals H. There are no locks on LP, no loan receivables and no impairments. Existing cash weight is 100% and a cash deposit leaves it unchanged. It does not worsen concentration. With a 50% target the midpoint discount is 10% after genesis.
- Supply starts empty. Require at least 1,000 whole units on first mint and issue one share atom per cash atom. Subsequent deposits require 10 whole units unless using all available cash. Compute `E = floor(9 V / 10)` and `raw = floor(E (S + U) / (H + U))`. The virtual offset U is **one whole unit**.
- As a proposed protection, cap subsequent minting at `min(raw, floor(V S / H))`. The cross-product test `minted × H ≤ V × S` protects existing holders from dilution. At the model's coarse precision, minting 1,000 then burning 999 leaves 5 cash backing 1 LP. A deposit of 10 would then receive 3 LP by the original formula. The cap permits 2 LP. The deliberate `dilution` fault restores the original formula and fails this case.
- Reject zero issuance and any operation leaving its owner with exactly one LP atom. This **proposed** restriction removes holdings whose full payout could round to zero. A two-atom minimum nonzero holding suffices in this model because H ≥ S. Enforce optional minimum shares and immediate cash-equivalent output for the new shares at settlement, and minimum cash for a burn. The model includes an independent refusal witness for each floor. User-visible quotes should bind explicit reviewed floors, including when a displayed estimate has changed.
- Burning x pays `floor(249 x H / (250 S))`, keeping 40 basis points with a single rounding. Reject a zero payout. The last burn sweeps residual cash to treasury. This models the original fee destination for comparison. **Fee policy remains open.** At the reduced precision, a sole owner's one burn of 1,000 LP pays 996. Two burns of 500 pay 498 and 499.9. The second benefits from fees retained after the first. The optional separate fee reserve in [the arithmetic checks](../lendingbounds/) changes that incentive and payout rounding. No split-independence or economic fairness guarantee follows from this model.

Upstream uses 10⁸ atoms per unit. The proposed ckUSDC implementation would use 10⁶ cash atoms per unit and an equally scaled LP grid. TLC uses **10 atoms per unit** for both to keep products in signed 32-bit range. The second owner may spend all 9.9 on that grid, obtaining 8.9 LP. Those amounts illustrate rounding on this grid only. `Net` subtracts a ceiling before division. `Quote` independently splits the numerator into quotient and remainder. Both compute the single-floor burn without overflowing TLC.

## Evidence and limits

The reviewed search covers 269 distinct states, 28 ordered reachable traces and 27 deliberate faults. It combines fixed business scenarios with all relative orders of two requests, their eligible mint or cancellation decisions and a pause in a small race. It checks cash including reserves and treasury, ownership, LP supply, exit capacity, replay and the unchanged five-ledger frame. The existing reserve and maker owners participate in Rechain dispatch. Neither should change when moving internal cash. `ICRules!Commit` rolls back a trap after dispatch, and `ICIngress` discards a completed reply and checks duplicate induction. Every committed history must replay from the original owner data.

The model provides neither a bound on response time nor a proof that a pending operation will eventually run. It excludes other outstanding requests, true basket positions, a lending market, yield, loan lock release, liquidations, insurance, mixed decimal conversion, real login and controller checks, public deployment and installed Rust behavior. A later build still needs full-width arithmetic tests, reserve audit integration, request recovery after restart and upgrade, installed trap and replay tests, and an explicit choice of exit fee policy.
