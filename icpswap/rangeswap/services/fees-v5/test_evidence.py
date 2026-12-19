"""Offline rejection tests. Only modify copies of the saved reports."""
import copy
import json
from pathlib import Path
import shutil
import sys
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import recheck as audit

FULL = ROOT / "target/checked"
SPECS = {s["name"]:s for s in tomllib.loads((ROOT/"proof/verification.toml").read_text())["check"]}


def reject(function, *args):
    try:
        function(*args)
    except ValueError:
        return 1
    raise AssertionError(f"altered {function.__name__} accepted")


def costs():
    lines = (FULL/"costCurrent.log").read_text().splitlines()
    audit.cost(lines,True)
    row, = audit.entries(lines,"WAKE_COST")
    n = reject(audit.cost,lines,False)
    n += reject(audit.cost,lines+["too many concurrent timer calls (250)"],True)
    for index,key,value in [(0,"before",0),(0,"minutes",True),(0,"mode","automatic"),
                            (0,"excess",1),(0,"idleLoss",1),(0,"quietPending",1),
                            (1,"minutes",359),(1,"drainedPending",1),
                            (2,"checkAfter","0"),(3,"checkAfter","123")]:
        copy_row = copy.deepcopy(row)
        copy_row["samples"][index][key] = value
        edited = ["WAKE_ROW "+json.dumps(s) for s in copy_row["samples"]]
        n += reject(audit.cost,edited+["WAKE_COST "+json.dumps(copy_row)],True)
    return n


def stages():
    path = FULL/"wakeKeep.json"
    original = audit.read(path)
    args = ROOT/"test/wake-keep.mjs","wakeKeep",audit.OLD
    audit.check_run(original,*args)
    n = 0
    for where,key,value in [
        (["stages",0],"verified",False),(["stages",0],"check","transfer resubmitted"),
        (["stages",0],"rejection","rejected"),(["stages",0,"candidate"],"sha256",""),
        (["stages",0,"preflight","candidate"],"wasm_sha256",""),
        (["baseline"],"sha256",""),(["scenario"],"sha256",""),(["pocketIc"],"sha256","")]:
        data = copy.deepcopy(original)
        cell = data
        for item in where:
            cell = cell[item]
        cell[key] = value
        n += reject(audit.check_run,data,*args)
    return n


def scenarios():
    n = 0
    with tempfile.TemporaryDirectory() as work:
        for name,tag,key,value in [
            ("wakeKeep","J19_WAKE_KEEP","payoutBlock","11"),
            ("wakeKeep","J19_WAKE_KEEP","net","11"),
            ("wakeAgain","J19_REBIND","elapsedNs","86000000000000"),
            ("wakeManual","J19_MANUAL","net",31),
            ("wakeManual","J19_MANUAL","quiet",25_000_000),
            ("wakeFresh","J19_WAKE","claims",8),
            ("wakeCancelDelay","J19_CANCEL","checks",1)]:
            file = Path(work)/(name+".json")
            shutil.copyfile(FULL/file.name,file)
            lines = (FULL/(name+".log")).read_text().splitlines()
            row, = audit.entries(lines,tag)
            original = tag+" "+json.dumps(row)
            row[key] = value
            log = file.with_suffix(".log")
            rest = [s for s in lines if not s.startswith(tag+" ")]
            log.write_text("\n".join(rest+[original]))
            audit.capture(file,name,SPECS[name])
            for replacement in [[],[original,original],[tag+" "+json.dumps(row)]]:
                log.write_text("\n".join(rest+replacement))
                n += reject(audit.capture,file,name,SPECS[name])
    return n


def models():
    folder = ROOT/"target/frozen"
    original = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    audit.proof(original,folder,True)
    n = 0
    for key in ["name","claims","command"]:
        changed = copy.deepcopy(original)
        row = next(s for s in changed["check"] if s["name"]=="wake")
        row[key] = "unknown" if key=="name" else ["altered"]
        n += reject(audit.proof,changed,folder,True)
    return n


if __name__ == "__main__":
    results = {fn.__name__:fn() for fn in (costs, stages, scenarios, models)}
    print(f"Rejected {sum(results.values())} altered records {results}")
