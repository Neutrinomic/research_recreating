"""Reproduce the RangeSwap payout proof and the SDK's SMT-only checks."""

from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import mkdtemp

ROOT = Path(__file__).resolve().parents[1]
# Only execute the reviewed 0.1.5 code. The scripts use one another by local import.
PINS = {
    "proofs/induction/check.py": "3afd665a1784a7884e2993e7cc990517dff9ac41a1811a2c61e5992e0afda5af",
    "tools/app_kit.py": "bab57f46bc3f9544cd3b7dd502973767f0bc769f5acd1c2e80841dc4a8b4a5b8",
    "tools/induct.py": "e63144d26c8889ac36c200e77661182285160cb1b36a9d0e7a3ae0fdfe1af498",
    "tools/tlc_result.py": "c1f65f98da86204e57123b2b1347784ec65b8cc46761606cc94f3d5e154b4127",
    "tools/owner_history.py": "dc244f38eacf4b0ab990a1936e41694c332035522cd1c304ac0fadf06bc774b0",
    "tools/owner_collections.py": "a56bc16b3655b7be1a0a9d39bccff8fc7a6b6f9633675715973854c93b9615f8",
}


def read(path):
    return json.loads(path.read_text())


def induct(dest, model, *args, fault=False):
    cmd = ["cdk-rsx", "model", "induct", "--target", "portable",
           "--model", model, *args, "--out-dir", dest]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    report = read(dest / "result.json")
    rows = report["results"]
    errors = [row for row in rows if not row["passed"]]
    if (proc.returncode != int(fault)
            or report["target"] != "portable"
            or report["status"] != ("refuted" if fault else "inductive")
            or [e["name"] for e in errors] != (["preservation"] if fault else [])):
        raise RuntimeError(f"Unexpected induction result at {dest}\n{proc.stdout}{proc.stderr}")
    if fault:
        example = read(dest / errors[0]["counterexample"]["values"])
        before, after = example["states"]
        if (example["actions"] != ["Timeout"] or before[3] != "InFlight"
                or after[3] != "Released" or after[4] == "Rejected"):
            raise RuntimeError(f"Unexpected payout fault witness at {dest}")
    print(f"{model.name} {report['status']} ({len(rows)} obligations)", flush=True)
    return len(rows)


def payout(run):
    model = ROOT / "math/Payout.smt2"
    args = ["--enabled", "Enabled", "--guarantee", "Immutable"]
    obligations = induct(run / "payout", model, *args, "--cover", "AtFee", "--cover", "FreeLedger",
                         "--path", "Sent,Landed,Lost,Confirmed,Replay",
                         "--path", "Sent,Lost,Denied,Restored,Replay")
    old = "(Leg g f Unknown v g 0 0 0 1)"
    bad = "(Leg g f Released v 0 g 0 0 1)"
    text = model.read_text()
    if text.count(old) != 1:
        raise RuntimeError("Review the timeout control")
    changed = run / "EarlyRelease.smt2"
    changed.write_text(text.replace(old, bad))
    induct(run / "fault", changed, *args, fault=True)
    return {"source": sha256(text.encode()).hexdigest(), "obligations": obligations,
            "earlyRelease": "refuted on Timeout"}


def sdk(run):
    subprocess.run(["cdk-rsx", "model", "export", "--target", "ic", "--standard", "icrc",
                    run / "kit"], check=True)
    kit = run / "kit/verification"
    for name, pin in PINS.items():
        path = kit / name
        if path.is_symlink() or sha256(path.read_bytes()).hexdigest() != pin:
            raise RuntimeError(f"Review {path} before execution")
    sources = {str(p.relative_to(kit)): sha256(p.read_bytes()).hexdigest()
               for p in sorted((kit / "proofs").rglob("*.smt2"))}
    digest = sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest()
    if digest != "6f39792b5ffe64f25c2b264ea03902c1c7eac55a7fde4b2dee1fd8c2220149c0":
        raise RuntimeError("Review the SDK's SMT inventory")

    for name, script, args in [
        ("laws", "tools/owner_collections.py", ["model"]),
        ("history", "tools/owner_history.py", []),
        ("examples", "proofs/induction/check.py", []),
    ]:
        subprocess.run([sys.executable, "-B", "-E", "-s", kit / script, *args,
                        "--output", run / name], cwd=run, check=True, timeout=300)

    proofs = kit / "proofs"
    collections = proofs / "owner-collections"
    index = induct(run / "index", proofs / "induction/OwnerIndexContract.smt2",
                   "--module", collections / "OwnerCollections.smt2",
                   "--module", collections / "OwnerIndex.smt2",
                   "--module", proofs / "induction/IndexedOwner.smt2",
                   "--enabled", "Enabled", "--successor", "Expected",
                   "--guarantee", "Exact", "--guarantee", "Admission",
                   "--cover", "StoredZero", "--cover", "Denied", "--path", "Fund,Clear")
    notices = induct(run / "notices", proofs / "reducer-graph/notices/notices.smt2",
                     "--component", "Empty", "--case", "Append", "--case", "Reject",
                     "--enabled", "Enabled", "--successor", "Expected",
                     "--guarantee", "Once", "--guarantee", "RefusalFrame",
                     "--path", "Append,Reject,Append")
    window = subprocess.check_output(["z3", proofs / "owner-sequences/Window.smt2"],
                                     timeout=30, text=True).splitlines()
    if window != ["unsat"] * 3 + ["sat"] * 2:
        raise RuntimeError(f"Unexpected Window.smt2 answers {window}")
    laws = read(run / "laws/summary.json")["model"]
    history = read(run / "history/summary.json")
    examples = {p.parent.name: read(p)["status"] for p in sorted((run / "examples").glob("*/result.json"))}
    return {"sources": sources, "collections": {k: len(v) for k, v in laws.items()},
            "history": {k: len(history[k]) for k in ("proofs", "controls")},
            "examples": examples, "index": index, "notices": notices, "window": window}


def main():
    for command, version in [(["cdk-rsx", "--version"], "cdk-rsx-cli 0.1.5"),
                             (["z3", "-version"], "Z3 version 4.15.4 - 64 bit")]:
        if subprocess.check_output(command, text=True).strip() != version:
            raise SystemExit(f"Expected {version}")
    target = ROOT / "target"
    target.mkdir(exist_ok=True)
    run = Path(mkdtemp(prefix="arithmetic-", dir=target))
    print(run, flush=True)
    summary = {"payout": payout(run), "sdk": sdk(run)}
    (run / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(run / "summary.json")


if __name__ == "__main__":
    main()
