# V5 fee collection with the current market

All 25 checks in the [local replay](evidence.json) passed across 16 fresh installs, eight successful KEEP transitions and one expected downgrade rejection. Twenty-three checks use C14 pools and the V5 registry. Two of those install catalog V2. The operator test runs on the V5 receiver alone. The failed downgrade uses a local payout ledger and manual labels. The test ledger charges 2 units for the bank token. These are local PocketIC installations with simulated time.

## Upgrading while waiting to convert

[wait128.mjs](wait128.mjs) fills all 128 routes on V4 with real registry activations. One deposit and a forced sweep establish 257 completed commands. Automatic collection is enabled, and the controller advances manually through all 256 claim sides. A single claim pays 96. The other 255 sides have no funds. During the conversion wait, the controller pauses delivery after callbacks drain and upgrades to V5 with KEEP.

The original and candidate clients read the same 128 routes, 128 tokens and 257 command rows. The test checks the unchanged bank balance and ledger tip before the original 1,800-second deadline. The test clock stops just before the deadline. Calling `advance` returns false and leaves the ledger, route and command records unchanged. After crossing the deadline, the timer completes command 258. Command 259 waits until the next minute. Both clients then help complete the remaining empty conversion checks. The controller disables automatic collection through the old client. After retirement of routes 0 and 127, it receives 96 more from the last route and finishes with a balance of 192 and a history of 385 commands. [Receipt](records/wait128.json) and [observations](records/wait128.log).

## Other checks

| Local results | What the scenario checks |
| --- | --- |
| [Market](records/market.log) and [repeat](records/market_repeat.log) | A new registry pool starts empty. A separate LP funds it. A trade of 20,000 earns 11 protocol units and the receiver gets 9. The catalog resolves the reversed pair, indexes the LP and counts the fill once despite duplicate imports and acknowledgements. |
| [Automatic run](records/wake.log) and [paid before KEEP](records/wake-keep.log) | Policy edits cannot postpone a wake. A 610-second clock jump only advances one side. A manual transfer still requires an explicit controller action. After a V4 withdrawal paid 9 before bookkeeping, V5 reads block 10 and records the existing payout once. |
| [Cancel](records/wake-cancel.log) and [manual transfer](records/wake-manual.log) | Cancelling a two-day delay restores the daily check. A transfer with an unreadable reply stays manual across V5 KEEP. The wrong ledger block fails. Block 7 confirms 30 units once and allows automation to resume. |
| [Settlement](records/settlement.log) and [repeat](records/repeat.log) | Two post-transfer replies are lost. After confirming the original transfers, governance receives 1,177 once. Creator wallet backing remains 21. A transfer alone cannot prove a burn. |
| [Fresh](records/fresh128.log) and [V3 upgrade](records/large.log) | A full page at 128 entries requires an empty tail page. The client sees the exact cursor reach 256, 385 commands and an exit from retired route 127. V3 first refuses a 33rd identity. |
| [Registry conflict](records/race.log), [capacity](records/capacity.log) and [overflow](records/overflow.log) | During a paged read, an approval or retirement makes the receiver reject the mixed snapshot with code 10. A full table rejects a new identity with code 7. A historical exit remains available. |
| [Manual operations](records/operations.log), [timed payout](records/protocol.log), [registry](records/registry.log), [trade](records/rehearse.json), [operator](records/operator.json) and [trace](records/trace.log) | Protected conversion, stale quotes, original payment proofs, dispatch controls, audit access and 28 decoded methods including domain refusals. |
| [V3](records/upgrade_payment.json), [V4](records/payment_v4.json) and [V5](records/retained.json) to V5 | KEEP preserves a committed transfer. Both clients read the matching receipt. |
| [History](records/ring.log) and [downgrade](records/reject.json) | Command 141 settles once before the retained window advances to 142–653. An incompatible V3 root is rejected. The original paused command and stable state survive, then the correct block resolves the command. |

## Recheck locally

These commands check the captured files offline from this directory. They require the original prepared images, historical receipts at the same paths and Python 3.11 or later. No canister starts.

```bash
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B test_verifier.py
```

The [checker](verify.py) pins and reuses the historical [fee](../../journeys14/fees/README.md) and [catalog V2](../../journeys14/market/README.md) verifiers. It checks all manifest outputs and verifies that the generated V4 and V5 client, descriptor, runtime and codec are byte-identical. It compares previously exercised paths against their recorded business outcomes, allowing the V5 candidate hash, named cycle counters and output path to change. The two market transcripts use the V2 controls. The 128-route restart and four timer-specific paths have separate assertions. The [manual transfer](records/wake-manual.log) records the first, quiet and post-upgrade local cycle samples. Its check allows background charges and requires each later sample to stay below half the initial wake debit. The [negative controls](test_verifier.py) require rejection of 30 altered copies even without the archive digest.

For new captures on this host, review [the runner](rerun.py), the [V5 scenarios](../test/) and the [pinned adapters](../../journeys14/fees/), [fresh capacity test](fresh128.mjs) and [delayed restart](wait128.mjs) before running. The runner drives up to four isolated PocketIC scenarios at a time. It uses preinstalled packages and verified local tools, creates a link to the existing test dependencies if needed and writes a new `../target/market-*` directory. The old records remain unchanged.

```bash
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
python3 -I -B rerun.py
```

The initial pilot could not resolve the local PocketIC package. Linking the existing test dependencies into the scenario directory resolved that setup issue. A subsequent pilot and the final V5 build both passed the [delayed restart](records/wait128.json). Only the final V5 records are included here.

The fixed capacity is 128 identities and 512 completed commands. The full sweeps use one funded claim and 126 empty conversions. Settlement covers a funded conversion separately. The test harness preinstalls pools and issues controller actions. These checks cover named local paths only. They leave live provisioning, throughput, durability under sustained load and universal implementation correctness unresolved.
