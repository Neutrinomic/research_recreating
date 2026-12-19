"""Recheck the same local exercises with the fee receiver before and after the page fix."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
RELEASE = HERE.parents[1] / "fees-v3/target/exact/build"
CANDIDATE = "41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7"
MANIFEST = "c517354fd04a3d4c0f063b0307700e19cfcee451e052bde1fa95017b49f04dd7"
RECEIPT = "7ced758dcacd8a6205ecd3bba73f4070631eab7ce3af52041a54789d3dfc3cbb"
WIRE = "dbe6f7b7f90d03967d12d855432b8a243f28f2570e8cb20f46ee8f2a1f7f5acf"


def require(ok, label):
    if not ok:
        raise ValueError(f"Local comparison failed for {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def identity(path):
    return dict(sha256=digest(path), bytes=path.stat().st_size, path=str(path))


def validate(name, before, after, host, artifact):
    require(after["status"] == "PASS" and after["scenario"] == before["scenario"]
            and after["pocketIc"] == before["pocketIc"] and after["pocketIc"]["sha256"] == host, name)
    require(after["ticks"]["completed"] == after["ticks"]["asynchronous"], name)
    if name == "keep":
        step, = after["stages"]
        check = step["preflight"]
        require(step["verified"] is True and step["check"] == before["stages"][0]["check"]
                and after["baseline"] == artifact == step["candidate"]
                and check["status"] == "compiler-policy-match"
                and check["baseline"]["wasm_sha256"] == check["candidate"]["wasm_sha256"] == CANDIDATE, name)
    else:
        require(after["artifact"] == artifact and after["assertionsPassed"] is True
                and after["installedWasmSha256"] == CANDIDATE, name)


def output(report):
    lines = report.with_suffix(".log").read_text().splitlines()
    require(len(lines) > 1 and lines[-1].endswith("Report: " + str(report)), report)
    return lines[:-1]


def compare(path):
    path = path.resolve(strict=True)
    require(path.parent == HERE / "target" and path.name.startswith("successor."), path)
    previous = HERE / "evidence.json"
    require(digest(previous) == RECEIPT, previous)
    base = read(previous)
    folder = HERE / base["run"] / "checked"
    manifest = RELEASE / "fees.manifest.json"
    artifact = identity(manifest)
    require(artifact["sha256"] == MANIFEST and read(manifest)["wasmSha256"] ==
            digest(RELEASE / "fees.wasm") == CANDIDATE, manifest)
    require(digest(RELEASE / "fees.wire.json") == WIRE ==
            digest(HERE.parents[2] / "target/fees/joined9/build/fees.wire.json"), "Wire schema")
    reports = {}
    for name, pin in base["receiptAndLogSha256"].items():
        old = folder / (name + ".json")
        require(sha256(old.read_bytes() + old.with_suffix(".log").read_bytes()).hexdigest() == pin, name)
        file = path / old.name
        before, after = read(old), read(file)
        validate(name, before, after, base["host"]["pocketIc"], artifact)
        require(output(file) == output(old), name)
        reports[name] = dict(report=digest(file), log=digest(file.with_suffix(".log")),
                             beforeTicks=before["ticks"]["submitted"], afterTicks=after["ticks"]["submitted"])
    require(len(reports) == 11 and "keep" in reports and "trace" in reports, "exercises")
    return dict(scope="Repeated local fee scenarios. Business log lines matched except for report destinations.",
                run=str(path.relative_to(HERE)), receiver=CANDIDATE, manifest=MANIFEST,
                wire=WIRE, prior=RECEIPT, host=base["host"]["pocketIc"], pool=base["images"]["pool"],
                registry=base["images"]["registry"], outcome=base["settlementAtoms"],
                driver=digest(HERE / "compare.sh"), checker=digest(Path(__file__)), trials=reports)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, help="directory printed by compare.sh")
    args = parser.parse_args()
    if args.run:
        print(json.dumps(compare(args.run), indent=2))
    else:
        saved = read(HERE / "successor.json")
        require(saved == compare(HERE / saved["run"]), "retained comparison")
        print("PASS 11 matched local fee traces and identical Wire schema")
