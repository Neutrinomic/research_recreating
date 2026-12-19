"""Recompute the bounded results and bind each to the supplied design."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import subprocess
import tomllib

base = Path(__file__).resolve().parent
if len(sys.argv) == 5 and sys.argv[1] == "--run":
    result = Path(sys.argv[4]).resolve()
    subprocess.run([sys.argv[2], "proof", "check", "--offline", "--design-only",
                    "--tlc-jar", str(Path(sys.argv[3]).resolve()), "--out-dir", str(result)],
                   cwd=base, check=True)
elif len(sys.argv) <= 2:
    result = Path(sys.argv[1]) if len(sys.argv) == 2 else base.parents[1] / "target/civic-custody/solemodels"
else:
    raise SystemExit("Pass a proof output directory.")

def check(ok, label):
    if not ok:
        raise ValueError(label)

def digest(p):
    return sha256(p.read_bytes()).hexdigest()

plan = tomllib.loads((base / "proof/verification.toml").read_text())
report = json.loads((result / "report.json").read_bytes())
check(report["designOnly"] and not report["skipped"] and report["status"] == "design-checked", "incomplete design")
for rel, expected in report["inputs"].items():
    check(digest(base / rel) == expected, rel)
witnesses = safety_faults = cycles = 0
for expected, actual in zip(plan["check"], report["checks"], strict=True):
    name = actual["name"]
    check(all(expected[k] == actual[k] for k in ("name", "kind", "claims")), name)
    folder = result / name
    summary = folder / "summary.json"
    check(digest(summary) == actual["sha256"], name)
    data = json.loads(summary.read_bytes())
    check(data["target"] == "ic" and {"ICRules", "ICManagement"} <= set(data["loadedModules"]), name)
    cmd = expected["command"]
    cfg = base / cmd[cmd.index("--config") + 1]
    check(digest(cfg) == data["configSha256"], cfg)
    check(data["sourceSha256"]["SoleRoot.tla"] == digest(base / "proof/SoleRoot.tla"), "model")
    if expected["kind"] == "model":
        check(actual["status"] == data["status"] == "bounded" and actual["exitCode"] == 0, name)
        main, *paths = data["results"]
        check(main["queuedAtExit"] == 0 and main["distinctStates"] > 0 and main["outcome"] == "bounded", name)
        check(expected["claims"][0] in data["properties"] + data["invariants"], name)
        check([p["case"] for p in paths] == [cmd[i + 1] for i,v in enumerate(cmd) if v == "--witness"], name)
        check(paths and all(p["actions"] and p["outcome"] == "witness" for p in paths), name)
        witnesses += len(paths)
        print(name, main["distinctStates"], "distinct states", len(paths), "witnesses")
    else:
        check(actual["status"] == "fault-detected" and data["status"] == "refuted" and actual["exitCode"] != 0, name)
        ce = data["counterexample"]
        check(actual["counterexample"] == ce and ce["actions"], name)
        if "cycleStart" in ce:
            check(ce["properties"] == [expected["violation"]] and ce["cycleStart"] > 0, name)
            log = (folder / "Safety.log").read_text()
            check("Stuttering" in log or "Back to state" in log, name)
            cycles += 1
        else:
            check(not ce["initial"] and ce["invariant"] == expected["violation"], name)
            safety_faults += 1
print(witnesses, "witnesses,", safety_faults, "safety faults,", cycles, "temporal counterexamples")
