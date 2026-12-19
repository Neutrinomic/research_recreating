"""Rehash altered report copies. Every faulty case still has to fail in the expected check."""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
source = Path(os.environ['RANGESWAP_TRANSACTION_EVIDENCE']).resolve(strict=True)
cases = {
    'fresh-image':'different fresh installation',
    'keep-image':'different KEEP images',
    'unchecked':'unverified KEEP',
    'cutoff':'different migration coverage',
    'missing-page':'different replay coverage',
    'missing-price':'different replay coverage',
    'missing-fault':'missing native control',
    'changed-helper':'different native or fixture source',
    'private-copy':'incomplete replay report',
}
for case,expected in cases.items():
    with tempfile.TemporaryDirectory(dir=here/'target', prefix='control-') as name:
        work = Path(name)
        fresh,keep,run = [json.loads((source/(f+'.json')).read_text()) for f in ('fresh','keep','replay')]
        stage = keep['stages'][0]
        if case == 'fresh-image':
            fresh['installedWasmSha256'] = '0'*64
        elif case == 'keep-image':
            stage['preflight']['candidate']['wasm_sha256'] = '0'*64
        elif case == 'unchecked':
            stage['verified'] = False
        elif case == 'cutoff':
            stage['check'] = stage['check'].replace('104 cutoff','103 cutoff')
        elif case == 'missing-page':
            run['cases']['fresh']['pages'] -= 1
        elif case == 'missing-price':
            run['cases']['keep']['recovered'] -= 1
        elif case == 'missing-fault':
            run['refused'].pop()
        elif case == 'changed-helper':
            run['inputs']['test/transactions/matrix-flow.mjs'] = '0'*64
        elif case == 'private-copy':
            run['exchangeRemoved'] = False
        for key,data in [('preflight',stage['preflight']),('fresh',fresh),('keep',keep)]:
            file = work/(key+'.json')
            file.write_text(json.dumps(data))
            run['reports'][file.name] = hashlib.sha256(file.read_bytes()).hexdigest()
        (work/'replay.json').write_text(json.dumps(run))
        result = subprocess.run([sys.executable,'-I','-B',here/'attest.py'],cwd=here,
                                env=dict(os.environ,RANGESWAP_TRANSACTION_EVIDENCE=name),
                                capture_output=True,text=True)
        if result.returncode == 0 or not result.stderr.strip().endswith('RuntimeError: '+expected):
            raise RuntimeError('missing refusal for '+case)
        print('Rejected',case)
