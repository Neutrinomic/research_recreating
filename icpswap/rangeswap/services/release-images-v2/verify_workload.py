"""Cross-check local pressure and fresh-path receipts. No external operations."""
import json
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "target"
GATE = OUT / "fresh-nkpe9xdj/target/checked"
FRESH = "d4c29787fb39bdc7c28ec38ac788f4a5837f66d3f64a36971bb4dd2e8cb90896"
BUILD = "551c9dc2fc98a46d7a4436a5ae9ee535269c725c9a0de368053e8d61e09fdf40"
PINS = {
    "pressure": "e5fb2881a72f34ab8e674936a2cc298aa495f1a9940375d4b491c20d717ac66c",
    "fresh-pressure": "a5d97d0545910c593e441b59ecb88a7d518ed315c0908641da5d5093691dc59d",
    "fresh-installer": "1e77a2648bb34b93e5da5a39b62829963ffe9ca468ac3900afc12973d50a3ecc",
    "fresh-factory": "bdee762a9af48469ea90860908c11a7ba07285b431ddc2ba098e10fca3a7a8b0",
    "fresh-roster-factory": "3081b75245fb9fcde881f495fdf0eaaa9101502b1f120fb68f96c34900c60056",
}


def check(condition, label):
    if not condition:
        raise ValueError(f"unverified {label}")


def pinned(path, pin):
    content = path.read_bytes()
    check(sha256(content).hexdigest() == pin, path)
    return content


def verify():
    exact = json.loads(pinned(HERE / "evidence.json", "309825891af725054c5748471c967c2a5928c53ac1578c023c86f3c995e7b2bb"))
    doc = json.loads(pinned(OUT / "fresh/releases.manifest.json", BUILD))
    check(doc["wasmSha256"] == FRESH and doc["sourceUnchangedDuringBuild"], FRESH)
    pinned(OUT / "fresh/releases.wasm", FRESH)
    for name, pin in PINS.items():
        d = json.loads(pinned(OUT / f"{name}.json", pin))
        check(d["status"] == "PASS" and d["pocketIc"]["sha256"] == exact["simulator"], name)
        file = Path(d["scenario"]["path"])
        check(file.parent == HERE / "test" and file.suffix == ".mjs", file)
        pinned(file, d["scenario"]["sha256"])
        if name == "fresh-installer":
            stage, = d["stages"]
            check(stage["verified"] and d["baseline"]["sha256"] == stage["candidate"]["sha256"] == BUILD
                  and stage["preflight"]["status"] == "compiler-policy-match", name)
        else:
            module, manifest = (exact["candidate"], exact["manifest"]) if name == "pressure" else (FRESH, BUILD)
            check(d["installedWasmSha256"] == module and d["artifact"]["sha256"] == manifest
                  and d["assertionsPassed"] is True, name)
    text = pinned(OUT / "pressure.log", "b68f7727675d1e826f147604ec27e7284aa76b692855480372bdb18e1249f720")
    prefix = "ROSTER_SUMMARY "
    summary, = [json.loads(row[len(prefix):]) for row in text.decode().splitlines() if row.startswith(prefix)]
    check(summary["count"] == 8192 and summary["module"] == exact["candidate"], "pressure")
    check([(r["n"], r["revision"]) for r in summary["samples"]] == [(1024, 1024), (7168, 8192)], "windows")
    report = json.loads(pinned(GATE / "report.json", "bb2e1853c59028f71c70ad8142a42361a120ebeff73723609b56119a1f762bf9"))
    check(report["status"] == "checks-passed" and not report["skipped"] and
          len(report["checks"]) == 42 and not report["qualified"], "fresh plan")
    for item in report["checks"]:
        if "report" in item:
            path = Path(item["report"])
            check(path.resolve().is_relative_to(GATE), path)
            pinned(path, item["sha256"])
        if item["kind"] == "installed":
            check(item["status"] == "PASS", item["name"])
    for file, value in report["inputs"].items():
        pinned(GATE.parents[1] / file, value)
        if file not in ("proof/verification.toml", "test/fixtures.mjs"):
            pinned(HERE / file, value)
    return dict(scope="Local fixtures only", freshModule=FRESH, pinnedReports=PINS, pressure=summary,
                stagedCheckCount=len(report["checks"]), stagedPin="bb2e1853c59028f71c70ad8142a42361a120ebeff73723609b56119a1f762bf9")


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
