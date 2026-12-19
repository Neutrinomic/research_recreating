"""Change disposable copies, including internally consistent journal checksums."""
import argparse
import json
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
import verify as v


def edit(data,key,value):
    names=key.split('.')
    for k in names[:-1]:
        data=data[int(k) if isinstance(data,list) else k]
    field=names[-1]
    if isinstance(data,list):
        field=int(field)
    v.require(json.dumps(data[field])!=json.dumps(value),'mutation must change '+key)
    data[field]=value


def test(output):
    checks=output/'checks'
    evidence=v.verify(output)
    records=[v.parse(l) for l in (checks/'replay.log').read_text().splitlines() if l.startswith('{')]
    cases={}
    it=iter(records)
    for name,cuts in v.run.CASES.items():
        cases[name]=[next(it) for _ in cuts]
    modified=[
        ('bare','receiver','xt7th-zt777-77777-aaaca-cai'),('credit','receiver','2vxsx-fae'),
        ('bare','views.0.users',0),('bare','views.0.holders',1),('bare','end.admissions',1),
        ('transfer','views.3.users',3),('transfer','views.1.holders',4),('transfer','views.6.version',15),
        ('credit','views.2.receiver.available0','0'),('credit','cuts.0.wasm',v.C15),
        ('credit','upgrade.registered',2),('credit','claims.0.amount0','22'),
        ('credit','claims.1.timestamp_ns','0'),('credit','claims.0.sequence',2),
        ('credit','checkpoints.0.custody.0.0','1'),('credit','wakes.2.label','resend'),
        ('credit','wakes.3.ms',10),('credit','wakes.0.cycles.0',-1),
        ('booking','views.0.receiver.high','0'),('booking','checkpoints.4.completed','1'),
        ('booking','commands.0.payout_block','14'),('booking','commands.0.pool_id','2'),
        ('booking','commands.0.paid','22'),('booking','commands.0.fee0','0'),
        ('unknown','recovery.receipts.4',True),('unknown','recovery.receipts.2',True),
        ('unknown','recovery.block','12'),('unknown','end.withdrawals.0.status.output.state',3),
        ('unknown','end.withdrawals.0.status.output.block.some','14'),
        ('unknown','end.withdrawals.0.status.settled',False),
        ('dust','checkpoints.4.available.0','0'),('dust','commands.0.code',0),
        ('dust','commands.2.amount','11'),('dust','end.users',4),
        ('dust','checkpoints.29.custody.1.1','14'),
        ('transfer','exit.refused',0),('transfer','exit.request','2'),
        ('transfer','exit.legs.0.block','15'),('transfer','exit.end.0.former','221926'),
        ('transfer','exit.end.1.holder','178079'),('transfer','exit.end.1.tip','8'),
        ('transfer','exit.legs.0.net','221928'),
        ('drift','upgrade.installed',1),('drift','upgrade.snapshots',0),('drift','upgrade.stage','Done')
    ]
    count=0
    with tempfile.TemporaryDirectory() as temp:
        folder=Path(temp)
        def reject(name,filename,key,value):
            nonlocal count
            def validate():
                v.installed(folder,name,iter(cases[name]))
            path=folder/name
            if not path.exists():
                shutil.copytree(checks/name,path)
                shutil.copyfile(checks/(name+'.log'),folder/(name+'.log'))
            validate()
            file=path/filename
            original=file.read_bytes()
            data=v.parse(original)
            edit(data,key,value)
            if filename.startswith('journal/'):
                data['checksum']=v.node_hash(data['batches'])
            file.write_text(json.dumps(data))
            try:
                validate()
            except ValueError:
                count+=1
            else:
                raise AssertionError(f'accepted {name} {key}')
            finally:
                file.write_bytes(original)

        for name,key,value in modified:
            reject(name,'result.json',key,value)
        for key,value in [('scenario.sha256','0'*64),('installedWasmSha256',v.C15),
                          ('assertionsPassed',1),('status','FAIL')]:
            reject('booking','run.json',key,value)
        for key,value in [('frozen.business','0'*64),('opened.access','0'*64),
                          ('events.5.stage','Skipped'),('backup.size','0')]:
            reject('credit','journal/batches.json','batches.0.tasks.0.'+key,value)
        reject('credit','journal/batches.json','batches.0.tasks.0.sentAt',14)
        reject('credit','journal/batches.json','batches.0.tasks.0.confirmed',13)
        reject('drift','journal/batches.json','batches.0.tasks.0.events.7.error','wrong ledger')
        reject('credit','before/anchor.json','revision',34)
    v.same(v.verify(output),evidence,'unchanged original')
    print(f'Rejected {count} altered copies. The original receipts are unchanged.')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    test(parser.parse_args().output.resolve())
