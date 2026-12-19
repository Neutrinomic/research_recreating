"""Negative samples for the J15/J16 comparison against the local releases."""
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from verify import installed, verify, accounting, require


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
            ("stage",'"gross":"14"','"gross":"12"'),
            ("stage",'"id":"1"','"id":"2"'),
            ("stage",'"checkpoints":[4,10]','"checkpoints":[5,10]'),
            ("stage",'"requests":7','"requests":8'),
            ("stage",'"approvals":1','"approvals":0'),
            ("pull",'"returned":"12"','"returned":"17"'),
            ("pull",'"reply":null','"reply":true'),
            ("pull",'"fee":"3"','"fee":"2"'),
            ("pull",'"updates":1','"updates":2'),
            ("pull",'"archives":0','"archives":1'),
            ("withdraw",'"block":"5"','"block":"4"'),
            ("withdraw",'"height":"13"','"height":"14"'),
            ("withdraw",'"net":"10"','"net":"10","net":"10"'),
            ("withdraw",'"wallet":"9960"','"wallet":"9970"'),
            ("shared",'"ticket":"2"','"ticket":"1"'),
            ("shared",'"treasury":"17"','"treasury":"18"'),
            ("shared",'"peerFree":"12"','"peerFree":"0"'),
            ("shared",'"creation":"8"','"creation":"7"'),
            ("shared",'"vault":"0"','"vault":"10"'),
        ]
        for name, old, new in cases:
            log, data = name+".log", name+".json"
            original = (folder/log).read_text()
            require(old in original,old)
            (scratch/log).write_text(original.replace(old,new,1))
            (scratch/data).write_bytes((folder/data).read_bytes())
            rejected(lambda: installed(scratch,name))
        for name in ("stage","pull","withdraw","shared"):
            log, data = name+".log", name+".json"
            (scratch/log).write_bytes((folder/log).read_bytes())
            for key in ("scenario","artifact","pocketIc"):
                report = json.loads((folder/data).read_bytes())
                report[key]["sha256"] = "0"*64
                (scratch/data).write_text(json.dumps(report))
                rejected(lambda: installed(scratch,name))
        original = (folder/"accounting.log").read_text()
        for bad in [original.replace("unsat","sat",1),original.replace("proof base","proof modified",1),
                    original[:original.index("control ")]]:
            path = scratch/"bad.log"
            path.write_text(bad)
            rejected(lambda: accounting(path))
    print("Rejected 34 inconsistent creator receipts, installations and arithmetic results.")


if __name__ == "__main__":
    controls(Path(sys.argv[1]))
