"""Verify raw pool rehearsal reports without running installed code."""
import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
DRIVER = HERE / "runner.py"
PIN = "9ad56d5dddd5661c3e7528d1132ea92491c658eeb7091a7fe3aab866a6cec7aa"
CHECKS = {
    "trusted": [None],
    "reopen": ["C14 retained 101 ACKs and 9 pending. The C13 client paid and acknowledged the hold once."],
    "interrupted": [
        "C14 appended the mint, then the held withdrawal. A second KEEP starts with 109 pending exports.",
        "Both clients retained 113 distinct ACKs. The selected order closed automatically and paid once.",
    ],
    "rollback": ["Rejected open market. C13 retained both ACKs, its selected order and one withdrawal paid once."],
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unexpected {label}")


def controls(check, source, samples):
    # Reject corrupt reports through the production receipt checker, in memory.
    cases = [
        ("trusted", ("status",), "FAIL"),
        ("trusted", ("scenario","sha256"), ""),
        ("trusted", ("pocketIc","sha256"), ""),
        ("reopen", ("baseline","sha256"), ""),
        ("reopen", ("stages",0,"verified"), False),
        ("reopen", ("stages",0,"preflight","status"), "unknown"),
        ("interrupted", ("stages",), samples["interrupted"]["stages"][:1]),
        ("interrupted", ("stages",1,"preflight","baseline"), samples["trusted"]["stages"][0]["preflight"]["baseline"]),
        ("interrupted", ("stages",1,"preflight","candidate","wasm_sha256"), ""),
        ("interrupted", ("stages",1,"candidate","sha256"), ""),
        ("interrupted", ("stages",1,"check"), "OK"),
        ("interrupted", ("stages",1,"rejection"), "unrelated"),
        ("rollback", ("stages",0,"stableUnchanged"), False),
        ("rollback", ("stages",0,"rejection"), "unrelated"),
    ]
    for name, keys, value in cases:
        sample = deepcopy(samples[name])
        target = sample
        for field in keys[:-1]:
            target = target[field]
        target[keys[-1]] = value
        try:
            check(sample, source, name)
        except ValueError:
            continue
        raise ValueError(f"Accepted corrupt {name} field {keys}")
    return len(cases)


def verify(label):
    require(sha256(DRIVER.read_bytes()).hexdigest() == PIN, DRIVER)
    d = runpy.run_path(str(DRIVER))
    out = d["output"](label)
    files, images = d["reviewed"]()
    root = d["fixture"](out, files)
    host, manifest, identity = d["HOST"], d["manifest"], d["identity"]
    pairs, scripts, tools = d["PAIRS"], d["CASES"], d["TOOLS"]
    require(set(scripts) == set(CHECKS) and len(pairs) == 5, "coverage")

    def expected(name):
        image = images[name]
        compiler = dict(scope="compiler/wasm64-unknown-unknown",
                        identity=image["compiler"], raw=image["compiler"])
        return dict(compiler=compiler, manifest=str(manifest(name)), wasm_sha256=image["wasm"])

    def check(report, src, case):
        dst = pairs[src]
        script = scripts[case]
        require(report["status"] == "PASS", case)
        require(report["scenario"] == identity(root / script, files[script]), script)
        require(report["pocketIc"] == identity(host, tools[host]), host)
        require(report["baseline"] == identity(manifest(src), images[src]["manifest"]), src)
        require(len(report["stages"]) == len(CHECKS[case]), case)
        for step, stage in enumerate(report["stages"], 1):
            require(stage["step"] == step and stage["verified"] is True, case)
            require(stage["candidate"] == identity(manifest(dst), images[dst]["manifest"]), dst)
            pre = stage["preflight"]
            require(pre["status"] == "compiler-policy-match" and pre["baseline"] == expected(src)
                    and pre["candidate"] == expected(dst), case)
            require(stage.get("check") == CHECKS[case][step-1], case)
            if case == "rollback":
                require(stage.get("stableUnchanged") is True
                        and "Panicked at 'business fence required'" in stage.get("rejection", "")
                        and "CanisterCalledTrap" in stage["rejection"], case)
            else:
                require("rejection" not in stage and "stableUnchanged" not in stage, case)
            src = dst
        ticks = report["ticks"]
        require(set(ticks) == {"submitted","asynchronous","completed"}
                and all(type(v) is int and v >= 0 for v in ticks.values())
                and ticks["submitted"] >= (40 if case == "trusted" else 160), case)

    reports = {}
    samples = {}
    for src,dst in pairs.items():
        for case in scripts:
            stem = dst + "-" + case
            path, log = out / (stem + ".json"), out / (stem + ".log")
            data = d["load"](path)
            check(data, src, case)
            text = log.read_text()
            require(text.endswith(f"Local KEEP rehearsal passed. Report: {path}\n")
                    and (d["TRAP"] in text) == (case == "rollback"), log)
            reports[stem] = dict(report=d["digest"](path), log=d["digest"](log),
                                 submitted=data["ticks"]["submitted"])
            if src == "candidate13":
                samples[case] = data
    for ext in ["json","log"]:
        require({p.stem for p in out.glob("*." + ext)} == set(reports), ext)
    rejected = controls(check, "candidate13", samples)
    return dict(status="PASS", run=label, runner=PIN, tools={k.name:v for k,v in tools.items()},
                modules=d["MODULES"], files=files, pairs=pairs, images=images,
                scenarios=scripts, checks=CHECKS, reports=len(reports),
                successfulStages=len(pairs) * sum(len(v) for k,v in CHECKS.items() if k != "rollback"),
                protectedRollbacks=len(pairs), rejectedSamples=rejected, receipts=reports)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", nargs="?", default="current")
    parser.add_argument("--json", action="store_true", help="emit regenerated evidence")
    args = parser.parse_args()
    data = verify(args.label)
    formatted = json.dumps(data, indent=2) + "\n"
    if args.json:
        print(formatted, end="")
    else:
        if args.label == "current":
            require((HERE / "evidence.json").read_bytes() == formatted.encode(), "retained evidence")
        print(f"PASS {data['reports']} local pool reports, {data['successfulStages']} KEEP stages, "
              f"{data['protectedRollbacks']} rollbacks, {data['rejectedSamples']} rejected samples")
