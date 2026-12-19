"""The local verifier must reject an incomplete or inconsistent rehearsal."""
from pathlib import Path
import argparse
import json
import shutil
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
from verify import verify, ROOT
from orders import results


def change(field, value):
    def edit(text):
        row=json.loads(text)
        ref=row
        for key in field[:-1]:
            ref=ref[key]
        ref[field[-1]]=value
        return json.dumps(row)
    return edit


def replace(before, after):
    def edit(text):
        if before not in text:
            raise RuntimeError("unchanged test input " + before)
        return text.replace(before,after,1)
    return edit


def check(output):
    expected=verify(output)
    cases=[
        ("report.json",change(["implementation"],"proved")),
        ("report.json",change(["qualified"],True)),
        ("report.json",change(["claims",0,"qualifiedEvidence"],["unreviewed"])),
        ("report.json",change(["inputs","local.mjs"],"f"*64)),
        ("report.json",change(["checks",0,"distinctStates"],1)),
        ("report.json",change(["checks",-1,"exitCode"],1)),
        ("report.json",change(["checks",-12,"command",1],"RANGESWAP_INTERRUPT=edit")),
        ("native.log",replace("ℹ pass 91","ℹ pass 90")),
        ("returns.json",change(["installedWasmSha256"],"0"*64)),
        ("return-drift.json",change(["assertionsPassed"],False)),
        ("returns.log",replace('"trust":"1"', '"trust":"2"')),
        ("returns.log",replace('"slots":[128,129', '"slots":[129,128')),
        ("returns.log",replace('"blocks":["4",null', '"blocks":["4","4"')),
        ("returns.log",replace('"pages":[1,0,0,0,2]', '"pages":[1,0,0,0,0]')),
        ("returns.log",replace('"held":["100","100","100","0"]', '"held":["100","100","0","0"]')),
        ("returns.log",replace('"staged":["3","21"', '"staged":["0","24"')),
        ("returns.log",replace('"returned":["97","0"', '"returned":["97","21"')),
        ("returns.log",replace('"block":"12"', '"block":"13"')),
        ("returns.log",replace('"open":[3,3,2,1,0]', '"open":[3,3,2,2,1]')),
        ("returns.log",replace('[3,4,3,4,3,3]', '[3,3,3,3,3,3]')),
        ("returns.log",replace('["6","12","4"]', '["6","13","4"]')),
        ("returns.log",replace('"3400","2996"', '"3400","2995"')),
        ("return-drift.log",replace('"changes":2', '"changes":0')),
        ("return-drift.log",replace('"installs":0', '"installs":1')),
        ("return-drift.log",replace('"snapshots":1', '"snapshots":0')),
        ("return-drift.log",replace('[2,"Ready",0]', '[2,"Done",1]')),
        ("return-drift.log",replace('"unknown":3', '"unknown":2')),
        ("connected.json",change(["installedWasmSha256"],"0"*64)),
        ("funded.json",change(["pocketIc","sha256"],"0"*64)),
        ("drift.json",change(["assertionsPassed"],False)),
        ("connected.log",replace('"registerCalls":1', '"registerCalls":2')),
        ("connected.log",replace('"pending":true', '"pending":false')),
        ("connected.log",replace('"received":"5"', '"received":"4"')),
        ("connected.log",replace('"imported":"3"', '"imported":"2"')),
        ("connected.log",replace('"saved":"10"', '"saved":"11"')),
        ("connected.log",replace('"output":["588","396"]', '"output":["396","588"]')),
        ("connected.log",replace('"held":["100","100","0"]', '"held":["100","0","0"]')),
        ("connected.log",replace('"privateAck":[0,0,0]', '"privateAck":[0,1,1]')),
        ("connected.log",replace('"orders":"2"', '"orders":2')),
        ("connected.log",replace('"net":"98"', '"net":"99"')),
        ("connected.log",replace('"block":"11"', '"block":"0"')),
        ("connected.log",replace('"end":10', '"end":10,"end":10')),
        ("funded.log",replace('"decision":3','"decision":2')),
        ("funded.log",replace('"payment":"7"','"payment":"6"')),
        ("funded.log",replace('"gross":"996"','"gross":"997"')),
        ("funded.log",replace('"held":"100"','"held":"0"')),
        ("funded.log",replace('"pending":[2,3,4,6,8]', '"pending":[2,3,4,5,8]')),
        ("funded.log",replace('"stale":"17"', '"stale":"35"')),
        ("drift.log",replace('"installs":0','"installs":1')),
        ("drift.log",replace('"saved":[1,2]', '"saved":[1,1]')),
        ("drift.log",replace('"snapshots":1','"snapshots":0')),
        ("drift.log",replace('[2,"Ready",0]','[2,"Installing",0]')),
        ("drift.log",replace('"copiedPeer"', '"missingPeer"')),
        ("direct.log",replace('"net":"98"', '"net":"99"')),
        ("direct.log",replace('"stage":"Skipped"', '"stage":"Done"')),
        ("series.log",replace('"revision":20','"revision":21')),
        ("linked.json",change(["installedWasmSha256"],"1"*64)),
        ("single.json",change(["scenario","sha256"],"0"*64)),
        ("chain.json",change(["pocketIc","sha256"],"0"*64)),
        ("empty-inventory.json",change(["assertionsPassed"],False)),
        ("orders-capacity.json",change(["installedWasmSha256"],"0"*64)),
        ("orders-before.json",change(["assertionsPassed"],False)),
        ("orders-controls.json",change(["status"],"skipped")),
        ("orders-bounce.json",change(["ticks","submitted"],0)),
        ("orders-dust.json",change(["artifact","sha256"],"0"*64)),
        ("orders-interior.json",change(["scenario","bytes"],0)),
        ("lost.log",replace('"registration",11','"registration",10')),
        ("edit.log",replace('"confirmed":0','"confirmed":1')),
        ("custody.log",replace('"possibleOpen":true','"possibleOpen":false')),
        ("stopped.log",replace('"Ready"','"Installing"')),
    ]
    with tempfile.TemporaryDirectory() as work:
        copy=Path(work)/"rehearsal"
        shutil.copytree(output,copy)
        if verify(copy)!=expected:
            raise ValueError("unmodified copy must pass")
        variants=set()
        for file,mutate in cases:
            path=copy/"checks"/file
            text=path.read_text()
            altered=mutate(text)
            if altered==text or (file,altered) in variants:
                raise ValueError("unchanged or duplicate control for "+file)
            variants.add((file,altered))
            path.write_text(altered)
            try:
                verify(copy)
            except ValueError:
                pass
            else:
                raise ValueError("accepted inconsistent "+file)
            path.write_text(text)
        if verify(copy)!=expected:
            raise ValueError("restored copy must pass")
    archive=json.loads((ROOT.parent/"registry14/pool/archive.json").read_bytes())
    extra=results.controls(output/"checks",archive)
    if extra<6:
        raise ValueError("missing order negative controls")
    print("Rejected",len(cases)+extra,"inconsistent copies. Original local observations still match.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    check(parser.parse_args().output)
