"""Verify the additional first-refusal to second-request exercise."""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT.parent))
from audit import JAR, trace, require
from orders.results import REGISTRY, exact, unique
from run import POCKET, BUILD, sha

MODELS = ROOT.parents[2] / "verification/recovery/proof"
TARGET = ROOT / "target/retry.cx3cSm"
EVIDENCE = ROOT / "target/installed.47Xzil"


def check_model(folder, module, states, witnesses):
    data=json.loads((folder/"summary.json").read_bytes(), object_pairs_hook=unique)
    require(data["jarSha256"]==JAR and data["standards"]==["icrc"] and data["target"]=="ic"
            and data["status"]=="bounded" and data["module"]==module, "ICRC model")
    source=module+".tla"
    require(sha(MODELS/source)==data["sourceSha256"][source]
            and sha(MODELS/(module+".cfg"))==data["configSha256"], "recovery model source")
    for case, result in zip(["Safety", *witnesses.split()],data["results"],strict=True):
        safety=case=="Safety"
        violation=None if safety else case
        require(result["case"]==case and result["expectedViolation"]==violation,case)
        require(sha(folder/(case+".cfg"))==result["configSha256"],case+" config")
        if safety:
            require(result["outcome"]=="bounded" and result["exitCode"]==0 and
                    result["distinctStates"]==states,case)
        else:
            require(result["outcome"]=="witness" and result["exitCode"]==12,case)
        trace(folder,case,violation,result["actions"],result)


def installed():
    report=json.loads((EVIDENCE/"receipt.json").read_bytes(),object_pairs_hook=unique)
    require(report["status"]=="PASS" and report["assertionsPassed"] is True and
            report["installedWasmSha256"]==REGISTRY and report["pocketIc"]["sha256"]==POCKET
            and report["ticks"]["submitted"]>0,"PocketIC install")
    for key,path in (("scenario", ROOT/"refused.mjs"),("artifact",(ROOT.parent/BUILD).resolve())):
        exact(report[key],dict(bytes=path.stat().st_size,path=str(path),sha256=sha(path)),key)
    text=(EVIDENCE/"check.log").read_text()
    require("Local fresh-install test passed." in text,"local result")
    prefix="UPGRADE14_NEW_RETURN "
    row,=[s[len(prefix):] for s in text.splitlines() if s.startswith(prefix)]
    data=json.loads(row,object_pairs_hook=unique)
    archive=json.loads((ROOT.parents[1]/"registry14/pool/archive.json").read_bytes())["direct"]
    initial=[6,12,4]
    expected=dict(registry=REGISTRY,source=archive["baseline"]["wasm"],destination=archive["keep"]["wasm"],
                  original="1",fresh="2",initial=list(map(str,initial)),final=["7","13","4"],
                  proofs=[dict(slot=129+2*i,block=str(initial[i]),net=str(21-fee))
                          for i,fee in enumerate([3,2])],
                  vault=["3000","3500","2996"],held="100",dust="3")
    exact(data,expected,"new return")


if __name__=="__main__":
    check_model(TARGET/"model","Foreign",729,
                "NeverPaid NeverLate NeverRecovered NeverRace NeverRefused NeverStale")
    check_model(TARGET/"pair","StagedExit",96,
                "NeverRetired NeverFull NeverExit NeverArchive NeverFenced NeverLate")
    installed()
    print("Verified 825 bounded ICRC states, 12 witnesses and fresh returns at slots 129 and 131.")
