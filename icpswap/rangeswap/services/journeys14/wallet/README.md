# C14 and V5 headless wallet replay

[Local evidence](evidence.json) covers two independent runs of the
[J9–J16 wallet suite](../../journeys13/wallet/README.md). Each passed
37 Node tests and nine fresh PocketIC scenarios. Each pool used for trading
was installed unseeded and admitted through the registry. The logs and
wallet journals stay in `target/accepted` and `target/repeated`.

| Image | Wasm SHA-256 | Manifest SHA-256 |
| --- | --- | --- |
| Candidate 14 | `ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369` | `98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a` |
| Registry V5 | `be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf` | `4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1` |
| Local ledger | `cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b` | Fixture |

## Reproduce offline

Use the original checkout and retained artifacts. Review [the runner](run.mjs),
[handoff](handoff.mjs), [verifier](verify.py), [archive checker](../../owner-activity/verify_archive.py)
and [pinned scripts](inputs.json) before use. From this directory, check
the stored results with Python 3.11 or later.

```sh
python3 -I -B verify.py | cmp - evidence.json
```

For fresh runs, use Node 24.22.3, cdk-rsx 0.1.5, the recorded local PocketIC
executable and preinstalled dependencies under `test`, `services/registry/test`,
`services/creator` and `services/liquidity-client`. Choose two unused lowercase
names. Each run creates a private fixture directory and refuses to overwrite it.

```sh
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export CARGO_NET_OFFLINE=true npm_config_offline=true
node run.mjs replay1
node run.mjs replay2
python3 -I -B verify.py --runs replay1 replay2 | cmp - evidence.json
```

The runner invokes `cdk-rsx verify` for V5. The C14 compiler directory was
restored to C13 after the original verification. For C14 both scripts use
the [historical archive](../../owner-activity/archive.json) and its read-only
checker with `--archive-only --logs target/build-a663kpx2` under owner-activity.
This checks the archived build inputs, outputs and original verification
record. A new compile against the restored directory would use different inputs.

The verifier compares all 62 source and staged pins with the earlier lock.
Fifty are unchanged and twelve identify the two new images and generated
interfaces. Five installed scripts are byte-identical. Reversing only image
digests and the console version label reproduces the four remaining historical
script hashes. The 38-entry creator pin adapter is checked separately. For
each run the verifier reads TAP totals, case reports, logs and four wallet
outcomes and compares the resulting summary with the earlier receipt. The
two summaries must also match byte for byte. The verifier adds manifest and
comparison details to the summary and writes the result to standard output.

## Observations

- **Creator handoff.** The creator recovered a lost activation reply,
  staged one token, approved the other and minted position 1 on creation
  14. Debits were 2,825 and 12,000 atoms for 973,636 liquidity. The pool
  remained in restricted mode and denied a second wallet.
- **Funding and positions.** Recovery covered two tabs, a restart and
  lost replies. A 667,700 quote produced 666,201 liquidity above the signed
  floor of 661,023. The owner increased liquidity, collected fees, reduced
  liquidity, approved and transferred a position. Recovery after the lost
  transfer reply advanced the approval version exactly once. A one-sided
  order locked its position until cancellation.
- **Execution and replacement.** A separate order executed before the
  planned cancellation. Automatic request 4 invalidated both unsigned plans.
  After creation 15 replaced creation 10 for the same pair, the wallet
  recovered the original payout by block 12 and closed the old range.
  Both pools issued a distinct position 1.
- **Creator, authorization and consent.** Staged and approved funding,
  competing creators and original-price returns ran through V5. The tests
  compared exact Wire bytes and both ICRC-21 displays for twelve approved
  submissions across six methods. Previews left state unchanged.
- **Indexed history and recovery.** The indexed client checked 261 receipts,
  high request numbers and activation. A separate registry and ledger test
  recovered one net payment after four ordinary refusals, sixteen protected
  refusals and two lost replies.

## Boundaries

The historical creator example supplies 8 and 6 display decimals. Both
fixture ledgers report 8. The LP client refused that mismatch before funding,
then used 8 and 8 with a reversed price of 0.25 and a range of 0.248–0.252.
The [legacy creator client](../../creator/client.mjs) also limits ordinary
admissions to 128 and total admissions to 256. The indexed case exercises
the [growth client](../../creator/growth/client.mjs) against V5's reported
capacity. New sessions use the [pricing client](../../creator/pricing/README.md),
which has separate coverage.

These local checks use simulated principals, disposable journals and injected
ledger faults. They leave live signing, cross-device persistence, external
ledger behavior and eventual settlement unverified. Deposits and mint commit
separately. An unknown outcome may need independent receipt evidence.
