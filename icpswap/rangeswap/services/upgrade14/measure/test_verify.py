"""Exercise the local measurement checker on temporary altered copies."""
import json
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
from verify import ROOT, summarize


def run():
    expected=json.loads((ROOT/"evidence.json").read_text())
    with tempfile.TemporaryDirectory() as work:
        paths=[Path(work)/folder for folder in expected["trials"]]
        for path in paths:
            shutil.copytree(ROOT/path.name,path)
        if summarize(paths)!=expected:
            raise ValueError("unmodified measurement copy did not match")
        count=0
        def rejects(folders):
            nonlocal count
            try:
                changed=summarize(folders)
            except ValueError:
                count+=1
                return
            if changed==expected:
                raise ValueError("accepted unchanged measurement")
            count+=1

        rejects(paths[:2])
        rejects([paths[0],paths[0],paths[2]])
        # Malformed reports, mixed workloads, a missing service and even a
        # plausible one-cycle delta must fail the stored comparison.
        for filename,old,new in [
            ("connected.json",'"status": "PASS"','"status": "skipped"'),
            ("plain.json",'"assertionsPassed": true','"assertionsPassed": false'),
            ("returns.json",'"submitted": 435','"submitted": 0'),
            ("trades.log",'"variant":"trades"','"variant":"plain"'),
            ("connected.log",'"held":"100"','"held":"0"'),
            ("connected.log",'"admissions":20','"admissions":19'),
            ("returns.log",'"foreign":3132000','"missing":3132000'),
            ("plain.log",'"left":0','"left":true'),
            ("trades.log",'"positions":3','"positions":3,"positions":3'),
            ("returns.log",'"foreign":3132000','"foreign":3132001'),
        ]:
            file=paths[0]/filename
            original=file.read_text()
            if old not in original:
                raise ValueError("measurement control missing "+old)
            file.write_text(original.replace(old,new,1))
            rejects(paths)
            file.write_text(original)
        if summarize(paths)!=expected:
            raise ValueError("original measurements failed after controls")
        print(count,"altered measurements rejected or distinguishable from the saved evidence.")


if __name__=="__main__":
    run()
