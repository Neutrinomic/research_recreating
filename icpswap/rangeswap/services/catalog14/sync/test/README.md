# Delegated catalog upkeep on PocketIC

[The installed scenario](installed.mjs) uses the [frozen V1 setup](../../continuity/scenario.mjs)
with one C14 pool activated through the V5 registry and two local ICRC fixtures.
It upgrades the populated catalog to V2 with KEEP. Each worker call uses the
delegated principal. The test checks the target, method and exact Wire payload
of each call. The only worker updates permitted are catalog `refresh(pool,8)`
and `ingest(pool,8)`.

The [retained run](evidence.json) recorded 11 visits and four worker updates.

* The V1 scan had staged one transfer. Fill 1 had been acknowledged, fill 2
  was pending and fill 3 was still on the pool. Preview and a deliberately
  wrong creation number sent no updates. With dispatch enabled, one refresh
  published revision 15 and one ingest caught up. A clean visit sent no updates.
* A fourth trade made both tasks necessary again. Revocation and regrant
  blocked the old session. The controller then revoked the new session
  between refresh and ingest. Revision 16 stayed published and fill 4
  remained on the pool until a fresh session used the latest grant.
* The test discarded the successful ingest reply at the transport boundary.
  The worker reported uncertainty. A restarted worker observed clean state
  and sent no updates. Both catalog clients agreed on the two owners, user
  preferences, totals, and pending fills 2 through 4. The acknowledgement
  remained at 1. The test compared pool balances, activity, private history,
  ledger balances and registry metadata before and after maintenance.

The controller and users prepare the fixture independently. The operator has
no enrollment, preference or acknowledgement role. This is a local test of
one managed pool. It does not run a scheduler or contact an external exporter.

## Reproduce

Run from this directory in the same workspace with the installed local
dependencies and an unused output label. The frozen continuity checker
verifies both catalog releases, the pool and registry images, the installed
tools, dependencies, and imported fixture sources before the rehearsal.

```sh
set -eu
export PATH="/run/current-system/sw/bin:$HOME/.local/bin"
test -e node_modules || ln -s ../../../index/test/node_modules node_modules
python3 -I -B - replay <<'PY'
from hashlib import sha256
from pathlib import Path
import json, re, runpy, subprocess, sys

here = Path.cwd()
e = json.loads(Path("evidence.json").read_bytes())
base = Path("../../continuity/run.py")
for p in [base, Path("installed.mjs"), Path("../operator.mjs")]:
    assert sha256(p.read_bytes()).hexdigest() == e["inputs"][p.name]
d = runpy.run_path(str(base.resolve()))
images = d["inputs"]()
assert Path("node_modules").resolve() == d["APP"] / "services/index/test/node_modules"
assert re.fullmatch("[a-z0-9-]+", sys.argv[1])
out = here / "target" / sys.argv[1]
out.mkdir(parents=True, exist_ok=False)
tmp = out / "tmp"
tmp.mkdir()
report, log = out / "report.json", out / "run.log"
env = dict(PATH=f"{d['NODE'].parent}:{d['CLI'].parent}", HOME=str(tmp), TMPDIR=str(tmp),
           LANG="C.UTF-8", POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib",
           POCKET_IC_BIN=str(d["HOST"]), RANGESWAP_POOL_DIR=str(d["POOL"].parent),
           RANGESWAP_REGISTRY_DIR=str(d["REGISTRY"].parent))
with log.open("xb") as stream:
    subprocess.run([d["CLI"], "upgrade", "rehearse", "--baseline", d["V1"],
                    "--candidate", d["V2"], "--pocket-ic", d["HOST"],
                    "--scenario", here / "installed.mjs", "--output", report],
                   env=env, cwd=tmp, stdout=stream, stderr=subprocess.STDOUT, check=True)
assert images == d["inputs"]()
assert d["digest"](report) == e["report"]
prefix = "CATALOG14_SYNC "
event, = [json.loads(s[len(prefix):]) for s in log.read_text().splitlines() if s.startswith(prefix)]
assert event == e["observed"]
print("PASS", report)
PY
```

The original files are in `target/current/`. The log includes the output
path, so the replay compares the recorded observations and full report hash.
