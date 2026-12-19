# Investigate a creator or treasury payment

Registry V6 adds one query, `manager_log`, to the 59 existing V5 Wire methods. It reads committed registry actions from the existing private Rechain journal. The [governance reader](review/reader.mjs) can display requests, current states and ledger confirmations together. The reader has no signing, settlement or retry operation.

**Local candidate only.** All installations used disposable PocketIC state. The [evidence](evidence.json) covers the exact [V6 manifest](target/exact/build/registry.manifest.json) and the [pinned V5 predecessor](../../target/reg14-strict/final/build/registry.manifest.json). It does not establish production readiness.

The [PasscodeManager comparison](PASSCODE.md) maps all 13 original methods to their V6 counterparts. Two fresh runs reconstructed both owners’ balances from the journal, including three passcode returns and one treasury payment. The 13 spendable units matched the ledger.

## What to do when a reply goes missing

1. Select the registry where the request originated. Pin its manager ledger and governance principal. Bind `call` to that registry’s generated V6 client. Use a transport that authenticates both the service and the signer. Each principal here is its `Uint8Array` representation.
2. Start with a short window. Use the original owner, kind and ticket to find an ordinary operation. A supplemental withdrawal uses the owner sequence and a separate global ordinal. The treasury uses its own ID. Owners can both have request 1, and all three namespaces can contain the same number.
3. Read `phase` for the event and `state` for the operation at this revision. A prior admission remains an admission even after a later confirmation. A debit with no definitive reply remains unresolved. Check the original receipt before any separate reconciliation.
4. Discard the displayed history when the active identity changes. A stale page means the head moved during the review. Start again from the first page. Cancel a long review with an abort signal. Cancellation suppresses the result, including after an in-flight query returns.

```js
import { reviewLog } from './review/reader.mjs';

const result = await reviewLog({
  registry, ledger, governance,
  signer: async () => activePrincipal().toUint8Array(),
  call: registryQuery,
  count: 16,
  limit: 8,
  signal,
});
if (result.status === 'ready') {
  showHistory(result.entries, {revision: result.revision, olderOmitted: !result.complete});
} else {
  clearHistory();
  showMessage(result.message);
}
```

The application supplies the bindings and display functions above. See the [installed reader scenario](review/scenario.mjs) for a complete query adapter. The reader checks the active principal before and after each request and returns no rows on failure. Callers must also clear their previous screen. A signer switch away and back between observations cannot be detected by polling alone.

| Observation | Interpretation and next step |
| --- | --- |
| Pending admission | The ledger may already have executed. Inspect the original [ordinary](../creator/recovery/README.md), [supplemental](../creator/exit-recovery/README.md) or [treasury](../receipts/revenue/README.md) receipt. Never submit another transfer on this observation. |
| Confirmed monetary response | The registry recorded the selected ledger block. Block zero is valid. Check owner, direction, amount, fee and memo in the original receipt and trusted ledger history. |
| Refusal | Check the original request and resulting credit. A rejected transfer has no ledger block. |
| Passcode, existing pool or activation | Inspect the original issue ticket and price. Returning a code credits the internal wallet. An activation result records no payment. |
| Governance action | Only the action category and journal metadata are visible. Use the target’s governance receipt for details. |

The upstream [public log](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/PasscodeManager.mo#L328) retains 5,000 text entries. V6 intentionally restricts cross-owner information to the configured governance principal. Controller status, staff roles and ownership alone do not grant access. Owners retain their ordinary private history. This view counts all committed actions including management changes. It excludes failed attempts without a commit, raw ledger errors, wallet balances and allowances. The [specification](../../../SPEC.md) and [Wire contract](DESIGN.md) describe this difference.

`count` defaults to the most recent 5,000 events. Zero returns the header only. The upper bound is 131,072. Each result runs oldest to newest, even when it begins with the resolution of an earlier request. A suffix cannot enumerate every pending obligation. A complete journal is still a registry observation, with no independent proof of solvency, ledger non-execution or freshness. Pinned tips and links detect inconsistent pages. This mechanism assumes a trusted registry and authenticated queries.

## What was checked

| Local check | Result |
| --- | --- |
| [Design](target/initial/report.json), [final design](target/design/report.json) and [combined plan](target/checked/report.json) | Events visited 88 states and Pages visited 138. All 16 witnesses were reached, and all 20 deliberately weakened controls failed as expected. The combined plan passed 37 checks. [Z3](proof/Window.smt2) checked page bounds through 131,072 and a counterexample to an off-by-one cursor. RSX reports universal implementation correspondence as unresolved. |
| [Native tests](target/checked/native.log) and [reader tests](target/unit.log) | All 54 existing Rust cases, four new projection cases and 73 Node cases passed. Tests read five generations of saved registry actions, distinguish block zero from an activation placeholder and reject inconsistent pages and payment states. |
| [V5 to V6 KEEP](target/checked/exits.log) and [reader interruption](target/review.log) | Two original payments at blocks 7 and 8 settled with the ledger height still 9. Two owners used the maximum request number. An intervening settlement invalidated the second page and no partial history escaped. |
| [Price and fee changes](target/checked/prices.log) | The passcode price rose from 3 to 5 and the fee from 2 to 3. Returning ticket 7 used its original price. Confirmation used the original block 6. |
| [Treasury](target/checked/treasury.log) and [reader](target/spend.log) | Seven non-governance identities were denied. Reconciliation through the old client confirmed the original gross 3, fee 2 and net 1. The registry retained 13. A pending transfer was visible before resolution. |
| [Other installed checks](target/checked/) | Four populated KEEP tests and five fresh installations in the plan covered interrupted installation, controller changes, exit races, key reuse and retirement. The [C14 control test](test/manager-controls.mjs) requires authenticated history on the pinned build. Six batches produced 30 administrative events and three treasury outcomes included one refusal. The two reader rehearsals above ran separately. |
| [Window](target/checked/window.log) | After 2,500 issue-and-return pairs, the default window returned 5,000 events in 625 queries. The largest measured page was 1,412 bytes. An explicit full read recovered all 5,016, with eight atoms still backing the wallet. This is a sample of one event mix. |
| [Regression matrix](target/regression.json) | All 30 earlier checks plus two C14 controls matched their original reports and logs after artifact and output path substitutions. These were 29 fresh installs and three V6 self-upgrades, separate from the V5 upgrade tests. |
| [Registered ledgers](registered/README.md) | Five C14 cases passed twice on fresh V6 registries. An archived deposit credited 100 once. An unresolved withdrawal retained 198. Eight altered evidence samples were rejected. |
| [Four-service market](market/README.md) | Two fresh runs connected registry V6, C14, fees V5 and catalog V2. A 20,000-unit trade earned 11 protocol units and paid 9 after fees. Repeated ingestion and acknowledgement left one fill. |

For a short review use a limit of eight. At a depth of 144 recorded actions, reading 16 recent events required two requests and 6.53 million query instructions. One event per page required 16 requests and 19.50 million instructions. The [local profile](profile/README.md) covers 896 completed reviews. Concurrent reads needed 373 internal busy retries. Ordinary runs may have reused cached results. The traces show nonreplicated query work. They do not measure mainnet fees or capacity.

The [archive checker](verify.py) streams both exact source archives. It ties the new build to 709 inputs and 19 output artifacts and checks the embedded V5 files. The historical Rust delta is a module declaration plus [the query](src/book/activity.rs) and [its tests](src/book/activity_tests.rs). Storage, financial reducers and replay semantics stay unchanged. Installed Wasm grew from 2,792,982 to 2,887,013 bytes. The initial memory size remains 31,522,816 bytes. The checker rejects 16 altered evidence samples.

## Repeat the local checks

Use the original prepared paths, pinned [SDK and PocketIC tools](../../README.md#run-the-local-pool), the existing Node dependencies from `../registry/test/node_modules` and the retained build tree. Review the [runner](stage.py), [plan](proof/verification.toml), [matrix](regress.py), [checker](verify.py) and [registered runner](registered/verify.py) before use. From this directory these commands verify retained evidence without starting a canister.

```bash
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --quiet --strict --check SHA256SUMS
python3 -IB stage.py --verify-only
python3 -IB verify.py
python3 -IB profile/verify.py
```

To exercise the final code again, use the same local setup and a fresh output directory. Both `test/node_modules` and `review/node_modules` point to the existing registry test dependencies. The CLI starts Node in each scenario directory. The plan resolves the pool path from there.

```bash
set -eu
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate14)"
out=$(mktemp -d "$PWD/target/repeat-XXXXXXXX")
cdk-rsx proof doctor --pocket-ic "$POCKET_IC_BIN" --tlc-jar "$TLC_JAR"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$out/checked"
node --test review/reader.test.mjs
for name in manager manager-repeat; do
  cdk-rsx test --artifact target/exact/build/registry.manifest.json --pocket-ic "$POCKET_IC_BIN" \
    --scenario review/manager.mjs --output "$out/$name.json"
done
cmp "$out/manager.json" "$out/manager-repeat.json"
for name in scenario treasury; do
  cdk-rsx upgrade rehearse --baseline ../../target/reg14-strict/final/build/registry.manifest.json \
    --candidate target/exact/build/registry.manifest.json --pocket-ic "$POCKET_IC_BIN" \
    --scenario "review/$name.mjs" --output "$out/$name.json"
done
```

For the initial build in a separately prepared workspace, the design-only checks precede `python3 -IB stage.py`. The stage creates `target/exact` once in an offline Bubblewrap namespace and preserves V5’s compiler paths. The matrix's `--run` mode likewise requires a new `target/regression`. Keep retained evidence separate. The first local trial found a test working-directory error and an outdated controller fixture. Correcting both and rebuilding preserved the Wasm digest. Only the final archive and completed runs count here.

This work does not change capacity, automate recovery or clear an unresolved debit. Active writes can repeatedly invalidate a large scan. The [release blockers](../../IMPLEMENTATION.md#release-blockers) still apply.
