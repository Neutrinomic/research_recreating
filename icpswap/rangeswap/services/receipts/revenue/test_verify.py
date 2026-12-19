"""Reject inconsistent economic, installation, accounting and local test receipts."""
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from verify import installed, verify, accounting, require, native


def rejected(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("altered receipt was accepted")


def controls(output):
    verify(output)
    folder = output / "checks"
    with tempfile.TemporaryDirectory() as work:
        scratch = Path(work)
        cases = [
            ("checkpoint",'"gross":"60"','"gross":"61"'),
            ("checkpoint",'"id":"1"','"id":"2"'),
            ("checkpoint",'"tips":[4,14]','"tips":[5,14]'),
            ("checkpoint",'"updates":1','"updates":2'),
            ("checkpoint",'"approvals":1','"approvals":0'),
            ("checkpoint",'"refunded":"12"','"refunded":"60"'),
            ("checkpoint",'"fee":"3"','"fee":"2"'),
            ("checkpoint",'"archives":2','"archives":1'),
            ("checkpoint",'"net":"57"','"net":"57","net":"57"'),
            ("checkpoint",'"block":"15"','"block":"5"'),
            ("checkpoint",'"receiver":"0"','"receiver":"57"'),
            ("checkpoint",'"free":"28"','"free":"16"'),
            ("checkpoint",'"reconcile_surplus"','"confirm_transfer"'),
            ("genesis",'"confirm_transfer"','"reconcile_surplus"'),
            ("genesis",'"gross":"57"','"gross":"60"'),
            ("genesis",'"net":"54"','"net":"57"'),
            ("genesis",'"block":"5"','"block":"15"'),
            ("genesis",'"height":"21"','"height":"22"'),
            ("genesis",'"supply":"12942"','"supply":"12888"'),
            ("genesis",'"wallet":"12860"','"wallet":"12861"'),
            ("genesis",'"reply":null','"reply":true'),
            ("genesis",'"vault":"28"','"vault":"27"'),
            ("genesis",'"governance":"54"','"governance":"0"'),
            ("genesis",'"paid":"60"','"paid":"57"'),
            ("genesis",'"tips":[null,20]','"tips":[14,20]'),
        ]
        for name, old, new in cases:
            log, data = name+".log", name+".json"
            original = (folder/log).read_text()
            require(old in original,old)
            (scratch/log).write_text(original.replace(old,new,1))
            (scratch/data).write_bytes((folder/data).read_bytes())
            rejected(lambda: installed(scratch,name))
        for name in ("checkpoint","genesis"):
            log, data = name+".log", name+".json"
            (scratch/log).write_bytes((folder/log).read_bytes())
            for key in ("scenario","artifact","pocketIc"):
                report = json.loads((folder/data).read_bytes())
                report[key]["sha256"] = "0"*64
                (scratch/data).write_text(json.dumps(report))
                rejected(lambda: installed(scratch,name))
        original = (folder/"accounting.log").read_text()
        for bad in [original.replace("unsat","sat",1),original.replace("proof unchanged","proof modified",1),
                    original[:original.index("control ")]]:
            path = scratch/"bad.log"
            path.write_text(bad)
            rejected(lambda: accounting(path))
        log = (folder/"native.log").read_text()
        for bad in [log.replace("ℹ pass 22","ℹ pass 21"),log.replace("ℹ skipped 0","ℹ skipped 1"),
                    log.replace("✔ ","✔ substitute ",1)]:
            rejected(lambda: native(bad))
    print("Rejected 37 altered revenue receipts, installations, arithmetic or test results.")


if __name__ == "__main__":
    controls(Path(sys.argv[1]))
