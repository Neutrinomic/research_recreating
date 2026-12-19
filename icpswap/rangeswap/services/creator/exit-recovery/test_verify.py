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
            ("protected",'"gross":"12"','"gross":"9"'),
            ("protected",'"sequence":1','"sequence":2'),
            ("protected",'"checkpoints":[4,10]','"checkpoints":[5,10]'),
            ("protected",'"updates":2','"updates":3'),
            ("protected",'"approvals":2','"approvals":1'),
            ("protected",'"returned":"12"','"returned":"17"'),
            ("protected",'"fee":"3"','"fee":"2"'),
            ("protected",'"archives":2','"archives":1'),
            ("protected",'"net":"9"','"net":"9","net":"9"'),
            ("protected",'"ordinaryRefusals":4','"ordinaryRefusals":3'),
            ("shared",'"net":"8"','"net":"9"'),
            ("shared",'"block":"11"','"block":"5"'),
            ("shared",'"ordinal":"19"','"ordinal":"18"'),
            ("shared",'"fee":"4"','"fee":"3"'),
            ("shared",'"vault":"0"','"vault":"12"'),
            ("shared",'"dispatches":1','"dispatches":2'),
            ("shared",'"block":"5"','"block":"4"'),
            ("shared",'"height":"11"','"height":"12"'),
            ("shared",'"ordinal":"18"','"ordinal":"17"'),
            ("shared",'"sequence":17','"sequence":18'),
            ("shared",'"wallet":"12960"','"wallet":"12969"'),
            ("shared",'"reply":null','"reply":true'),
            ("shared",'"vault":"12"','"vault":"0"'),
            ("shared",'"protectedRefusals":16','"protectedRefusals":15'),
            ("shared",'"immediate":"uncertain"','"immediate":"paid"'),
        ]
        for name, old, new in cases:
            log, data = name+".log", name+".json"
            original = (folder/log).read_text()
            require(old in original,old)
            (scratch/log).write_text(original.replace(old,new,1))
            (scratch/data).write_bytes((folder/data).read_bytes())
            rejected(lambda: installed(scratch,name))
        for name in ("protected","shared"):
            log, data = name+".log", name+".json"
            (scratch/log).write_bytes((folder/log).read_bytes())
            for key in ("scenario","artifact","pocketIc"):
                report = json.loads((folder/data).read_bytes())
                report[key]["sha256"] = "0"*64
                (scratch/data).write_text(json.dumps(report))
                rejected(lambda: installed(scratch,name))
        original = (folder/"accounting.log").read_text()
        for bad in [original.replace("unsat","sat",1),original.replace("proof available","proof modified",1),
                    original[:original.index("control ")]]:
            path = scratch/"bad.log"
            path.write_text(bad)
            rejected(lambda: accounting(path))
        log = (folder/"native.log").read_text()
        for bad in [log.replace("ℹ pass 36","ℹ pass 35"),log.replace("ℹ skipped 0","ℹ skipped 1"),
                    log.replace("✔ ","✔ substitute ",1)]:
            rejected(lambda: native(bad))
    print("Rejected 37 altered creator exit receipts, installations, arithmetic or test results.")


if __name__ == "__main__":
    controls(Path(sys.argv[1]))
