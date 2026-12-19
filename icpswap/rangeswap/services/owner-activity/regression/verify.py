"""Verify an existing fresh-install campaign. Never start a simulator."""
import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
DRIVER = HERE / "regression.py"
REVIEWED = {
    DRIVER: "68023b27497b4a0785b348967ae99f051960941c378236fcd427d7351abb96a2",
    APP / "services/retirement-review/proof/dependencies.sha256":
        "bfd92756e672fcd85aac0941a5f97d735a1bddf96d0fb9d941fd35fe02b70e97",
    APP / "services/refunds/indexed/proof/dependencies.sha256":
        "e80d6d197f789092a0a9b91226e674fe66b774f165b102b33405c31ce83f90a3",
}
LOGS = {
    "lp-edges": "297ad275b9d1b1f1b4562b216790c64030e177fd6e2a05398d957d55e6c8d42b",
    "lp-funded-refusal": "62fbfee76fd61a9eff47ee3b72e7f212c42e63cdf4c94902f84a55d7dd4a5889",
    "lp-growth": "99fc1f35834847f3354febb8ff06333286c2664a6f7f6057015376fede6b4d46",
    "lp-retirement": "a43886d59adbde7f599051c046e09615af64e5f6597ea9d0cf357575b349dc2e",
    "lp-sweep": "9ceb575b97fa8573a5e50efdeeea72a1e7385bc4e82f3e3f0ad0548ff19809ec",
    "matrix-renewal": "e34a246c1e5c99229022b1adc29019828537cb550e99f73f9eb1a19a5dda1c5e",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unexpected {label}")


def service_inputs(driver, files, cases):
    # Service sources outside the pool manifest have their own older pins.
    known = {script: files[script] for script, _ in cases.values()}
    known.update(driver["load"](driver["PREVIOUS"])["modules"])
    for path in REVIEWED:
        if path.suffix == ".sha256":
            for line in path.read_text().splitlines():
                pin, src = line.split(maxsplit=1)
                name = str((path.parents[1] / src).resolve().relative_to(APP))
                if name in files and name.startswith("services/"):
                    known[name] = pin
    for name in files:
        if name.startswith("services/"):
            require(known[name] == files[name], name)


def pressure(path):
    # Only skip timing and resource measurements. Keep all logged economic
    # values, ledger blocks, position counts, tick data and receipt states.
    perf = {"ms", "cycles", "heap", "deltaHeap", "stable", "cycles_per_iteration", "p50_ms", "p95_ms"}

    def business(x):
        return {k: v for k, v in x.items() if k not in perf}

    result = []
    for line in path.read_text().splitlines():
        if line.startswith("LP_"):
            key, data = line.split(" ", 1)
            result.append((key, json.loads(data, object_hook=business)))
        elif line.startswith(("257 retired positions", "continued control")):
            result.append(line)
    require(result, path)
    return result


def controls(driver, data, script, pin):
    # Mutate in memory only. Exercise the same receipt checks as the replay.
    class Sample:
        def read_bytes(self):
            return json.dumps(row).encode()

    bad = [("status", "FAIL"), ("assertionsPassed", False), ("installedWasmSha256", "0" * 64),
           ("artifact.sha256", "0" * 64), ("scenario.sha256", "0" * 64),
           ("scenario.path", "/other.mjs"), ("pocketIc.sha256", "0" * 64), ("ticks.submitted", 0)]
    for key, value in bad:
        row = deepcopy(data)
        obj, sep, field = key.partition(".")
        if sep:
            row[obj][field] = value
        else:
            row[key] = value
        try:
            driver["receipt"](Sample(), 14, script, pin)
        except ValueError:
            continue
        raise ValueError(f"Accepted bad {key}")
    return len(bad)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", nargs="?", default="current")
    args = parser.parse_args()
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", args.label), "run name")
    for path, pin in REVIEWED.items():
        require(sha256(path.read_bytes()).hexdigest() == pin, path)
    d = runpy.run_path(str(DRIVER))
    out = HERE / "target" / args.label
    lock, cases = d["reviewed"]()
    service_inputs(d, lock["files"], cases)
    data = d["evidence"](out, lock, cases)
    exact = (json.dumps(data, indent=2) + "\n").encode()
    require((out / "evidence.json").read_bytes() == exact, "run receipt")
    if args.label == "current":
        require((HERE / "evidence.json").read_bytes() == exact, "retained evidence")
    for name, pin in LOGS.items():
        old = APP / f"target/c13-{name}.log"
        require(d["digest"](old) == pin, old)
        require(pressure(old) == pressure(out / f"{name}.log"), name)
    relative = cases["matrix"][0]
    count = controls(d, d["load"](out / "matrix.json"), out / "fixture" / relative, lock["files"][relative])
    print(f"PASS {len(cases)} fresh C14 reports, {len(LOGS)} C13 pressure comparisons, {count} rejected samples")


if __name__ == "__main__":
    main()
