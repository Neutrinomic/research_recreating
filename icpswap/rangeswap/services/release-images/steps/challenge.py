"""Repeat the two deliberate model faults in a new local directory."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parent
MODULE = "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b"


def checked(path, expected):
    data = (ROOT / path).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"review changed input {path}")
    return data.decode()


def main():
    plan = checked("proof/verification.toml", "42d03b45b95b26df2ec98de7a83d423563930318dc1dfda8bab2f5c4f34078a8")
    checked("bad_projection.py", "6374c1612d50c303b9c08d96445f2421a6615a75188e1140d42983fecb64c8d7")
    checked("proof/project.py", "553f17b3904a44050786e49db56c8e12a78c8ac0f51bb7b4fb6410edd030524e")
    relation = checked("proof/images.smt2", "53f8109e263d040106d4b25c442518ae9c070b41c81d5aed76512d5faeceb939")
    (ROOT / "target").mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(dir=ROOT / "target", prefix="challenge."))
    print(work, flush=True)
    checks = {c["name"]: c["command"] for c in tomllib.loads(plan)["check"]}

    def run(name, output, change, expect):
        args = [s.format(run=work, out=work / output, cli="cdk-rsx", tlc=os.environ["TLC_JAR"])
                for s in checks[name]]
        change(args)
        with (work / f"{output}.log").open("x") as log:
            result = subprocess.run(args, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                                    env=dict(os.environ, TMPDIR=str(work), CARGO_NET_OFFLINE="true"))
        if result.returncode != expect:
            raise ValueError(f"unexpected status {result.returncode} in {output}, see {log.name}")

    stale = work / "stale.smt2"
    stale.write_text(relation.replace("(= (flag a) (seal s))", "(<= 0 (flag a) 1)"))
    run("induction", "stale", lambda a: a.__setitem__(a.index("--model") + 1, str(stale)), 1)
    fault = json.loads((work / "stale/result.json").read_bytes())
    if fault["status"] != "refuted" or not any(
            x["name"] == "expectedSuccessor" and not x["passed"] for x in fault["results"]):
        raise ValueError("the stale seal control was not refuted")
    run("build", "build", lambda a: a.extend(["--offline", "--source-file", "bad_projection.py"]), 0)
    if hashlib.sha256((work / "build/releases.wasm").read_bytes()).hexdigest() != MODULE:
        raise ValueError("different release image")

    def graph(args):
        i = args.index("--")
        args[i:i] = ["--offline", "--input", "bad_projection.py"]

    def wrong(args):
        args[args.index("--adapter") + 1] = "bad_projection.py"

    run("graph", "graph", graph, 0)
    run("induction", "induction", lambda a: None, 0)
    run("steps", "wrong", wrong, 1)
    bad = json.loads((work / "wrong/result.json").read_bytes())
    point = bad.get("incompatiblePrefixEndsAt", {})
    if bad["status"] != "refuted" or point.get("phase") != "installed" or point.get("index") != 13:
        raise ValueError("expected first incompatible step at the approver clear")
    print("Both faults were detected. Wrong actor first diverged at installed row 13.")


if __name__ == "__main__":
    main()
