"""Run an ordinary RSX temporal plan against completed installed histories.

The outer plan qualifies safety evidence only. This nested plan explicitly
leaves implementation progress unresolved.
"""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

CASES = {"journeyexit": "journey-exit.mjs", "journeymany": "journey-many.mjs",
         "journeygrowth": "growth.mjs"}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def receipts():
    build = Path("evidence/civic.manifest.json")
    image = read(build)
    require(not image["features"] and image["sourceUnchangedDuringBuild"], "unexpected build")
    for case, source in CASES.items():
        row = read(Path("evidence", case + ".json"))
        require(row["status"] == "PASS" and row["assertionsPassed"] is True,
                "incomplete installation " + case)
        require(row["artifact"]["sha256"] == sha(build) and
                row["installedWasmSha256"] == image["wasmSha256"], "wrong image " + case)
        require(row["scenario"]["sha256"] == sha(Path("test", source)),
                "wrong scenario " + case)
    print("Validated the exit, concurrent proposal and growth installation receipts.")


def run(cli, jar, root, output):
    out = Path(output).resolve()
    src = out / "source"
    for folder in ("proof", "test", "evidence"):
        (src / folder).mkdir(parents=True)
    shutil.copyfile("proof/progress.toml", src / "proof/verification.toml")
    for path in Path("proof").glob("Journey*"):
        if path.suffix in (".tla", ".cfg"):
            shutil.copyfile(path, src / path)
    for name in (*CASES.values(), "check-progress.py", "journey-scale.mjs"):
        shutil.copyfile(Path("test", name), src / "test" / name)
    for name in CASES:
        shutil.copyfile(root / (name + ".json"), src / "evidence" / (name + ".json"))
    shutil.copyfile(root / "build/civic.manifest.json", src / "evidence/civic.manifest.json")

    # Reject even a successful receipt when it belongs to another installation.
    sample = src / "evidence/journeyexit.json"
    original = sample.read_bytes()
    sample.write_text(json.dumps(dict(read(sample), installedWasmSha256="0" * 64)))
    fault = subprocess.run([sys.executable, "test/check-progress.py", "--receipts"],
                           cwd=src, text=True, capture_output=True)
    sample.write_bytes(original)
    require(fault.returncode and "wrong image journeyexit" in fault.stderr, "unlinked receipt accepted")
    subprocess.run([cli, "proof", "check", "--offline", "--tlc-jar", str(Path(jar).resolve()),
                    "--out-dir", str(out / "checked")], cwd=src, check=True)
    report = read(out / "checked/report.json")
    require(report["status"] == "checks-passed" and not report["designOnly"] and
            not report["skipped"] and not report["qualificationRequested"], "incomplete temporal run")
    require({c["id"] for c in report["claims"]} == {"Released", "FullRoll", "EventuallyRefunded"}
            and all(c["progress"] == "design-only" and c["model"]["propertyKind"] == "temporal"
                    and c["implementation"] == "unresolved" for c in report["claims"]),
            "temporal evidence has the wrong scope")


if __name__ == "__main__":
    if sys.argv[1:] == ["--receipts"]:
        receipts()
    else:
        run(sys.argv[1], sys.argv[2], Path(sys.argv[3]), sys.argv[4])
