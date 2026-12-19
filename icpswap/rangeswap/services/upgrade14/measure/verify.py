"""Read the three four-way PocketIC measurements. No network or new installs."""
import hashlib
import json
from pathlib import Path
from statistics import median
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
from orders.results import REGISTRY, exact, require, unique

VARIANTS = ("plain", "returns", "trades", "connected")
EXTRA = {"returns": {"foreign"}, "connected": {"consumer", "catalog"}}
MEASURED = ("review", "admit", "execute")


def load_result(path, variant):
    report = json.loads((path/(variant+".json")).read_text(), object_pairs_hook=unique)
    require(report["status"] == "PASS" and report["assertionsPassed"] is True, "failed installation")
    require(report["installedWasmSha256"] == REGISTRY and report["ticks"]["submitted"] > 0, "V5")
    require(report["pocketIc"]["sha256"] == "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
            "PocketIC digest")
    require(report["artifact"]["sha256"] == "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
            "V5 manifest")
    for name, file in (("scenario", ROOT/"maintenance.mjs"),
                       ("artifact", ROOT.parents[2]/"target/reg14-strict/final/build/registry.manifest.json")):
        data = file.read_bytes()
        exact(report[name], dict(bytes=len(data), path=str(file), sha256=hashlib.sha256(data).hexdigest()), name)
    text = (path/(variant+".log")).read_text()
    require("Local fresh-install test passed." in text, "missing final result")
    prefix = "UPGRADE14_MEASURE "
    records = [line for line in text.splitlines() if line.startswith(prefix)]
    require(len(records)==1, "missing or repeated measurement")
    data = json.loads(records[0][len(prefix):], object_pairs_hook=unique)
    require(set(data)=={"variant","workload","costs"} and data["variant"]==variant, "wrong scenario")
    trades = variant in ("trades","connected")
    expected = (dict(mode=0, admissions=20, positions=3, fills="9", records="36") if trades else
                dict(mode=1, admissions=5, positions=1, fills="0", records="18"))
    exact(data["workload"], dict(expected, held="100"), "workload")
    costs = data["costs"]
    require(costs.keys()==set(MEASURED), "missing phase")
    keys = {"pool","registry","left","right"} | EXTRA.get(variant,set())
    for name, phase in costs.items():
        require(phase.keys()==keys, name+" canisters")
        for role, value in phase.items():
            charged = role not in {"left","right"} or variant=="returns"
            require(type(value) is int and 0 <= value < 2**53 and (value>0)==charged, role)
    return {phase:sum(costs[phase].values()) for phase in MEASURED}


def summarize(trials):
    require(len(trials)==3 and len(set(trials))==3,"three independent installations per fixture")
    totals, results = {}, {}
    for key in VARIANTS:
        rows=[load_result(path,key) for path in trials]
        values=[sum(row.values()) for row in rows]
        totals[key]=values
        results[key]=dict(min=min(values),median=median(values),max=max(values),
                          phaseMedians={p:median([row[p] for row in rows]) for p in MEASURED})
    differences={}
    for baseline,extension in [("plain","returns"), ("trades","connected")]:
        pairs=list(zip(totals[baseline],totals[extension],strict=True))
        growth=[b-a for a,b in pairs]
        differences[extension]=dict(baseline=baseline,deltas=growth,medianCycles=median(growth),
                                    medianPercent=round(median([100*(b-a)/a for a,b in pairs]),4))
    return dict(trials=[p.name for p in trials],cycles=results,paired=differences)


if __name__ == "__main__":
    folders=[Path(p).resolve() for p in sys.argv[1:]] or sorted(ROOT.glob("trial.*"))
    print(json.dumps(summarize(folders),indent=2))
