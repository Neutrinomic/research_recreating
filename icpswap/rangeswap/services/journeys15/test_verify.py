"""Positive controls first. All edits below are in memory on a single observation."""
from copy import deepcopy
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import verify as v

rewrites = [
    ('delivery','"paused":[0,1,0]','"paused":[1,1,1]'),
    ('delivery','"confirmed":[1,0,1]','"confirmed":[1,0,2]'),
    ('delivery','"acknowledged":6','"acknowledged":5'),
    ('delivery','"catalogSaved":1','"catalogSaved":2'),
    ('delivery','"gross":11','"gross":9'),
    ('delivery','"net":9','"net":11'),
    ('delivery','"net":9','"net":2,"net":9'),
    ('market','11n 9n','11n 18n'),
    ('market','"localFixtures":false','"localFixtures":true'),
    ('trader','"uncertain":2995','"uncertain":0'),
    ('trader','"stalePageRejected":true','"stalePageRejected":1'),
    ('trader','"used":3015','"used":4000'),
    ('below','"available":2','"available":0'),
    ('equal','"reserved":0','"reserved":3'),
    ('above','"reserved":4','"reserved":0'),
    ('above','"refund":1','"refund":2'),
    ('handoff','"mode":1','"mode":0'),
    ('positions','"actual":"666201"','"actual":"661022"'),
    ('replacement','"automaticId":"4"','"automaticId":"5"'),
    ('identity','"credit":3','"credit":5'),
    ('returns','3n 4n net each 96n','4n 3n net each 96n'),
    ('owner','"archivedBlock":5','"archivedBlock":4'),
    ('owner','"replay":false','"replay":true'),
    ('owner','"reserved":198','"reserved":0'),
    ('owner','"certifiedLegs":9','"certifiedLegs":8'),
    ('manager','"results":[true,false,true]','"results":[true,true,true]'),
    ('route','"retries":0','"retries":1'),
    ('route','"pullCredit":100','"pullCredit":200'),
]


def run():
    wanted,texts = v.expected(),v.lines()
    count = 0

    def reject(name,change):
        folder = v.HERE/'run-5w_ubhss'/name
        report,log = v.read(folder/'report.json'),(folder/'cli.log').read_text()
        v.validate(name,report,log,folder,wanted,texts)
        changed = deepcopy(report)
        text = change(changed,log)
        v.require((v.c.fmt(changed),text)!=(v.c.fmt(report),log),name)
        try:
            v.validate(name,changed,text,folder,wanted,texts)
        except ValueError:
            return 1
        raise AssertionError(f'accepted altered case {name}')

    for name,before,after in rewrites:
        count += reject(name,lambda _,s:s.replace(before,after,1))
    for key,value in [('status','FAIL'),('assertionsPassed',1),('installedWasmSha256',v.C14['registry'])]:
        count += reject('manager', lambda r,s:r.update({key:value}) or s)
    for field in ('scenario','artifact','pocketIc'):
        count += reject('delivery', lambda r,s:r[field].update(sha256='0'*64) or s)
    count += reject('delivery', lambda _,s:'DELIVERY15 {}\n'+s)
    print(f'Rejected all {count} changed copies without editing the saved logs or reports.')


if __name__=='__main__':
    run()
