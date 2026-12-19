# Registry compatibility for private transaction exports

The V4 registry recognizes build 13 pools and retains its V3 owner layout. It keeps all 59 registry methods and their published limits. The seven transaction methods are pool methods. A registry upgrade alone does not grant access to any customer’s private transaction records.

## Effect on a registered pool

Consider a pool created on candidate9 that has already upgraded three times. Its owner still sees the same creation number, balances and liquidity positions. After the pool upgrades a fourth time, the previous registry refuses to record that successor. The revised registry can verify the exact sequence and update its recorded hash. Activation, access rules, old receipts, pending payments and revenue attribution are unchanged. Existing batches with a history cursor keep it. A command admitted before the registry could recognize a pool still requires its original direct reply.

| Current pool image | Only accepted new KEEP image | Longest retained origin |
| --- | --- | --- |
| candidate12 | upgrade1213 | candidate12 |
| upgrade1112 | upgrade111213 | candidate11 |
| upgrade101112 | upgrade10111213 | candidate10 |
| upgrade91112 | upgrade9111213 | candidate9 |

Fresh candidate13 supports authenticated governance observations. It cannot replace an upgrade artifact. The four edges allow ten histories because a pool may first join this registry on a later reviewed image. Earlier supported release transitions stay available.

## Operator procedure

1. Confirm the original creation, registered digest and current controller set. Resolve outstanding governance batches. Use the actual upgrade receipt for the exact pool image and registry predecessor. Review the recovery instructions in [Registry 12](REGISTRY12.md) before upgrading an older registry.
2. Install a supported KEEP successor locally first. Preserve memory, the original ledger identities, authenticated controllers and activation. Keep the registration and management history intact. Instructions here describe verification and authorize no live change.
3. For an already deployed pool change, approve the exact successor digest under governance. Call `record_pool_upgrade` once with the creation, pool principal, prior digest, new digest and current revision. The registry fetches management information itself. It checks controllers, deployment mode, issuer, chronological order, increasing versions, original enrollment and active creation. The final status must reflect exactly one replicated activation check.
4. Serialize calls per creation. On conflict, refresh the creation, approval and revision before deciding whether another request is necessary. A repeated request against an already updated pin cannot repeat a financial effect. Keep the prior pin if observations fail. Investigate missing management events, changed controllers or a version conflict before taking further action. Reinstalls, post-registration controller changes and missing links cannot be repaired by approving an arbitrary digest.
5. The on-chain history observation reads at most 20 recent management events. A missing original deployment prevents confirmation. The logic assumes truthful management replies, a cooperating governance controller and no unobserved conflicting change after the final check.

## Private export and acknowledgement

Only currently authenticated pool controllers can read or acknowledge private transactions. The creator, LP and operational administrator receive no additional rights from their application role. A controller already entrusted with downloaded data must protect it after revocation. Keep that data private even if the public market activity feed contains a corresponding fill.

Read the [transaction contract](verification/transactions/CONTRACT.md). Historical operations reserve completion ordinals, and older decisions can lack detail that the original pool did not retain. Historical indexing processes at most 100 physical slots per call. Recheck the pool, creation and both token principals. Use replicated reads before durable ingestion. Store the exact rows under unique pool and transaction identities before acknowledgement. Echo those rows unchanged. An acknowledgement removes pending flags only. The archive retains the rows. A duplicate acknowledgement cannot consume newer rows. A controller must independently verify durable persistence because the pool cannot inspect an external consumer’s storage.

The registry’s private Rechain journal preserves prior action tags 0 through 18. Tag 19 records the extra deployment evidence for the longest route. The two intermediate entries in that event are stored newest first. Prior observations and terminal withdrawal receipts remain subject to the same interpretation. The pool’s export index and acknowledgement state are independent of this registry journal.

## What the proof checks

The [rotation model](services/registry/proof/DigestRotation.tla) covers one creation and the interleavings at each of four external observations. It distinguishes twenty possible source labels and seventeen target labels, with up to three prior upgrades since enrollment. TLC checked 10,884 distinct states. Forty witnesses exercised both reachable success and refusal paths. Twenty-eight deliberately weakened controls produced the expected violation, including incomplete, repeated, reversed and incorrectly authorized transitions.

The independent [route check](services/registry/proof/RotationLinks.smt2) compares the reverse history walk with an explicit list of all ten accepted build 13 histories. Its five results were `unsat`, `unsat`, `sat`, `unsat`, `sat`. The two satisfiable cases show that omitting the enrollment anchor or permitting equal deployment times can admit incorrect evidence. Digest labels denote reviewed identities. They are never supplied as caller attestations.

The [replay fixture](services/registry/src/book/guarded12.trace) was generated by the previous strict V3 reducer with synthetic customer data. Every one of its 40 prefixes checks the encoded action bytes, ownership and request indexes, funding state, governance observations and terminal withdrawal receipts. A separate control changed the last payment block from 3 to 4. Replay rejected that altered projection at the final prefix. The new action also round-trips with full-length principals, digests and maximum represented integers within half of the 2,048-byte record budget.

All these are local witnesses and bounded checks. They assume honest ledger replies and truthful IC management history. They do not prove universal agreement between model and implementation, finality on an external storage service, production throughput or safety after a malicious controller action. The existing [V3 recovery limits](REGISTRY12.md) still apply. The private journal provides no public archive certification.

## Release evidence

The exact V3 to V4 registry KEEP and all four supported pool KEEPs were rehearsed in local PocketIC. Use the [machine-readable receipt](evidence/registry13.json) for the complete pool hashes and individual evidence digests. The [verifier](tools/qualify_registry13.py) checks registry and pool artifacts, exact predecessor links, original signatures and reply limits, source archives and local scenario reports. Keep the original artifacts in place when rechecking.

| Artifact | SHA-256 |
| --- | --- |
| [Strict V3 Wasm](target/reg12-strict/final/build/registry.wasm) | `617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb` |
| [Exact V4 manifest](target/reg13-strict/final/build/registry.manifest.json) | `3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915` |
| [Exact V4 Wasm](target/reg13-strict/final/build/registry.wasm) | `c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4` |
| [Isolated plan](target/reg13-rotation/gate1/report.json) | `82514290d0e012d71821e9505eed7ef423c73aa987bc2ec1a96189b1122dcee1` |
| [Combined receipt](evidence/registry13.json) | `8f876c9f85a2d375e91c34cfd8c13ea6d92ec6defa0914202d620fa876e92a8d` |

All 12 exact scenarios passed. Five rehearsed upgrades of a populated registry. Seven installed a fresh registry. They exercised original clients, controller drift, previously unresolved withdrawals and a delayed callback. The [longest route](target/reg13-strict/final/rotation13-series.json) retained 64 LP positions, verified the registered creation, opened the 65th position and paid an earlier owner after retirement. The private export preserved 66 historical transactions, added a mint and a decrease, and retained all 68 after acknowledgement. Creator, LP, operator and anonymous calls to the private archive, replicated reader and acknowledgement method were refused. A wrong creation or a single altered row failed without clearing any pending transaction.

The [separate isolated plan](target/reg13-rotation/gate1/report.json) ran 120 checks covering 16 bounded models, 72 expected fault detections, 52 native cases in one command, a build and 30 installed checks. It built fresh registry Wasm `277b05aad9213d795a1f5912b5c4fd8c9a441aba0e2f8e6b0542b1e66d20ba91`. Its 200 proof inputs and four external fixtures match the exact V4 archive. Use the exact V4 artifact for the V3 upgrade rehearsal.

Run the verifier from the RangeSwap application root. The default checks current source files. Historical mode checks archived inputs after future changes.

```bash
set -eo pipefail
python3 -I -B tools/qualify_registry13.py | cmp - evidence/registry13.json
python3 -I -B tools/qualify_registry13.py --historical | cmp - evidence/registry13.json
```

## Local cost of recording the pin

The [local measurements](target/reg13-rotation/profiles/measured.json) cover only the V4 registry’s final update, from submission through the last callback. Pool installation, ledger activity and later minting and withdrawal are outside this interval. Both cases used the same 80-byte payload length. Three successful ordinary samples per case are descriptive observations. They provide no production capacity target.

| Path | Median / largest latency | Registry cycles per success | Instructions | Executions |
| --- | --- | --- | --- | --- |
| Direct, one position | 33.4 / 34.7 ms | 48,451,526 | 8,529,763 | 5 |
| Fourth upgrade, 64 positions | 35.1 / 36.0 ms | 49,644,594 | 8,999,797 | 5 |

The longer case cost 2.46% more registry cycles. Both history depth and pool population varied. Heap and stable memory growth were zero. Separate [memory traces](target/reg13-rotation/profiles/compare.html) captured all five executions without drops or truncation. Two concurrent requests returned two conflicts on each path. The conflicting pairs cost 92,064,798 and 94,434,938 cycles respectively, excluding the later retry. One subsequent serial request succeeded in each case.

## Rehearsal inputs

From the RangeSwap application root, inspect the [plan](services/registry/proof/verification.toml) and the [scenarios](services/registry/test/rotation13.mjs), their imports, the local toolchain and the prepared artifacts. Set `TLC_JAR` and `POCKET_IC_BIN` to the reviewed local tools. Keep existing proof directories intact. Rehearsals use disposable local canisters. The saved receipt refers to the original run and will differ on a new run.

```bash
set -eu
root=$PWD
out=$(mktemp -d "$root/target/registry13-local.XXXXXXXX")
base=$root/target/reg12-strict/final/build/registry.manifest.json
image=$root/target/reg13-strict/final/build/registry.manifest.json
export CARGO_TARGET_DIR="$out/cargo" CARGO_NET_OFFLINE=true
export RANGESWAP_POOL_DIR=$root/target/candidate9
export RANGESWAP_POOL_FRESH_DIR=$root/target/candidate10
export RANGESWAP_POOL_SUCCESSOR_DIR=$root/target/upgrade910
export RANGESWAP_C11=$root/target/candidate11
export RANGESWAP_U1011=$root/target/upgrade1011
export RANGESWAP_U911=$root/target/upgrade911
export RANGESWAP_C12=$root/target/candidate12
export RANGESWAP_U1112=$root/target/upgrade1112
export RANGESWAP_U101112=$root/target/upgrade101112
export RANGESWAP_U91112=$root/target/upgrade91112
export RANGESWAP_C13=$root/target/candidate13
export RANGESWAP_U1213=$root/target/upgrade1213
export RANGESWAP_U111213=$root/target/upgrade111213
export RANGESWAP_U10111213=$root/target/upgrade10111213
export RANGESWAP_U9111213=$root/target/upgrade9111213
cd services/registry
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$out/plan"
z3 proof/RotationLinks.smt2
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/run"
cdk-rsx verify "$image"
cdk-rsx upgrade preflight --baseline "$base" --candidate "$image"
for name in direct single linked series
do
  cdk-rsx upgrade rehearse --baseline "$base" --candidate "$image" \
    --scenario "test/rotation13-$name.mjs" --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json"
done
for name in local-direct local-single local-linked local-series fresh drift
do
  cdk-rsx test --artifact "$image" --scenario "test/rotation13-$name.mjs" \
    --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json"
done
cdk-rsx upgrade rehearse --baseline "$base" --candidate "$image" \
  --scenario test/exit-keep.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/exit-keep.json"
cdk-rsx test --artifact "$image" --scenario test/exit-race.mjs \
  --pocket-ic "$POCKET_IC_BIN" --output "$out/exit-race.json"
```
