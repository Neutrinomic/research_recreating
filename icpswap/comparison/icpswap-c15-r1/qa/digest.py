"""Verify the installed local copy and its expanded print test before recording the handoff."""
from pathlib import Path
from hashlib import sha256
import json,os,re
os.chdir(Path(__file__).resolve().parents[1])
assert __debug__
def sha(f): return sha256(Path(f).read_bytes()).hexdigest()
def read(f): return json.loads(Path(f).read_text())
target='../../info/index.html'
value=sha(target)
assert value==sha('publish/index.html')
br=read('qa/browser.json')
tests=read('qa/controls.json')
assert value==br['sha']==tests['sha']
assert br['errors']==[] and len(br['sizes'])==6
assert tests['status']=='PASS'
pdf=Path('qa/print.txt').read_text()
for term in ('Gate and affected','Operations','Seven checks','Time to finish','Cost per completed','Reviewer verdicts','Path to production','C12 · Operations','6 of 22'):
    assert term in pdf
assert 'undefined' not in pdf and 'NaN' not in pdf
index=read('overview.json')
assert index['release']=='blocked'
data=dict(comparison=index['comparison'],localOnly=True,published=False,release=index['release'],open=index['open'],
          unknown=index['missing'],disagreements=index['dissent'],digest=value,previous=sha('backup/index.html'),
          controlsRejected=len(tests['rejected']),chromeWidths=br['sizes'],printContent='PASS',
          accounting=read('qa/accounting.json'),source=sha('source.sha256'),plan=sha('plan.json'))
Path('publish/validation.json').write_text(json.dumps(data,indent=2)+'\n')
for f in re.findall(r'\]\(([^)#]+)',Path('README.md').read_text()):
    assert Path(f).is_file(),f
files=[p for p in Path('.').rglob('*') if p.is_file() and p.suffix not in ['.png','.pdf'] and p.name!='print.txt' and str(p)!='SHA256SUMS']
Path('SHA256SUMS').write_text(''.join(f'{sha(f)}  {f}\n' for f in sorted(files)))
print('Checked',len(files),'artifacts and installed report',value)
