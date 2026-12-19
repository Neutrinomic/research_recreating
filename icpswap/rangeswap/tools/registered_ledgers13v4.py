"""Recheck the C13 official ledger suite using the final V4 registry on local PocketIC."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy


APP = Path(__file__).resolve().parents[1]
BASE = APP / "target/registered13v4"
EVIDENCE = APP / "evidence/registered13v4.json"
PREVIOUS_TOOL = APP / "tools/registered_ledgers13v3.py"
PREVIOUS = APP / "evidence/registered13v3.json"
TOOL_SHA = "2fdfbcab06d30012925f48bc400f1d4dd6f166af3750ab1d9b78641bb8ae7c76"
PREVIOUS_SHA = "432bc3d30ccdf115bcce7add3d4a0befab828499abee13589e125d2ef9dd91f1"
REGISTRY = "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
REG_PIN = "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"

if sha256(PREVIOUS_TOOL.read_bytes()).hexdigest() != TOOL_SHA:
    raise ValueError("review the changed V3 verifier")
v3 = runpy.run_path(str(PREVIOUS_TOOL))
require, digest = v3["require"], v3["digest"]


def verify():
    prior = v3["pinned"](PREVIOUS, PREVIOUS_SHA)
    require(v3["verify"]() == prior, "original C13/V3 evidence")
    registry = v3["image"]("reg13-strict/final/build/registry", REG_PIN, REGISTRY)
    manifests = dict(prior["manifests"], registry=v3["ref"](registry))
    pins = dict(prior["inputs"])
    pins[str(PREVIOUS.relative_to(APP))] = PREVIOUS_SHA
    pins[str(Path(__file__).resolve().relative_to(APP))] = digest(Path(__file__))
    data = dict(pool=prior["pool"], poolBytes=prior["poolBytes"], registry=REGISTRY,
                manifests=manifests, inputs=pins, fixture=prior["fixture"],
                ledgerHashes=prior["ledgerHashes"], scope=prior["scope"])
    paths = {}
    for key, original in prior["paths"].items():
        old = APP / original["directory"]
        folder = BASE / old.name
        modules = list(original["tests"])
        if key == "provision":
            modules.append("provisioned")
        for module in modules:
            path = folder / (module + ".mjs")
            source = old / path.name
            require(digest(source) == pins[str(source.relative_to(APP))], source)
            # Only the registry module, manifest and path may change.
            expected = (source.read_text().replace(v3["REGISTRY"], REGISTRY)
                        .replace(v3["REG_PIN"], REG_PIN)
                        .replace("reg12-strict/final/build/", "reg13-strict/final/build/"))
            require(path.read_bytes() == expected.encode(), path)
            pins[str(path.relative_to(APP))] = digest(path)
        specs = dict(data, admission=key)
        output = folder / "target"
        tests, repeated, stale = {}, {}, []
        for name, old_result in original["tests"].items():
            test = v3["inspect"](folder, output, name, specs)
            require(test["submittedTicks"] == old_result["submittedTicks"], "same submitted ticks")
            require(test.get("result") == old_result.get("result"), "same history")
            other = v3["inspect"](folder, output / "repeat", name, specs)
            require(other == dict(test, log=other["log"]), "matching fresh repeat")
            # Keep the new primary report but substitute the actual V3 log.
            # All seven cases must reject that otherwise successful pairing.
            row = json.loads((output / (name + ".json")).read_bytes())
            text = (old / "target" / (name + ".log")).read_text()
            reason = "registry installation" if key == "provision" else (
                "funding route" if name == "route" else "strict registration")
            try:
                v3["check"](name, row, text, specs, folder)
            except ValueError as exc:
                require(str(exc) == f"unverified {reason}", "wrong reason for stale registry")
            else:
                raise ValueError(f"V3 log accepted for {name}")
            stale.append(name)
            tests[name] = test
            repeated[name] = dict(directory="repeat", report=other["report"], log=other["log"])
        rejected = v3["controls"](folder, specs)
        require(rejected == original["rejectedControls"], "same controls")
        paths[key] = dict(directory=str(folder.relative_to(APP)), tests=tests,
                          repeat=repeated, rejectedControls=rejected, rejectedV3Logs=stale)
    return dict(**data, paths=paths)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="print the verified summary")
    args = parser.parse_args()
    encoded = json.dumps(verify(), indent=2) + "\n"
    if args.json:
        print(encoded, end="")
    else:
        require(encoded.encode() == EVIDENCE.read_bytes(), EVIDENCE)
        print("PASS C13 and V4, seven fresh installs, seven identical repeat reports, 17 evidence controls, 7 rejected V3 logs")
