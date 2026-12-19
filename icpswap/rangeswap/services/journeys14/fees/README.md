# J19 local fee receiver requalification

All 18 PocketIC scenarios passed on the retained receiver builds. The suite ran 13 fresh installs, four successful KEEP upgrades and one expected downgrade rejection. Sixteen scenarios installed the unseeded Build 14 pool and registry V5. The operator test used the receiver alone, and the downgrade test used a payout ledger with manual labels. The market scenario here used catalog V1, Wasm `ec2c1463…`. The [separate four-image check](../market/README.md) reran that same driver twice with catalog V2, Wasm `4b2b5ff7…`.

The [additional archived payment scenario](../../receipts/revenue/README.md) uses local DFINITY ledger modules for the registry and receiver transfers. Its two checks run separately from the 18 cases below.

## Outcomes

| Local receipts in [records](records/) | What the scenario asserted |
| --- | --- |
| [settlement](records/settlement.log), [repeat](records/repeat.log) | Each fresh run lost two replies after committed transfers. The registry treasury debited 3 and the receiver got 1. Protocol fees of 1,199 paid 1,197. The combined 1,198 funded a 1,192 deposit and left 2 staged. Output was 1,183 against a minimum of 1,123. Governance received 1,177 once. Wrong block indices and replay failed. The creator recovered 3 and the registry retained 21 backing wallet balances. |
| [registry](records/registry.log), [market](records/market.log), [protocol](records/protocol.log) | The registry binding resolved the original pool. Retirement prevented a stale quote from funding a conversion. Separate LP funds backed the market. A timer withdrew the 11-unit protocol share and paid 9. Duplicate catalog ingestion and acknowledgement left one fill. |
| [rehearse](records/rehearse.json), [operations](records/operations.log), [trace](records/trace.log), [operator](records/operator.log) | Manual recovery, policy bounds, skipped conversion retry, dispatch pause, governance evidence, audit redaction, pagination and revocation worked. The trace received replies from all 28 methods, including domain refusals. The trace's registry label is inert. Settlement tests the actual binding. |
| [capacity](records/capacity.log), [race](records/race.log) | Discovery crossed 32 records. A hash approval and a retirement between pages each refused a mixed snapshot with code 10. The next complete refresh retained 33 paid identities and listed 32. |
| [large](records/large.log), [fresh128](records/fresh128.log) | After KEEP and on a fresh install, 128 real local pools and 128 tokens were discovered. Both runs reached cursor 256, kept all 385 commands and paid the retired last route. |
| [overflow](records/overflow.log) | One real pool plus 127 disabled manual identities exhausted capacity. A replacement pool caused atomic refusal with code 7. The receiver could still withdraw from the retired pool. A later snapshot that fit restored discovery. |
| [ring](records/ring.log) | The V3 log retained IDs 13–140 and had unresolved command 141. V4 kept those records, settled 141 once and wrapped to IDs 142–653 as the 512-row log filled. |
| [upgrade_payment](records/upgrade_payment.json), [retained](records/retained.json), [reject](records/reject.json) | A committed transfer survived V3 to V4 and V4 to V4 KEEP. The attempted V4 to V3 downgrade rejected the root catalog. Stable state stayed unchanged and the paused transfer settled on its exact block once. |

The full-capacity tests checked the complete registry at 32, 33, 64, 65, 96, 97, 127 and 128 pools. The last pool used a second tier on an existing pair. The final full page required an empty tail page. V3 first refused the 33rd identity and preserved the original funded route. V4 accepted the same snapshot after KEEP. A separately initialized V4 followed the same growth path.

Each forced sweep checked 256 claim sides, of which one paid 96 and 255 were empty. The 126 conversion candidates in this capacity test were empty. The settlement tests exercised a funded conversion. At cursor 256 the legacy byte remained 255. Retiring indices 0 and 127 left 126 listings, with all original identities retained. Index 127 paid another 96, bringing the wallet to 192. New conversion requests for the retired route were refused.

## What was retained

[Evidence](evidence.json) pins the manifest and Wasm hashes for the pool, registry, both fee receiver versions and catalog V1. Snapshot inputs include the local ICRC fixture, RSX receipts and the [V4 verification plan](../../fees-v4/proof/verification.toml). The software under test and the previous evidence were left untouched.

* The 16 installed checks from the V4 plan ran again. The original settle and repeat invocations use the same unmodified driver. The V4 suite is stored under `services/fees-v4/test`. Its manifest records the build-time directory `services/fees/test`. The verifier compares the actual retained files, helpers and package locks to those source hashes.
* [large](large.mjs), [ring](ring.mjs) and [race](race.mjs) replace the C13 and registry V4 hashes with the new peers and redirect one relative helper import. The only other change is one export statement in the large test. [fresh128](fresh128.mjs) reuses the same helper functions. All three copies must match these exact substitutions byte for byte.
* The verifier compares every earlier business transcript after substituting the two old peer hashes and omitting only the CLI output path and named cycle samples. It checks full recorded bytes separately. The runner reports deterministic JSON for identical tests. The two settlement invocations have distinct log paths. The original capture includes a mix of `target/verified` and `records` paths. The report and log files are preserved as emitted.

## Local replay

From this directory, the first two commands use Python 3.11 or later with the retained workspace and require no network or canister process. The manifests contain absolute paths.

```bash
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B test_verifier.py
```

The second command checks 13 altered copies of the receipts, including stale peer hashes, a modified governance payment, an incomplete final page, a truncated cursor and a changed downgrade outcome.

For fresh local execution, review [the runner](rerun.sh) and the scenario imports, then run the following in the same workspace with the preinstalled dependencies. The script checks the local binary hashes and suite inputs before starting PocketIC. It writes each run to a new `target/replay.*` directory and checks its business results. The new report paths and cycle samples may differ from the originals.

```bash
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
bash rerun.sh
```

## Limits

These checks use local ICRC fixture ledgers, simulated time and bounded histories. The capacity tests preinstall real local pool modules and use registry activations. They do not measure mainnet provisioning or maximum throughput. Token burning remains disabled. The fixed route limit is 128 lifetime identities and the completed-command log holds 512 rows. The retrospective check detects changes against workspace pins and cannot independently attest to how another environment executed a scenario. This work adds integration evidence only. It does not rerun the model suite, certify deployment safety or qualify any live deployment.
