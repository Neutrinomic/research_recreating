"""Exercise the local report validator against in-memory altered copies."""
from copy import deepcopy
from pathlib import Path
import runpy, os, json, statistics, re
os.chdir(Path(__file__).resolve().parents[1])
assert __debug__
api=runpy.run_path('build.py')
read,save,merge,validate,rollup,triple=[api[k] for k in ('read','save','merge','validate','rollup','triple')]
o,d=read('overview.json'),read('detail.json')
validate(o,d)
html=Path('publish/index.html').read_text()
assert merge(html,o,d)==html
assert json.loads(html.split('id="cmp-data">',1)[1].split('</script>',1)[0])==dict(overview=o,detail=d)
passed=[]
def reject(label,f):
    try:f()
    except (AssertionError,ValueError,KeyError):passed.append(label)
    else:raise AssertionError(label)
def changed(label,update):
    h,b=deepcopy(o),deepcopy(d)
    update(h,b)
    reject(label,lambda:validate(h,b))
changed('swapped image',lambda h,b:b['images'].reverse())
changed('missing reviewer',lambda h,b:b['rows'][0]['reviews'].pop())
changed('contradictory time',lambda h,b:b['metrics']['wallet'][0]['p95'].update(value=0))
changed('changed balance',lambda h,b:b['metrics']['outcomes']['checkpoints']['A']['close']['values'].__setitem__(0,'0'))
changed('wrong evidence hash',lambda h,b:b['evidence'].update({'runs.jsonl':'0'*64}))
changed('wrong plan',lambda h,b:h.update(planDigest='a'*64))
changed('missing locator',lambda h,b:b['rows'][1]['evidence'].append('missing'))
changed('duplicate criterion',lambda h,b:b['rows'].append(b['rows'][0]))
changed('misreported weight',lambda h,b:b['rows'][1].update(weight=0))
changed('wrong median',lambda h,b:b['rows'][0].update(median=[1,1]))
changed('release cleared',lambda h,b:h.update(release='cleared'))
changed('gate failure with stale summary',lambda h,b:b['gates'][0].update(state='failed'))
for marker in [api['start'],api['end'],api['nav']]:
    reject('duplicate '+marker,lambda:merge(html+marker,o,d))
    reject('missing '+marker,lambda:merge(html.replace(marker,''),o,d))
reject('reversed markers',lambda:merge(html.replace(api['end'],'').replace(api['start'],api['end']+api['start']),o,d))
reject('duplicate JSON key',lambda:json.loads('{"id":1,"id":2}',object_pairs_hook=api['c']['distinct']))
assert api['status']([dict(state='pass'),dict(state='failed')])=='blocked'
assert api['status']([])=='blocked'
assert triple([(1,4),(1,3)]) is None
assert triple([(1,4),(1,3),(2,5)],disputed=True) is None
assert triple([(0,2),(0,1),(3,None)]) is None
assert triple([(0,2),(0,0),(3,2)])==[0,2]
r=rollup([dict(id='x',weight=60,median=triple([(3,4),(3,5),(4,4)])),dict(id='y',weight=40,median=None),dict(id='z',weight=2,median=[5,5],excluded=True)])
assert r['index']==[60,80] and r['coverage']==60
assert rollup([])['index'] is None
assert rollup([dict(id='x',weight=1,median=None)])['index'] is None
for i,key in enumerate('ab'):
    numerator=denominator=0
    for row in d['rows']:
        votes=[v[key] for v in row['reviews']]
        if None not in votes:
            numerator+=sorted(votes)[1]*row['weight']
            denominator+=row['weight']
    assert numerator*20/denominator==o['index'][i] and denominator==o['coverage']
sample='</script><img src=x onerror=alert(1)>'
assert sample==json.loads(api['encode'](sample)) and '<' not in api['encode'](sample)
assert not re.search(r'/(?:tmp|home|nix/store|srv)/',html.split(api['start'])[1].split(api['end'])[0])
result=dict(sha=api['sha']('publish/index.html'),rejected=passed,syntheticCoverage=r['coverage'],syntheticIndices=r['index'],idempotent=True,status='PASS')
save('qa/controls.json',result)
print('Passed merge and scoring controls, rejected',len(passed),'invalid copies.')
