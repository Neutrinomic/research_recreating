"""Run temporal TLC checks separately from the finite qualified implementation claims.

From Civic, after sourcing target/links-env.sh, use
python3 test/journey-liveness.py cdk-rsx "$TLC_JAR" target/fresh-liveness

No proposer or voter fairness is assumed after acceptance. Eventual release
needs advancing time and eventual successful timer service. Only Keeper
requires successful, current-cursor manual calls after a lost registration.
Publication needs timely successes even with a healthy registration.
"""
import json
from pathlib import Path
import re
import subprocess
import sys


cli, jar, directory = sys.argv[1:]
out = Path(directory)
out.mkdir()
results = {}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check(name, properties, *witnesses, control=False):
    capacity = name in ("Capacity", "Slow")
    module = "JourneyLiveCapacity" if capacity else "JourneyLive"
    path = out / (name or "Fair")
    command = [
        cli, "model", "check", "--target", "ic", "--model", f"proof/{module}.tla",
        "--config", f"proof/JourneyLive{name}.cfg", "--tlc-jar", jar,
        "--out-dir", str(path),
        *(arg for w in witnesses for arg in ("--witness", w)),
    ]
    completed = subprocess.run(command, timeout=180, capture_output=True, text=True)
    (out / f"{path.name}.log").write_text(completed.stdout + completed.stderr)
    require(completed.returncode == int(control) and (path / "summary.json").is_file(),
            f"unexpected CLI result for {path.name}, see {path}.log")
    report = json.loads((path / "summary.json").read_text())
    log = (path / "Safety.log").read_text()
    helper = "ICClock" if capacity else "ICRules"
    require(report["target"] == "ic" and report["module"] == module
            and {module, helper} <= set(report["loadedModules"])
            and report["invariants"] == ["WithinBudget" if capacity else "SlotsMatch"]
            and report["properties"] == properties
            and "Finished checking temporal properties" in log,
            f"missing temporal checks in {path}")
    if control:
        trace = report["counterexample"]
        start = trace["cycleStart"]
        actions = trace["actions"]
        marker = f"State {start}: <"
        require(report["status"] == "refuted" and trace["properties"] == properties
                and "Temporal properties were violated." in log
                and 1 < start <= len(actions) + 1 and marker in log,
                f"no temporal counterexample in {path}")
        loop = log.split(marker, 1)[1]
        if trace["stutter"]:
            require(start == len(actions) + 1 and f"State {start + 1}: Stuttering" in loop,
                    f"missing stutter in {path}")
        else:
            require(f"Back to state {start}:" in loop, f"missing cycle in {path}")
        results[name] = trace
        return actions, loop

    safety, *paths = report["results"]
    require(report["status"] == safety["outcome"] == "bounded" and safety["case"] == "Safety"
            and safety["distinctStates"] > 1 and safety["queuedAtExit"] == 0
            and [w["case"] for w in paths] == list(witnesses)
            and all(w["outcome"] == "witness" and w["actions"] for w in paths),
            f"incomplete search or missing trigger in {path}")
    results[path.name] = dict(properties=properties, distinctStates=safety["distinctStates"],
                              witnesses=witnesses)
    return [w["actions"] for w in paths]


check("", ["Released"], "NeverPressure", "NeverCancelled")
two_open, reuse = check("Timely", ["Released", "Published"], "NeverTwoOpen", "NeverReuse")
require(two_open.count("Wake") >= 4 and reuse.count("Submit") == 3 and
        "Assist" not in two_open + reuse, "missing timer-only publication and reuse")

# One rolled-back callback. The first path needs no user intervention.
for mode, action in [("Guarded", "Wake"), ("Keeper", "Assist")]:
    recovered, = check(mode, ["Released"], "NeverRecovered")
    require("Trap" in recovered and action in recovered[recovered.index("Trap") + 1:],
            f"missing {mode} recovery")

# Cross-check both full-slot traces against the Rust page and admission limits.
def constant(source, name):
    text = Path(source).read_text()
    return int(re.search(rf"\bconst {name}: u64 = ([0-9_]+);", text)[1])


page = constant("src/council/mod.rs", "PAGE")
slots = constant("src/council/ballot.rs", "MAX_OPEN")
day = constant("src/types.rs", "DAY")
highs = (1000, constant("src/types.rs", "MAX_NEURONS"))
cases = ("NeverLaunch", "NeverGrowth")
paths = check("Capacity", ["FullRoll"], *cases)
for high, case, actions in zip(highs, cases, paths, strict=True):
    wakes = slots - 1 + (high + page - 1) // page
    gap = (day - 1) // wakes
    last = (out / "Capacity" / f"{case}.log").read_text().rsplit("State ", 1)[1]
    require(actions == ["Wake"] * wakes and f"cursor = {high}\n" in last
            and f"governance |-> {wakes * gap}]" in last, f"wrong service budget for {high}")
    print(f"{high} seats, {wakes} successful wakes, at most {gap}s per gap in the model")

# Require a real loop with the timer still running and both slots blocked.
actions, loop = check("SkipDue", ["Released"], control=True)
require("Back to state" in loop and "Tick line" in loop and "Wake line" in loop
        and 'stage |-> "Open", left |-> 0' in loop
        and 'stage |-> "Building", left |-> 0' in loop, "wrong skipped-head loop")
actions, loop = check("Dropped", ["Released"], control=True)
require("Trap" in actions and "Wake" not in actions[actions.index("Trap") + 1:]
        and "Stuttering" in loop and "due = FALSE" in loop and '"Building"' in loop,
        "missing lost registration")
_, loop = check("NoWake", ["Released"], control=True)
require("Stuttering" in loop and "due = TRUE" in loop, "missing unserved wake")
for name, prop in [("Late", "Published"), ("Slow", "FullRoll")]:
    actions, loop = check(name, [prop], control=True)
    require("Wake" in actions and '"Cancelled"' in loop, f"missing timeout in {name}")

(out / "summary.json").write_text(json.dumps(
    dict(scope="temporal design only", cases=results), indent=2) + "\n")
print("Five bounded temporal checks passed. Five negative controls produced TLC cycles.")
