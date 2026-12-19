"""Exercise the local evidence reader on changed in-memory test records."""
import runpy
from pathlib import Path
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
reader=runpy.run_path(str(HERE/"verify.py"))["main"]
env=reader.__globals__
read=env["read"]
expected=reader()


def reject(relpath, edit):
    target=(HERE/relpath).resolve()
    seen=False

    def substitute(path):
        nonlocal seen
        data=read(path)
        if path==target:
            seen=True
            edit(data)
        return data

    with patch.dict(env,read=substitute):
        try:
            reader()
        except ValueError:
            if seen:
                return
            raise
        raise AssertionError(f"accepted altered evidence {relpath}")


def change(keys,value):
    def edit(data):
        for key in keys[:-1]:
            data=data[key]
        data[keys[-1]]=value
    return edit


cases=[
    ("target/checked/report.json",["checks",0,"distinctStates"],0),
    ("target/checked/report.json",["checks",1,"status"],"bounded"),
    ("target/checked/report.json",["implementation"],"verified"),
    ("target/strict/registry.json",["scenario","sha256"],""),
    ("target/strict/registry.json",["assertionsPassed"],False),
    ("target/strict/installed.json",["installedWasmSha256"],env["FRESH"]),
    ("target/strict/reactor.json",["stages",0,"preflight","status"],"incompatible"),
    ("target/strict/reactor.json",["stages",0,"verified"],False),
    ("target/strict/reactor.json",["ticks","asynchronous"],100),
    ("managed/result.json",["after","replayPaid"],True),
    ("pressure/target/run.MK1YoVUi/verified.json",["points",0,"heap"],"0"),
    ("roster/test/evidence.json",["observed","blocked"],[]),
    ("round/target/current/report.json",["stages",0,"candidate","sha256"],""),
    ("wallet/evidence.json",["installed","observed","onlyQueries"],1),
    ("sync/test/evidence.json",["observed","pending"],[]),
    ("profile/target/run.ykxkbPKF/measured.json",["v2-64","metrics","ingest","cycles"],0),
]
for source,keys,altered in cases:
    reject(source,change(keys,altered))
if reader()!=expected:
    raise AssertionError("positive controls no longer match")
print(f"Rejected {len(cases)} altered records. Original observations still match.")
