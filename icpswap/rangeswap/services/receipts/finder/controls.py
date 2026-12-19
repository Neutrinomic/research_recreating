"""Alter a private copy of each sample and require rejection by the offline verifier."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from verify import installed, verify, require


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
            ("returns", '"before":"12992"', '"before":"12993"'),
            ("returns", '"updates":1', '"updates":2'),
            ("returns", '"reply":null', '"reply":true'),
            ("returns", '"reserved0":"198"', '"reserved0":"0"'),
            ("returns", '"checkpoints":[3,10]', '"checkpoints":[3,9]'),
            ("returns", 'reconcile_mistransfer_at', 'reconcile_staged_return_at'),
            ("renewal", "RENEWAL_READY 32776", "RENEWAL_READY 32775"),
            ("renewal", '"confirmedNet":"3997"', '"confirmedNet":"4000"'),
            ("renewal", '"approvals":2', '"approvals":1'),
            ("renewal", '"ledgerLength":11', '"ledgerLength":12'),
            ("renewal", '"block":"5"', '"block":"4"'),
            ("renewal", '"state":"paid"', '"state":"sent"'),
        ]
        for name, old, new in cases:
            log, data = name+".log", name+".json"
            original = (folder/log).read_text()
            require(old in original,old)
            (scratch/log).write_text(original.replace(old,new,1))
            (scratch/data).write_bytes((folder/data).read_bytes())
            rejected(lambda: installed(scratch,name))
        for name in ("returns","renewal"):
            log, data = name+".log", name+".json"
            (scratch/log).write_bytes((folder/log).read_bytes())
            for key in ("scenario","artifact","pocketIc"):
                report = json.loads((folder/data).read_bytes())
                report[key]["sha256"] = "0"*64
                (scratch/data).write_text(json.dumps(report))
                rejected(lambda: installed(scratch,name))
    print("Rejected 18 inconsistent local ledger, wallet or installation results.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    controls(parser.parse_args().output)
