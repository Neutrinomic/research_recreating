"""Replay the two post-review design checks in a fresh directory, without installation."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
VAULT = HERE.parents[2] / "rangeswap/math/Vault.smt2"
MODEL = "3f59717fee632c35b26c5e46741418d3b0169f4d49f4ef06682c0d27fe015407"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
PATH = "Partial,Other,Cross"
WITNESS = """
(define-fun Cross ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Spend 1)) (= (free (ada s)) 0)
       (= (held (bo s)) 7) (balanced t)))
"""
# Replace only the stutter fallback of Next. The mutant books Ada's spend
# from Bo's hold, with a matching inventory increase. Frame stays untouched.
FALLBACK = "            s)))))))))))\n\n; Each account"
MUTANT = """            (ite (and (= a (Do Ada Spend 1)) (= x 0)
                      (= (phase (bo s)) Reserved) (= (peer (bo s)) Pending)
                      (> (held (bo s)) 0))
                 (let ((d (bo s)))
                   (Vault (terms s) (locked s) (fill s) (+ (inventory s) 1)
                          (Book x r g (+ w 1) (phase c) v (wallet c))
                          (Book (free d) (- (held d) 1) (gross d) (spent d)
                                (phase d) (peer d) (wallet d))
                          (physical s) (charged s)))
                 s))))))))))))

; Each account"""


def check(value, why):
    if not value:
        raise ValueError(why)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def cli(*args, expected=0):
    p = subprocess.run(["cdk-rsx", *args], cwd=HERE, capture_output=True, text=True, timeout=180)
    check(p.returncode == expected, p.stdout + p.stderr)
    return p.stdout.strip()


def cross_owner(work, fault):
    source = VAULT.read_text()
    check(digest(VAULT) == MODEL and source.count(FALLBACK) == 1, "vault input changed")
    name = "altered" if fault else "guarded"
    out = work / name
    model = work / (name + ".smt2")
    model.write_text((source.replace(FALLBACK, MUTANT) if fault else source) + WITNESS)
    cli("model", "induct", "--target", "portable", "--model", model, "--enabled", "Enabled",
        "--guarantee", "Frame", "--path", PATH, "--out-dir", out, expected=int(fault))
    r = json.loads((out / "result.json").read_text())
    check(r["inputs"][0]["sha256"] == digest(model) and r["target"] == "portable"
          and r["solver"]["version"] == "Z3 version 4.15.4 - 64 bit", "induction inputs")
    rows = {x["name"]: x for x in r["results"]}
    expected = {"initial": "sat", "initialStep": "sat", "base": "unsat", "enabled": "sat",
                "inputCoverage": "unsat", "preservation": "sat" if fault else "unsat",
                "guarantee:Frame": "sat" if fault else "unsat", "consequence": "unsat",
                "path:" + PATH: "sat"}
    failed = {k for k, x in rows.items() if not x["passed"]}
    check({k: x["actual"] for k, x in rows.items()} == expected and
          failed == ({"preservation", "guarantee:Frame"} if fault else set()) and
          r["status"] == ("refuted" if fault else "inductive"), f"unexpected vault result {failed}")
    witness = rows["path:" + PATH]["witness"]
    values = out / witness["values"]
    check(digest(values) == witness["valuesSha256"], "cross-owner witness digest")
    trace = json.loads(values.read_text())
    check(trace["actions"] == [["Do", "Ada", "Decide", "3015"], ["Do", "Bo", "Withdraw", "7"],
                               ["Do", "Ada", "Spend", "1"]], "cross-owner witness path")
    states = trace["states"]
    ada, bo = [[int(s[i][2]) for s in states] for i in (5, 6)]
    change = int(states[-1][4]) - int(states[-2][4])
    check(ada == [0, 985, 985, 985] and bo == [0, 0, 7, 7 - int(fault)] and change == int(fault)
          and (states[-1] != states[-2]) == fault, "cross-owner trace")
    return dict(model=digest(model), status=r["status"], checks=expected, adaHold=ada, boHold=bo,
                inventoryChange=change)


def hold(work):
    jar = Path(os.environ["TLC_JAR"])
    check(jar.is_absolute() and digest(jar) == TLC, "expected TLC 1.7.4")
    check(digest(HERE / "proof/verification.toml") ==
          "88ff08e618bb64e81c38cb41e00b3910642a83d390251a7f106185373ca742a0", "unreviewed plan")
    cli("proof", "doctor", "--design-only")
    out = work / "keep"
    cli("proof", "check", "--design-only", "--offline", "--out-dir", out)
    r = json.loads((out / "report.json").read_text())
    check(r["status"] == "design-checked" and r["implementation"] == "unresolved"
          and r["qualified"] is False and r["designOnly"] and not r["skipped"], "design scope")
    model, *faults = r["checks"]
    check(model["status"] == "bounded" and model["operator"] == "SafeKeep"
          and model["distinctStates"] == 25 and model["module"] == "HoldAcrossKeep", "hold model")
    for row in r["checks"]:
        check(digest(out / row["name"] / "summary.json") == row["sha256"], "model record digest")
    raw = json.loads((out / "hold/summary.json").read_text())
    check(raw["sourceSha256"]["HoldAcrossKeep.tla"] == digest(HERE / "proof/HoldAcrossKeep.tla")
          and raw["jarSha256"] == TLC and raw["results"][0]["queuedAtExit"] == 0
          and raw["results"][0]["outcome"] == "bounded", "incomplete model search")
    paths = {x["case"]: x["actions"] for x in raw["results"] if x["outcome"] == "witness"}
    check(set(paths) == set(model["witnesses"]) ==
          {"NeverRestored", "NeverPaidReplay", "NeverUnpaid", "NeverHidden", "NeverVerified"}
          and "Verify" in paths["NeverVerified"] and "DenyOther" in paths["NeverPaidReplay"],
          "hold witnesses")
    controls = {x["name"]: x["counterexample"]["actions"] for x in faults
                if x["counterexample"]["invariant"] == "SafeKeep"}
    check(len(faults) == 4 and all(x["status"] == "fault-detected" for x in faults)
          and {k: v[-1] for k, v in controls.items()} ==
          {"hold-Drop": "Keep", "hold-Rebind": "Keep", "hold-Resend": "Retry", "hold-Timeout": "Lost"},
          "hold controls")
    return dict(states=model["distinctStates"], witnesses=paths, controls=controls,
                implementation=r["implementation"], qualified=r["qualified"])


def run():
    check(cli("--version") == "cdk-rsx-cli 0.1.5", "use CDK RSX 0.1.5")
    files = [Path(__file__).resolve(), *sorted((HERE / "proof").glob("*"))]
    with TemporaryDirectory() as work:
        return dict(inputs={str(p.relative_to(HERE)): digest(p) for p in files}, vault=MODEL,
                    guarded=cross_owner(Path(work), False), altered=cross_owner(Path(work), True),
                    keep=hold(Path(work)))


if __name__ == "__main__":
    check(run() == json.loads((HERE / "results.json").read_text()), "post-review records differ")
    print("Vault isolation replayed. Pool KEEP passed 25 states, 5 witnesses and 4 fault controls.")
