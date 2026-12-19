"""Negative controls use disposable data, never mutate an attested receipt."""
import copy
from pathlib import Path
import tempfile
import unittest
from check import HERE, classification, check_receipt, load, sha

class Inventory(unittest.TestCase):
    def setUp(self):
        self.catalog=load(HERE/'upstream.json')
        self.file=HERE/'coverage.txt'

    def test_complete(self):
        rows=classification(self.catalog,self.file)
        self.assertEqual(len(rows),167)
        for name in self.catalog['groups']['index']:
            r=rows['index.'+name]
            self.assertEqual((r['status'],r['scenario']),('local','index'))
            self.assertIn('token_index',r['methods'])
        self.assertEqual(rows['root.list_sns_canisters']['status'],'partial')
        self.assertEqual(sum(r['status']=='missing' for k,r in rows.items() if k.startswith('proposal.')),14)
        self.assertEqual(rows['proposal.ManageSnsMetadata']['status'],'partial')
        self.assertEqual(rows['governance.get_metadata']['status'],'local')
        self.assertEqual(rows['governance.get_metadata']['scenario'],'metadata')
        for method,status in [('get_open_ticket','local'),('notify_payment_failure','partial'),('new_sale_ticket','partial')]:
            row=rows['swap.'+method]
            self.assertEqual(row['status'],status)
            self.assertEqual(row['scenario'],'tickets')
            self.assertIn(method,row['methods'])
        self.assertEqual(rows['proposal.ManageLedgerParameters']['status'],'missing')
        self.assertEqual(rows['command.MergeMaturity']['status'],'partial')
        self.assertEqual(rows['command.MergeMaturity']['scenario'],'merge')
        self.assertEqual(rows['configure.IncreaseDissolveDelay']['methods'],['increase_dissolve_delay'])
        self.assertEqual(rows['configure.IncreaseDissolveDelay']['scenario'],'relative')
        self.assertEqual(rows['command.ClaimOrRefresh']['scenario'],'top-up')
        self.assertEqual(rows['command.RegisterVote']['scenario'],'remainder')
        self.assertEqual(rows['command.RegisterVote']['status'],'partial')
        permissions=[r for k,r in rows.items() if k.startswith('permission.')]
        self.assertEqual(len(permissions),10)
        self.assertTrue(all(r['status']=='partial' and r['scenario'] in ('permissions','permission-payments') for r in permissions))
        self.assertIn('merge_maturity_as_delegate',rows['permission.MERGE_MATURITY']['methods'])
        for command in ('RemoveNeuronPermissions','AddNeuronPermissions'):
            self.assertEqual(rows['command.'+command]['scenario'],'permissions')

    def test_reject_duplicate_and_unmapped(self):
        with tempfile.TemporaryDirectory() as d:
            f=Path(d)/'rules'
            text=self.file.read_text()
            f.write_text(text+text.splitlines()[1]+'\n')
            with self.assertRaisesRegex(ValueError,'duplicate'): classification(self.catalog,f)
            f.write_text(text.replace('RegisterDappCanisters DeregisterDappCanisters','DeregisterDappCanisters'))
            with self.assertRaisesRegex(ValueError,'unmapped'): classification(self.catalog,f)

    def test_reject_unreviewed_addition(self):
        self.catalog['groups']['command']['Added']={}
        with self.assertRaisesRegex(ValueError,'scope'): classification(self.catalog,self.file)

    def test_reject_unrelated_receipts(self):
        program=HERE.parent/'civic'/'test'/'sns-queue-cap.mjs'
        data={'status':'PASS','assertionsPassed':True,'artifact':{'sha256':'expected'},
              'scenario':{'sha256':sha(program)},'installedWasmSha256':'image',
              'pocketIc':{'sha256':'server'}}
        m={'wasmSha256':'image'}
        self.assertEqual(check_receipt(data,m,'expected',program),'server')
        for field in ('scenario','artifact','status','assertionsPassed','installedWasmSha256'):
            row=copy.deepcopy(data)
            row[field]={'sha256':'stale'} if field in ('artifact','scenario') else 'wrong'
            with self.assertRaises(ValueError): check_receipt(row,m,'expected',program)

if __name__=='__main__': unittest.main()
