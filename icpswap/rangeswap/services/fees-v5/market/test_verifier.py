"""The offline semantic checker must catch altered local results without the archive digest."""
from pathlib import Path
import runpy
import shutil
import tempfile

HERE = Path(__file__).resolve().parent
proof = runpy.run_path(str(HERE/'verify.py'))
controls = proof['inputs']()
cases = [
    ('market.json','"assertionsPassed": true','"assertionsPassed": false'),
    ('market.log',proof['PINS']['catalog'][2],proof['FEES']['PINS']['catalog'][2]),
    ('market_repeat.log','11n 9n','11n 10n'),
    ('settlement.log','"governanceNet":"1177"','"governanceNet":"1178"'),
    ('repeat.log','"refunded":"3"','"refunded":"0"'),
    ('registry.log',proof['PINS']['registry'][2],'0'*64),
    ('fresh128.log','"localFixtures":false','"localFixtures":true'),
    ('fresh128.log','"examined":256','"examined":255'),
    ('fresh128.log','"pages":[32,32,32,32,0]','"pages":[32,32,32,32]'),
    ('fresh128.log','"route":127','"route":126'),
    ('trace.log','"route_cursor",',''),
    ('race.log','"code":10','"code":0'),
    ('large.json','"verified": true','"verified": false'),
    ('large.log',proof['WASM'],proof['PINS']['feesV4'][2]),
    ('ring.log','"pending":141','"pending":0'),
    ('reject.json','"stableUnchanged": true','"stableUnchanged": false'),
    ('payment_v4.json',proof['PINS']['feesV4'][1],proof['PINS']['feesV3'][1]),
    ('wait128.log','"retained":257','"retained":256'),
    ('wait128.log','"delay":1800','"delay":1799'),
    ('wait128.log','"secondAutomatic":259','"secondAutomatic":260'),
    ('wait128.log','"paidBefore":96','"paidBefore":192'),
    ('wait128.log','"commands":385','"commands":384'),
    ('wait128.log','"listed":126','"listed":128'),
    ('wake.log','"missedSeconds":610','"missedSeconds":61'),
    ('wake-keep.log','"payoutBlock":"10"','"payoutBlock":"9"'),
    ('wake-keep.log','"net":"9"','"net":"18"'),
    ('wake-cancel.log','"checks":2','"checks":1'),
    ('wake-manual.log','"block":"7"','"block":"6"'),
    ('wake-manual.log','"net":30','"net":60'),
    ('wait128.json','"verified": true','"verified": false'),
]

with tempfile.TemporaryDirectory(prefix='market-tests-',dir=HERE.parent/'target') as temp:
    directory = Path(temp)/'records'
    shutil.copytree(proof['RECORDS'],directory)
    proof['need'](proof['verify'](directory,controls)==proof['read'](HERE/'evidence.json'), 'control replay')
    for name,before,after in cases:
        path=directory/name
        text=path.read_text()
        proof['need'](before in text and before!=after,(name,before))
        path.write_text(text.replace(before,after,1))
        try:
            proof['verify'](directory,controls)
        except ValueError:
            pass
        else:
            raise RuntimeError(f'accepted altered {name} field {before}')
        finally:
            path.write_text(text)
print(f'Rejected all {len(cases)} altered copies of the local results.')
