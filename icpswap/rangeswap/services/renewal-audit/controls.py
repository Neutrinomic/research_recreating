"""Refuse altered evidence even after recalculating the installed-report digest."""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
directory = Path(os.environ['RANGESWAP_RENEWAL_EVIDENCE']).resolve(strict=True)
cases = {
    'incomplete': 'unverified KEEP',
    'wrong-image': 'different installed images',
    'truncated': 'inconsistent record count',
    'missing-page': 'different archive inventory',
    'missing-namespace': 'different native projection',
    'changed-helper': 'different native or fixture source',
    'private-copy': 'incomplete replay report',
}
for case, expected in cases.items():
    with tempfile.TemporaryDirectory(dir=here/'target', prefix='control-') as name:
        work = Path(name)
        keep = json.loads((directory/'keep.json').read_text())
        run = json.loads((directory/'replay.json').read_text())
        stage = keep['stages'][0]
        if case == 'incomplete':
            stage['verified'] = False
        elif case == 'wrong-image':
            stage['preflight']['candidate']['wasm_sha256'] = '0'*64
        elif case == 'truncated':
            stage['check'] = stage['check'].replace(str(run['records']), '32842')
        elif case == 'missing-page':
            run['encryptedObjects'] -= 1
        elif case == 'missing-namespace':
            run['native'] = run['native'].replace('11 renewal requests', '10 renewal requests')
        elif case == 'changed-helper':
            run['inputs']['test/renewal/recovery.mjs'] = '0'*64
        elif case == 'private-copy':
            run['exchangeRemoved'] = False
        (work/'preflight.json').write_text(json.dumps(stage['preflight']))
        (work/'keep.json').write_text(json.dumps(keep))
        run['keep'] = hashlib.sha256((work/'keep.json').read_bytes()).hexdigest()
        (work/'replay.json').write_text(json.dumps(run))
        result = subprocess.run([sys.executable,'-I','-B',here/'attest.py'], cwd=here,
                                env=dict(os.environ, RANGESWAP_RENEWAL_EVIDENCE=name),
                                capture_output=True, text=True)
        if result.returncode == 0 or not result.stderr.strip().endswith('RuntimeError: '+expected):
            raise RuntimeError('missing refusal for '+case)
        print('Rejected', case)
