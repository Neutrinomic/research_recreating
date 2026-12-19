"""Try inconsistent local reports in memory. Never modify retained receipts."""
from pathlib import Path
import runpy
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent
FOLDER=ROOT/"target/checked"
suite=runpy.run_path(str(ROOT/"recheck.py"))
verify=suite["verify"]
read=suite["read"]
verify(FOLDER)
count=0


def reject():
    global count
    try:
        verify(FOLDER)
    except ValueError:
        count+=1
        return
    raise AssertionError("Inconsistent report accepted")


for filename, keys, value in [
    ("report.json",("implementation",),"proved"),
    ("report.json",("skipped",),["keep"]),
    ("report.json",("checks",0,"command",1),"noop"),
    ("report.json",("checks",-1,"exitCode"),1),
    ("report.json",("inputs","client.mjs"),"edited"),
    ("good/summary.json",("results",1,"outcome"),"bounded"),
    ("queue/summary.json",("results",0,"queuedAtExit"),1),
    ("stale/summary.json",("counterexample","invariant"),"unrelated"),
    ("matrix.json",("assertionsPassed",),False),
    ("matrix.json",("pocketIc","sha256"),"unknown"),
    ("fresh.json",("installedWasmSha256",),"other"),
    ("fresh.json",("scenario","path"),"/tmp/other"),
    ("keep.json",("baseline","bytes"),0),
    ("keep.json",("stages",0,"verified"),False),
    ("keep.json",("stages",0,"preflight","status"),"wrong-pair"),
    ("keep.json",("stages",0,"preflight","candidate","wasm_sha256"),"other"),
]:
    def edited(p):
        data=read(p)
        if p==FOLDER/filename:
            obj=data
            for key in keys[:-1]:
                obj=obj[key]
            obj[keys[-1]]=value
        return data

    with patch.dict(verify.__globals__,read=edited):
        reject()

original=Path.read_text
for filename, before, after in [
    ("width.log", "10406", "9000"),
    ("matrix.log", '"commands":9', '"commands":8'),
    ("fresh.log","retired closed","retired"),
    ("keep.log","32786,32785,1","32786,32786,1"),
    ("keep.log","held unknown settled","held unknown"),
    ("native.log","116 passed","115 passed"),
    ("wallet.log","fail 0","fail 1"),
]:
    def altered(p,*args,**kwargs):
        raw=original(p,*args,**kwargs)
        return raw.replace(before,after) if p==FOLDER/filename else raw

    with patch.object(Path,"read_text",altered):
        reject()
print(f"Rejected {count} inconsistent reports and logs")
