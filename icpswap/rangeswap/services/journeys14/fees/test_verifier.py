"""Mutation checks against private copies of local receipts, no canister calls."""
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
RECORDS = HERE / 'records'
VERIFIER = runpy.run_path(str(HERE/'verify.py'))


class LocalReceipts(unittest.TestCase):
    def test_independent_replay_controls(self):
        plan = VERIFIER['inputs']()
        validate = VERIFIER['verify']
        scratch = HERE / 'target'
        scratch.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            directory = Path(tmp) / 'records'
            shutil.copytree(RECORDS,directory)
            self.assertEqual(validate(directory,plan),VERIFIER['read'](HERE/'evidence.json'))
            # A replay directory has no pinned bundle digest. Its semantic checks
            # must still detect a mixed build or changed business consequence.
            for name,before,after in [
                ('settlement.json','"assertionsPassed": true','"assertionsPassed": false'),
                ('settlement.log','"governanceNet":"1177"','"governanceNet":"1178"'),
                ('repeat.log','"refunded":"3"','"refunded":"0"'),
                ('registry.log',VERIFIER['PEERS']['registry'],'0'*64),
                ('fresh128.log','"localFixtures":false','"localFixtures":true'),
                ('fresh128.log','"examined":256','"examined":255'),
                ('fresh128.log','"pages":[32,32,32,32,0]','"pages":[32,32,32,32]'),
                ('fresh128.log','"route":127','"route":126'),
                ('trace.log','"route_cursor",',''),
                ('race.log','"code":10','"code":0'),
                ('large.json','"verified": true','"verified": false'),
                ('ring.log','"pending":141','"pending":0'),
                ('reject.json','"stableUnchanged": true','"stableUnchanged": false'),
            ]:
                with self.subTest(case=name,field=before):
                    path = directory / name
                    original = path.read_text()
                    self.assertIn(before,original)
                    try:
                        path.write_text(original.replace(before,after,1))
                        with self.assertRaises(ValueError):
                            validate(directory,plan)
                    finally:
                        path.write_text(original)


if __name__ == '__main__':
    unittest.main()
