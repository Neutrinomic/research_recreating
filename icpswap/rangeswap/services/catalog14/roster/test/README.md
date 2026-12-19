# Anonymous roster checks on PocketIC

[The test](installed.mjs) runs the [continuity fixture](../../continuity/scenario.mjs)
through a V1 to V2 catalog KEEP. The fixture creates two C14 pools for the same
pair and fee tier through the V5 registry. The roster receives only anonymous
queries to the registry and catalog. The fixture governor controls retirement.

The [local evidence](evidence.json) covers these cases.

* Both catalog clients return the approved replacement and its retired
  predecessor. A missing approval or a mismatch in the hash, creator,
  registry or creation excludes the replacement.
* Against a separate empty V2, the active pool needs review and the retired
  pool needs recovery. An unapproved active pool also appears in review.
  Neither is enrolled by the scan.
* The transport deliberately returns one generation's real metadata for the
  other. The scan rejects the entire result with `identity`.
* Retirement between registry reads advances the record count from 38 to 40.
  The scan rejects with `changed`. A fresh scan retains both retired pools
  while the catalog still displays the replacement as active.

The installed fixture has two generations and an empty retiring phase. It
does not exercise a full registry page or run the maintenance worker.

## Reproduce locally

Use the installed dependencies and an unused label from this directory.
The continuity checker verifies the local releases and fixture inputs.

```sh
set -eu
export PATH="/run/current-system/sw/bin:$HOME/.local/bin"
test -e node_modules || ln -s ../../../index/test/node_modules node_modules
python3 -I -B - <<'PY'
import hashlib, json, pathlib, runpy
pins = json.loads(pathlib.Path("evidence.json").read_bytes())["inputs"]
runner = "../../continuity/run.py"
for name in ["installed.mjs", "../reader.mjs", runner]:
    p = pathlib.Path(name)
    assert hashlib.sha256(p.read_bytes()).hexdigest() == pins[p.name]
d = runpy.run_path(runner)
d["inputs"]()
assert pathlib.Path("node_modules").resolve() == d["APP"] / "services/index/test/node_modules"
PY
testdir=$PWD
app=$(realpath ../../../..)
out=$PWD/target/replay
mkdir -p target
mkdir "$out" "$out/tmp"
cd "$out/tmp"
env -i PATH="$PATH" HOME="$PWD" TMPDIR="$PWD" LANG=C.UTF-8 \
  POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib POCKET_IC_BIN="$HOME/.local/bin/pocket-ic" \
  RANGESWAP_POOL_DIR="$app/target/candidate14" RANGESWAP_REGISTRY_DIR="$app/target/reg14-strict/final/build" \
  cdk-rsx upgrade rehearse --pocket-ic "$HOME/.local/bin/pocket-ic" \
  --baseline "$app/target/index/catalog-growth-v1/build/catalog.manifest.json" \
  --candidate "$app/target/index/catalog-growth-v2/build/catalog.manifest.json" \
  --scenario "$testdir/installed.mjs" --output "$out/report.json" >"$out/run.log" 2>&1
cmp "$out/report.json" "$testdir/target/current/report.json"
grep '^CATALOG14_ROSTER ' "$out/run.log"
```
