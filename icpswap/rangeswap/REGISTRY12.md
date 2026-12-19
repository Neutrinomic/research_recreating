# Recover a terminal creator withdrawal

Use this route only after the registry has recorded a definitive refusal of the last available ordinary withdrawal. A delayed or missing reply leaves a pending payment. Check that payment before taking any other action. These instructions cover a local registry with the strict V2 predecessor and the build 12 V3 successor.

## Owner journey

1. Read your authenticated `wallet`, `growth_capacity` and last ordinary `operation`. Return any ready passcode at its original price. Resolve outstanding funding, activation or withdrawal receipts using the original methods. As long as an ordinary withdrawal remains possible, use `move_funds` route 3.
2. Query `exit_status()` as the owner. An absent result means there is no eligible funded record to inspect. The registry checks a terminal wallet, a refused full-balance withdrawal, no remaining ordinary attempt or unresolved transfer, no remaining rights and a balance greater than the current fee. This also handles the last ordinary ID being `u64::MAX`. The usual path consumes four terminal ordinary attempts. Migrated histories can have fewer available IDs.
3. On code 0, review the exact registry, owner, pinned manager ledger, gross wallet debit, fee, net payment to the owner's default account, policy revision, refusal anchor and recovery sequence. Choose an expiry in Unix nanoseconds after registry time and at most five minutes ahead. Request ICRC-21 consent for those exact Wire bytes. A preview grants no authority or capacity. Save the signed terms durably under the registry, owner and recovery sequence before sending.
4. Sign `withdraw_exit(owner, sequence, ledger, gross, fee, revision, anchor, expires)` with `sequence = next_sequence` and `gross = available`. The canister checks the authenticated owner and all terms again, reserves the entire gross debit and makes one ledger call. No controller or third party can choose a different destination or withdraw on the owner's behalf through this method.
5. Read `exit_receipt(sequence)` under the same identity. Exact replay returns the original receipt, including after expiry. A changed field conflicts. An accepted call has code 0. Check the separate receipt state before displaying payment as complete.

| Receipt state | Action |
|---|---|
| 1, pending | Keep the gross balance reserved. Use `reconcile_exit(sequence, block)` with an optional ledger block index. The index is a hint. The registry verifies the original transfer details on its pinned ledger and accepts only unused evidence. A failed lookup leaves the receipt pending. The fixture also supports a lookup without a hint. |
| 2, paid | Display the verified ledger block, including block zero. Keep the receipt and stop. |
| 3, refused | The gross debit has been restored exactly once. Refresh status and request new consent when the cooldown ends. The prior signature cannot authorize another attempt. |

For a lost ingress reply, inspect the saved sequence first. Keep the original argument bytes. Never change sequences to resolve uncertain delivery. Reconciliation checks evidence without sending a payment. The existing `operation` and `operations` endpoints remain the history of the ordinary requests. Recovery receipts use their own sequence beginning at 1. The creator helper lives under `services/creator/exit12`.

| Status or admission code | What to do |
|---|---|
| 1 or 2 | Inspect the prior receipt and reread the current terms. Stale fees, a bad expiry or a mismatched anchor require fresh review. |
| 3 or 8 | Check the registry, caller and sequence. Other owners' receipts are private. |
| 4 or 5 | Wait for a valid ledger configuration or a fee below the available balance. Fee changes require the authorized registry refresh. |
| 6 | Check pause, rights, ordinary capacity and pending receipts. A payment with an unknown outcome cannot start a second dispatch. |
| 11 | Wait until `retry_after`. The first delay is 60 seconds from ordinary dispatch. Further protected attempts require 15 minutes after the preceding refusal. Each shared attempt requires 24 hours after the preceding refusal. |
| 12 | This route has exhausted both the owner's protected allowance and the shared pool. Preserve the receipt and escalate the outstanding balance to operations. There is no administrative transfer or automatic rollover here. |

## Storage and upgrade contract

The first 16 supplemental attempts belong to each of 1,024 funded owners. Another 5,600 are shared in admission order. An owner who consumes shared capacity cannot use someone else's protected slots. Availability can change between a query and admission. No pending payment can consume another slot for its owner. Attempt state uses two persistent indexes, by owner and sequence and by owner's latest sequence. The memo is the eight ASCII bytes `rsxext01`, then the global admission ordinal and owner sequence as two big-endian unsigned 64-bit values. The treasury stamp covers ordinary and supplemental admissions so intervening recovery invalidates a stale balance probe.

The [budget check](services/registry/proof/TerminalExit.smt2) reserves 37,888 ordinary rows, 21,984 supplemental rows and at most two actions per row. An additional 11,328 actions remain reserved for the other registry operations. The combined bound is 131,072 records or 393,216,000 bytes at 3,000 bytes per journal entry. The configured payload limit is 2,048 bytes. These are conservative accounting assumptions. The SMT check tests arithmetic and protected capacity. It does not certify heap growth, future serialization or unlimited retention.

Upgrade V1 to the [strict V2 registry](evidence/registry11.json) before this V3. Pause and preserve the original state. Use KEEP and retain all evidence until verified. The V3 converter checks V2 counts and moves existing Store handles, Reactor and Rechain without scanning all rows or rebuilding the journal. It trusts the valid V2 projection. The new indexes start empty. All 55 original expanded Wire methods remain unchanged and the four recovery methods are additive. Existing action encodings retain their original order. The three appended actions are `RecordTrailUpgrade`, `Exit` and `ExitReply`.

For the build 12 pool transition, first verify the management controller set and the evidenced deployment history in [rotation](services/registry/src/rotation.rs). Governance records an already completed upgrade. Supported deployment pairs are `candidate11 → upgrade1112`, `upgrade1011 → upgrade101112` and `upgrade911 → upgrade91112`. The oldest path retains both ordered intermediates from candidate 9. Use `candidate12` for fresh build 12 enrollment. An unavailable deployment history, wrong issuer, missing intermediate, controller drift or mismatched module leaves the old pin in place.

## Recheck preserved local evidence

Run from `rangeswap/` with the original absolute paths, archives, exact PocketIC reports, [reviewed verifier](tools/qualify_registry12.py) and earlier registry evidence. The verifier checks the strict predecessor evidence, archived inputs and compiled outputs, ten pool manifests, 32 scenario receipts and their logs. It executes only the pinned local Python verifiers. It never executes archived files. The default checks current service files too. Use `--historical` after later development.

```sh
set -eu
base=$PWD/target/reg11-strict/release/build/registry.manifest.json
image=$PWD/target/reg12-strict/final/build/registry.manifest.json
cdk-rsx verify "$image"
cdk-rsx upgrade preflight --baseline "$base" --candidate "$image"
python3 -I -B tools/qualify_registry12.py | cmp - evidence/registry12.json
python3 -I -B tools/qualify_registry12.py --historical | cmp - evidence/registry12.json
```

| Evidence | SHA-256 |
|---|---|
| Strict V2 Wasm | `17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a` |
| Exact V3 manifest | `d289598c75a2256960970f8fcfee65602f24e4dcca771abd41ab85ec1b4d3669` |
| Exact V3 Wasm | `617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb` |
| Isolated plan at `target/exit12-reg/gate6/report.json` | `3a9c9d2062fd52b5526cf433115bce5ebb0b9c77b01588b6700bd0a87a091f47` |
| [Combined evidence](evidence/registry12.json) | `898fa940ebbfdd814e55f5c81334eb723dfe3e22c82f1560c29c76270df20351` |

The isolated RSX plan built Wasm `d9329240a15594a4040bed2e1b61382e6c7dc948e16dea0ae370ca351200702b`. All 178 plan input hashes and four external fixture inputs match the exact build. Its 105 checks cover 16 bounded models, 63 expected fault detections, 50 native tests in one command, a build and 24 installed checks. The terminal model explored 279 states with five witnesses and ten controls. The isolated plan and the exact installed receipts are separate evidence. The earlier run `gate5` stopped at an incorrect same-hash test expectation. The corrected test expects invalid input for a same-hash upgrade. The exact build was repeated with this correction and the Wasm digest stayed unchanged.

The exact runs include 30 successful scenarios and two rejected KEEP attempts. Direct V1 to V3 and strict V2 to a deliberately incompatible isolated V3 image both preserved stable state. Operators manually resumed the originals and resolved pending payments. These cases demonstrate recovery after rejection. A downgrade after a successful conversion remains untested.

- The full migration began with 32,768 ordinary admissions, 1,024 funded owners and 1,024 outstanding rights. An old client observed the pending final ordinary withdrawal and resolved block 2054. The 1,024 owners received 6,152 atoms in total. The registry ended with zero physical balance and 36,880 records. Wallet and history digests matched the strict V2 control. The post-upgrade sweep used 45,934,845,234 registry cycles, 0.86% above that local control.
- The quota trace recorded 16 protected and 5,600 shared refusals for one owner. A second owner still received a protected payment. The first owner's eight atoms remained backed and credited but inaccessible through the exhausted route. The trace advanced 5,601 simulated days, so dividing its cycle total by the number of attempts would misrepresent transaction cost.
- The race test accepted verified evidence before a delayed callback. A separate payment completed during a pause. Each successful transfer produced one payment and two journal entries.

## Rehearse again locally

Use the [local prerequisites](services/registry/README.md) with the pinned CLI, TLC, PocketIC, Z3, ledger fixture and offline dependencies. Review the [verification plan](services/registry/proof/verification.toml), all referenced commands and imports, and the [scale](services/registry/test/exit-scale.mjs) and [quota](services/registry/test/exit-quota.mjs) scripts before running. Start in `rangeswap/`. Keep previous evidence intact. This example writes to a new temporary directory and enables only PocketIC runs.

```sh
set -eu
root=$PWD
out=$(mktemp -d "$root/target/exit12-local.XXXXXXXX")
base=$root/target/reg11-strict/release/build/registry.manifest.json
image=$root/target/reg12-strict/final/build/registry.manifest.json
export RANGESWAP_POOL_DIR=$root/target/candidate9
export RANGESWAP_POOL_SUCCESSOR_DIR=$root/target/upgrade910
export RANGESWAP_POOL_FRESH_DIR=$root/target/candidate10
export RANGESWAP_C11=$root/target/candidate11
export RANGESWAP_U1011=$root/target/upgrade1011
export RANGESWAP_U911=$root/target/upgrade911
export RANGESWAP_C12=$root/target/candidate12
export RANGESWAP_U1112=$root/target/upgrade1112
export RANGESWAP_U101112=$root/target/upgrade101112
export RANGESWAP_U91112=$root/target/upgrade91112
export CARGO_TARGET_DIR="$out/cargo" CARGO_NET_OFFLINE=true
cd services/registry
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$out/plan"
z3 proof/TerminalExit.smt2
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/run"
for name in exit exit-race exit-quota
do
  cdk-rsx test --artifact "$image" --scenario "test/$name.mjs" \
    --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json"
done
for name in exit-keep exit-scale rotation12-direct rotation12-single rotation12-linked
do
  cdk-rsx upgrade rehearse --baseline "$base" --candidate "$image" \
    --scenario "test/$name.mjs" --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json"
done
cdk-rsx upgrade rehearse --baseline "$image" --candidate "$image" \
  --scenario test/exit-keep.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/self.json"
```

Expect Z3 to return `unsat`, `sat`, `unsat`, `sat` for the two bounds and deliberately weakened controls. These models assume an honest single-dispatch ledger and abstract valid instructions, time and membership. No unconditional liveness or universal implementation proof follows. Fee changes, insufficient balance, inaccessible ledger evidence, finite lifetime budgets, storage and cycle funding still matter. The local fixture does not establish mainnet readiness.
