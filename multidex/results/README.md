# Verification records

| Record | Build and scope |
|---|---|
| [Feature overview](VERIFICATION-OVERVIEW.md) and [guard report](GUARD.md) | Local v14 guard build, Wasm `99c7e34b…`. The current evidence covers 24 of 106 requirements completely. |
| [Installed case inventory](guard-cases.json) | 98 named installed scenarios. The archived overview adds 16 base and six additional scenarios for 120 unique reports. |
| [Archived v14 report inputs](v14/overview.tar.gz) | The 120 local receipts, 18 build manifests, two component test logs and the conditional settlement proof report. This bundle contains no executables. |
| [Combined release](local-release.json) and [staged replacement release](staged-replace-release.json) | The same v13 record, Wasm `c0cac23f…`. Both names have existing consumers. Git stores the identical content once. |
| Earlier named releases | Each release records its own build, sources and checks. Keep the corresponding source and evidence archives together. Historical paths and hashes identify the original observations. |

## Check the archived report

Run this from the repository root. Only Python 3.11+ and the checked-in files are needed.

```bash
python3 -B verification/overview/snapshot.py --check --archived
```

The checker reads the compressed records in memory, compares their digests with the [HTML snapshot](../info/index.html), verifies the local source files against the recorded v14 manifest and checks the register totals. It does not execute Wasm, repeat the model runs or certify a fresh build. The separate comparison tab embeds its public dataset. Raw comparison runs, private reviews and host-specific build products stay outside Git.

## Read and test the comparison

The [comparison summary](../info/index.html#comparison) separates evidence about each application from the scores for the original 16 trial checks. Open [the score calculation](../info/index.html#cmp-audit) to see which ten checks contributed to the index. The C04 trial tested the shared receipt checker. [Verification depth](../info/index.html#cmp-depth) shows the original source review and the retained RSX model results separately. The presentation preserves the original measurements, reviewer submissions and exclusions.

With the dependencies from `exchange/test/package-lock.json` installed and `CHROMIUM_PATH` set to a local Chromium executable, run both browser checks offline.

```bash
node verification/overview/comparison.mjs
node verification/overview/test.mjs
```

The comparison test pins the embedded trial data by digest, recomputes the paired weight and scores, and checks the interactive views. It does not rerun the exchanges or the models.

## Check the original workspace

These checks also require the retained local images, earlier upgrade artifacts and test run directories. The original source register expects the upstream Git checkout at revision `087d668bfece20ccdc0646e284c55848b8d407ec`. Pass `--upstream PATH` if it is outside `/tmp/public-multidex`.

```bash
python3 -B coverage/check.py
python3 -B verification/overview/snapshot.py --check
python3 -B verification/guard/baseline.py --check
```

[The release harness](../verification/check.sh) and the [exchange tests](../exchange/check.sh) have additional requirements. Keep original manifest paths and digests intact. A newly built image needs new receipts. The archived input file was created with `snapshot.py --check --pack` after checking the original image, logs and receipts. Packing refuses to overwrite an existing archive.

## Reclaim local compiler cache space

Run `python3 -B tools/clean-probes.py` from the repository root to preview eligible rollback fixtures. Add `--apply` to remove their compiler build directories after checking the retained outputs and acquiring the build locks. Incomplete, busy or recently modified fixtures are skipped. For a new local run, the wrapper below prunes the caches after success. The harness writes a new guard record to `results/guard-rollback.json`. Use a disposable checkout with its own local build if you need to preserve the original release record.

```bash
python3 -B tools/clean-probes.py --run verification/guard/rollback.py
```

The wrapper preserves the fixture sources, raw and prepared Wasm images, receipts and proof records. A blanket `cargo clean` also deletes historical records under `target/`, including the local TLC JAR used by some model checks. Back up the original run directories and private comparison inputs before removing ignored files.
