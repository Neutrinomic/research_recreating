"""Compare every recorded output of the isolated build with the approved original."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
SAVED = HERE / "target/run-h5tf96_4"
TOOLS = runpy.run_path(str(HERE / "offline.py"))
C14 = TOOLS["C14"]
digest, require = TOOLS["digest"], TOOLS["require"]
DETAIL = "rangeswap.build.json"


def normalized(manifest):
    result = deepcopy(manifest)
    elapsed = result.pop("buildSeconds")
    require(type(elapsed) in (float, int) and elapsed > 0
            and result["canonicalBuild"].pop("build_seconds") == elapsed, "elapsed seconds")
    item, = [r for r in result["outputs"] if Path(r["path"]).name == DETAIL]
    # The complete build file has already been compared to canonicalBuild.
    item.pop("sha256")
    item.pop("bytes")
    return result


def compare(directory):
    require(directory.resolve() == directory and directory.parent == HERE / "target"
            and directory.name.startswith("run-"), directory)
    for path, expected in TOOLS["sources"]().items():
        require(digest(directory / "source" / path) == expected, path)
    original, actual = C14, directory / "build" / C14.name
    a, b = [json.loads(p.read_bytes()) for p in (original, actual)]
    for manifest, path in [(a, original), (b, actual)]:
        names = set()
        for row in manifest["outputs"]:
            label = Path(row["path"])
            require(label.parent == C14.parent and label.name not in names, label)
            names.add(label.name)
            file = path.parent / label.name
            require(digest(file) == row["sha256"] and file.stat().st_size == row["bytes"], file)
        require(len(names) == 19 and len(manifest["sources"]) == 1300, path)
        require(json.loads((path.parent / DETAIL).read_bytes()) == manifest["canonicalBuild"], DETAIL)
    require(normalized(a) == normalized(b), "changes other than elapsed build time")
    require(digest(directory / "verify.log") == digest(TOOLS["ORIGINALS"] / "verified-fresh.log"), "CLI")
    same = sorted(name for name in names if digest(C14.parent / name) == digest(actual.parent / name))
    require(names - {DETAIL} <= set(same), "all non-timing outputs")
    return dict(manifest=digest(C14), wasm=a["wasmSha256"], raw=digest(actual.parent / "rangeswap.raw.wasm"),
                archivedInputs=len(a["sources"]), identical=same, elapsed=[a["buildSeconds"], b["buildSeconds"]],
                newManifest=digest(actual), log=digest(directory / "build.log"), verification=digest(directory / "verify.log"))


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("usage: verify.py [extra-run-directory]")
    saved = compare(SAVED)
    if len(sys.argv) == 2:
        run = Path(sys.argv[1]).resolve()
        require(run != SAVED, "choose a fresh run")
        compare(run)
    print(json.dumps(saved, indent=2))
