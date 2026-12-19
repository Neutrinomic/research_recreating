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
        ('report.json', '"status": "checks-passed"', '"status": "design-checked"'),
        ('report.json', '"implementation": "unresolved"', '"implementation": "proved"'),
        ('report.json', '"skipped": []', '"skipped": ["linked"]'),
        ('report.json', '"exitCode": 1', '"exitCode": 0'),
        ('reader.log', 'ℹ pass 12', 'ℹ pass 11'),
        ('native.log', '120 passed', '119 passed'),
        ('native.log', '779 bytes', '179 bytes'),
        ('arithmetic.log', '"proof": 20', '"proof": 19'),
        ('keep/run.json', '"assertionsPassed": true', '"assertionsPassed": false'),
        ('keep/claims.json', '"gross": "7"', '"gross": "6"'),
        ('keep/claims.json', '"block": "6"', '"block": "7"'),
        ('keep/claims.json', '"net": "4"', '"net": "7"'),
        ('linked/claims.json', '"restoredRegistry": true', '"restoredRegistry": false'),
        ('linked/claims.json', '"intermediate": "b01', '"intermediate": "b02'),
        ('gap/claims.json', '"unindexed_records": "257"', '"unindexed_records": "0"'),
        ('gap/claims.json', '"complete": false', '"complete": true'),
        ('edge/claims.json', '"high": 4', '"high": 2'),
        ('fresh/claims.json', '"firstPage": 16', '"firstPage": 15'),
        ('fresh/claims.json', '"newHigh": 18', '"newHigh": 17'),
        ('fresh/claims.json', '"calls": 18', '"calls": 17'),
        ('fresh/claims.json', '"stage": "empty"', '"stage": "collected"'),
        ('fresh/claims.json', '"creation": "10"', '"creation":"9","creation": "10"'),
        ('fresh/claims.json', '"bytes": 278', '"bytes": 222'),
        ('rollback/claims.json', '"rejectedDowngrade": true', '"rejectedDowngrade": false'),
        ('gap/claims.json', '"label": "reopened"', '"label": "restored"'),
        ('gap/closing/anchor.json', '"claims":4', '"claims":3'),
        ('replay.log', '"sequence": 1', '"sequence": 0'),
        ('replay.log', '"amount0": "11"', '"amount0": "12"'),
        ('replay.log', '"refused": [', '"missing": ['),
        ('replay.log', 'restore_tests::', 'rejected::'),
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
