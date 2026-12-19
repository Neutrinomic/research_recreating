# Registry V2 capacity and KEEP rehearsal

This report covers one local registry migration and the unchanged [build 11 pool rotation rules](BUILD11.md). It supersedes the older registry size estimates in the service README for this image. The test funds and ledgers are disposable. No release to live users was authorized.

**Known limitation.** This image assumes reachable V1 state. Its converter checks a pending or successful creation against the referenced right and pool. An already malformed V1 right marked `HELD` or `SPENT` without any corresponding creation can pass the reverse check by omission. Do not adopt this image for a damaged or unverified snapshot. Require a separately qualified converter that checks both directions before considering a real migration.

## Owner experience and limits

| Resource | V1 | V2 |
|---|---:|---:|
| Funded or pending owner wallets | 32 | 1,024 |
| Ordinary wallet and creation admissions | 128 | 32,768 |
| Concurrent unused or held rights | 64 | 1,024 |
| Final full-wallet attempts per owner | 2 | 4 |
| Total receipt slots, including protected work | 256 | 37,888 |
| Tokens, pool slots and provisioning jobs, each | 32 | 128 |
| Governance policy changes | 512 | 4,096 |
| Batches and treasury receipts, each | 16 | 16 |

All 53 previous methods retain their expanded Wire schemas. The two added queries are advisory. A signed command rechecks the authoritative state.

- `growth_capacity()` gives global limits, owner count, open rights and Rechain height. The ordinary room and exit attempts apply to the caller. A full owner table can leave a newcomer at zero while an existing owner still has room.
- `growth_review(token0, token1, tier)` returns a valid caller's funding status, pending work, open rights, existing right for the canonical key, highest request number and two counters for detecting stale previews. Invalid pairs and anonymous callers get no review. Keep the durable request journal and compare the consent message before signing.
- At saturation, finish pending operations, return unused rights for their original price and withdraw the full available balance. A held right needs the associated creation resolved first. Reconcile a lost ledger reply against the original transfer. Never submit another withdrawal on the assumption that silence means refusal.
- Use increasing request numbers without large jumps. The [admission check](src/book/growth.rs) reserves room for rights and final attempts even near the maximum unsigned 64-bit number. A deliberate jump can restrict that owner to exits early. A V1 owner already in final withdrawal retains that restriction and previous attempts count. An older wallet very close to the maximum may have fewer than four attempts.
- A refused first deposit can free an unfunded slot. The prior receipt and request number remain permanently bound to the owner. Previously funded wallets, command history, pool IDs, jobs and administrative receipts remain bounded. Admission pressure, unresolved transfers, repeated refusals or a balance at or below the current ledger fee can still prevent an exit.

[Nyxus indexes](src/book/index.rs) store request lookups, owner summaries, occupied and free slots, passcodes by owner and key, ordered owner and governance pages, and ledger block uniqueness. Derived totals change in the same commit as each accepted row. Filtered pages contain at most 32 entries. The governance balance list still returns up to 1,024 entries at once. Pool, token and job controls use bounded arrays. The service has no unlimited retention or compaction plan.

## Local adoption procedure

1. Confirm the [exact V1 registry](../../target/reg11/qualified1/build/registry.manifest.json) and governance authority. Preserve the governance and registry controller pair on each pool, the current pool pins, activation queue, creation numbers, rights, prices, wallet history, unknown transfers, treasury and batch receipts. Verify the physical ledger independently and account for transfers whose effects are unknown.
2. Run the offline verifier below. Review the [conversion](src/book/upgrade.rs), both retained V1 declarations and the [startup hook](src/root/mod.rs). Each V1 row, including refused or unresolved work, retains its ticket. The converter rebuilds indexes and checks cash from receipts. Rechain retains its genesis, contract, domain and populated chain. The bound rises to 131,072 records and 393,216,000 bytes. Reactor and the journal are reattached. Historical `Submit` keeps V1 replay rules and new submissions append `Expanded`.
3. Rehearse locally with the exact compiler policy, original hook and heap persistence. Freeze changes and call `set_dispatch_paused(true)` on V1. Require both callback counters to be zero. Preserve the old client and snapshot the paused state. The [rehearsal](test/growth-keep.mjs) does this with a completed but unresolved transfer, a refused exit, a live pool and an unused provisioned pool.
4. After successful KEEP, compare old and new client snapshots before permitting new work. Confirm dispatch resumed, then reconcile the original block, exercise an exact duplicate and changed terms, return a right and withdraw. Check that the existing queue can still activate a pool, the old creation can retire, and the managed balance agrees with the receipts.
5. On rejection inspect the original paused V1 and verify that the snapshot and stable memory are unchanged. Only then deliberately resume V1. The negative control used a separately prepared registry with a different compiler policy and received `root catalog rejected`. It demonstrated retention after a rejected upgrade. No downgrade from a committed V2 root was tested.

## Pinned evidence

| Image | Prepared Wasm SHA-256 |
|---|---|
| Original V1 build 11 | `ee4ac234548f9f9ae3883cb2b4f166dc1cedd33877c38d76bf3806b439be9224` |
| [Exact V2, bound to that predecessor](../../target/registry-growth/integrated/qualified1/build/registry.manifest.json) | `9a7eddf37c85fb53c62e49ba29c67b57e8d9b5c9a12c5f9dad993d92200bd0d8` |
| Isolated V2 proof build | `2030b9d5e6ec589c4276354910983f7c1dee665570ed647bdb52870ae83d1730` |

The [plan](../../target/registry-growth/integrated/gate1/report.json) passed 76 checks with no skips. Its [growth](proof/RegistryGrowth.tla) and [wallet review](proof/WalletIndex.tla) models covered 97 and 750 states respectively, reached nine witnesses and detected all nine deliberate faults. The [native tests](src/book/growth_tests.rs) include a complete 37,888-row run with three definite refusals and a final successful withdrawal for every wallet. All 42 native cases passed. The staged plan also ran 16 installed scenarios. The compiler context differs between that isolated tree and the original registry location.

The [offline checker](tools/qualify_growth.py) links the prior registry releases, 134 shared proof inputs, 701 archived exact build entries and all 19 outputs. It checks 18 independent reports on the exact image and two additional rehearsals with the isolated candidate. It compares all old Wire methods after resolving type references and checks the ledger fixture, report hashes, workflow outcomes and installed image identities. Use the retained local evidence and original absolute paths. The checker reads archived code as data.

| Local result | Observed outcome |
|---|---|
| [Populated V1 to V2](../../target/registry-growth/integrated/qualified1/keep-v1.json) | Preserved 130 receipts and 32 wallets. Reached 136 receipts and 34 wallets. Rechain height advanced from 188 to 201. Physical balance 253 equaled 248 free plus 8 earned less 3 paid. |
| [Rejected cross-build KEEP](../../target/registry-growth/integrated/rollback1.json) | The paused V1 remained readable. Manual resume completed the original recovery, return, exit and retirement. |
| [Full V2 to V2 KEEP](../../target/registry-growth/integrated/qualified1/scale.json) | At 32,768 ordinary admissions, 1,024 owners held 1,024 rights. All rights were returned and each owner was paid once after KEEP. A lost reply on the maximum request number resolved after three earlier refusals. Final physical balance was zero. |

The [pressure trace](../../target/registry-growth/integrated/qualified1/scale.log) uses 32 concurrent submitters per wave. Measurements come from one PocketIC run and cover the registry only. The first interval starts after the initial six fixture requests. The second begins after KEEP and snapshot comparison. Installation, the KEEP itself, external ledgers and other canisters are outside these cycle deltas.

| Measurement point | Admissions | Rechain height | Heap bytes | Registry cycles for the interval |
|---|---:|---:|---:|---:|
| Ordinary admission full | 32,768 | 33,802 | 54,460,416 | 485,916,338,082 |
| Protected returns and exits complete | 34,819 | 36,880 | 71,761,920 | 45,541,315,794 |

The balance response measured 39,927 bytes. All 16,382 passcode receipts were checked over 512 pages before and after KEEP. The installed run did not fill every pool or job slot, saturate all governance budgets, or exhaust all 37,888 physical receipt slots. It gives no mainnet throughput guarantee. Universal implementation correspondence, independent financial review, fleet recovery and long-term retention remain open.

## Recheck and reproduce

From `rangeswap/`, review the local scripts and use the pinned RSX 0.1.5 CLI, toolchain, Node dependencies, PocketIC, TLA+ 1.7.4 and Z3. The Python check requires the archived evidence in this workspace. With these exact sources use the default mode. After later source evolution use `--historical` to skip comparison with the current app files.

```sh
python3 -I -B services/registry/tools/qualify_growth.py --historical
```

With the exact V2 source, fixture files and [build 11 peer artifacts](BUILD11.md) in place, run the following in a fresh output directory. Review [the plan](proof/verification.toml), [fresh installation](test/growth.mjs), [migration](test/growth-keep.mjs) and [pressure test](test/growth-scale.mjs) before executing. The arithmetic output must be `unsat`, `unsat`, `sat`, `unsat`. The third check deliberately removes one receipt slot.

```sh
set -eu
root=$PWD
out=$(mktemp -d "$root/target/rehearse-growth.XXXXXXXX")
old="$root/target/reg11/qualified1/build/registry.manifest.json"
new="$root/target/registry-growth/integrated/qualified1/build/registry.manifest.json"
other="$root/target/registry-growth/integrated/candidate/registry.manifest.json"
export CARGO_TARGET_DIR="$out/cargo" CARGO_NET_OFFLINE=true
export RANGESWAP_POOL_DIR="$root/target/candidate9"
export RANGESWAP_POOL_FRESH_DIR="$root/target/candidate10"
export RANGESWAP_POOL_SUCCESSOR_DIR="$root/target/upgrade910"
export RANGESWAP_C11="$root/target/candidate11"
export RANGESWAP_U1011="$root/target/upgrade1011"
export RANGESWAP_U911="$root/target/upgrade911"
cd services/registry
python3 -I -B tools/qualify_growth.py
cdk-rsx verify "$new"
cdk-rsx upgrade preflight --baseline "$old" --candidate "$new"
z3 proof/Growth.smt2
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/plan"
export RANGESWAP_POOL_DIR="$root/target/candidate10"
cdk-rsx upgrade rehearse --baseline "$old" --candidate "$new" \
  --scenario test/growth-keep.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/keep.json"
cdk-rsx upgrade rehearse --baseline "$old" --candidate "$other" \
  --scenario test/growth-keep.mjs --expect-rejection 'root catalog rejected' \
  --pocket-ic "$POCKET_IC_BIN" --output "$out/rejected.json"
cdk-rsx upgrade rehearse --baseline "$new" --candidate "$new" \
  --scenario test/growth-scale.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/scale.json"
```

To build another candidate with the same predecessor, use `cdk-rsx build --offline --locked --name registry --archive-sources --upgrade-from "$old" --out-dir "$out/build"` from the exact registry source location with the reviewed compiler context and original `CARGO_TARGET_DIR="$root/target/registry"` in an isolated reproduction environment. Treat any changed compiler policy, prepared Wasm or source digest as a separate build requiring fresh qualification.
