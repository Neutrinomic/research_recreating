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
        ('report.json','"skipped": []','"skipped": ["registered"]'),
        ('report.json','"exitCode": 1','"exitCode": 0'),
        ('native.log','ℹ pass 45','ℹ pass 44'),
        ('arithmetic.log','unsat','sat'),
        ('sources.log','10 C13','9 C13'),
        ('registered.json','"status": "PASS"','"status": "FAIL"'),
        ('registered.json','"assertionsPassed": true','"assertionsPassed": false'),
        ('registered.json',original['installed']['registered']['registry'],'0'*64),
        ('registered.log','RENEWED_PREFIX 32768','RENEWED_PREFIX 32767'),
        ('registered.log','RENEWED_OBSERVATION 5 source','RENEWED_OBSERVATION 5 destination'),
        ('registered.log','mode 2 paused true','mode 2 paused false'),
        ('registered.log','RENEWED_REGISTERED 10','RENEWED_REGISTERED 11'),
        ('registered.log','"transactions":[6,32785,32786]','"transactions":[6,32786,32785]'),
        ('registered.log','"observations":14','"observations":13'),
        ('registered.log','"registered":1','"registered":1,"registered":1'),
        ('registered.log','"blocks":["6",null]','"blocks":[null,"6"]'),
        ('registered.log','"renewed":"13"','"renewed":"14"'),
        ('registered.log','"high":"18446744073709551615"','"high":"1"'),
        ('registered.log','"pendingSync":32787','"pendingSync":0'),
        ('registered.log','"pendingPayments":0','"pendingPayments":1'),
        ('registered.log','"net":"98"','"net":"100"'),
        ('direct.log','"stage":"Skipped"','"stage":"Done"'),
        ('series.log','"attempts":1','"attempts":2'),
        ('linked.log','"error":null','"error":"unknown"'),
        ('single.log','"revision":16','"revision":17'),
        ('chain.log','"start":21','"start":20'),
        ('observe.json','"assertionsPassed": true','"assertionsPassed": false'),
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
