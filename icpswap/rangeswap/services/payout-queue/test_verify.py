"""Reject inconsistent copies of reviewed receipts without touching the originals."""
import argparse
from pathlib import Path
import shutil
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from verify import verify


def check(output):
    original = verify(output)
    cases = [
        ('report.json','"status": "checks-passed"','"status": "design-checked"'),
        ('report.json','"implementation": "unresolved"','"implementation": "proved"'),
        ('report.json','"skipped": []','"skipped": ["mixed"]'),
        ('report.json','"exitCode": 1','"exitCode": 0'),
        ('wallet.log','ℹ pass 40','ℹ pass 39'),
        ('mixed.json','"assertionsPassed": true','"assertionsPassed": false'),
        ('mixed.log','"held":["500","1000"]','"held":["1000","500"]'),
        ('mixed.log','"pages":22','"pages":21'),
        ('mixed.log','"stale":true','"stale":false'),
        ('mixed.log','"callerIsolation":true','"callerIsolation":false'),
        ('mixed.log','"disconnect":true','"disconnect":false'),
        ('mixed.log','"pageBudget":true','"pageBudget":false'),
        ('mixed.log','"retired":true','"retired":false'),
        ('mixed.log','"unknownBlock":"9"','"unknownBlock":"5"'),
        ('mixed.log','"ownerRows":46','"ownerRows":45'),
        ('plus.log','"items":2','"items":1'),
        ('plus.log','"reserved":[4,2995]','"reserved":[1,2993]'),
        ('plus.log','"pendingFunding":1','"pendingFunding":0'),
        ('plus.log','"stage":"wrongBlock"','"stage":"recovered"'),
        ('plus.log','"delta":1','"delta":0,"delta":1'),
        ('equal.log','"available":3','"available":0'),
        ('equal.log','"outputNet":2993','"outputNet":2995'),
        ('minus.log','"refund":0','"refund":1'),
        ('minus.log','"block":"7"','"block":"6"'),
        ('minus.json','"status": "PASS"','"status": "FAIL"'),
    ]
    with tempfile.TemporaryDirectory() as work:
        clone = Path(work)/'copy'
        shutil.copytree(output,clone)
        for file,before,after in cases:
            path = clone/'checks'/file
            text = path.read_text()
            if before not in text:
                raise ValueError(f'no test anchor for {file} {before}')
            path.write_text(text.replace(before,after,1))
            try:
                verify(clone)
            except ValueError:
                pass
            else:
                raise ValueError(f'accepted {file} {after}')
            path.write_text(text)
        if verify(clone)!=original:
            raise ValueError('copy differs after restoring receipts')
    print(f'Rejected {len(cases)} altered copies. The original evidence is unchanged.')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    check(parser.parse_args().output)
