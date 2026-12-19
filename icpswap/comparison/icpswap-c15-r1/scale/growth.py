"""Recheck the comparison and pair checkpoint changes within the very same pool."""
from pathlib import Path
import copy, json, runpy, sys

D=Path(__file__).resolve().parent
r=runpy.run_path(str(D/'summarize.py'))
require, read = r['require'],r['read']

def controls(raw):
    # Alter copies only. Each change must be rejected independently.
    for field in ('backlog','rate','completions','p95','netCycles'):
        o=copy.deepcopy(raw['results'][1]['result'][0])
        o[field]=int(o[field])+1
        try:r['recompute'](o)
        except ValueError:continue
        raise AssertionError('accepted alteration of '+field)
    state=copy.deepcopy(raw['results'][1]['state'])
    state['credit']['balance0']='0'
    try:r['state'](state,40)
    except ValueError:return
    raise AssertionError('accepted credit alteration')

def main(folder):
    r['main'](folder)
    dest=D if folder.name=='measure-b' else folder
    rows=[]
    for width in [1,4]:
        runs=[read(folder/f'width{width}-r{i}/data.json') for i in [1,2,3]]
        for x in runs:controls(x)
        for side in 'AB':
            def values(n,key):
                return [float(o[key]) for x in runs for rec in x['results'] if rec['from']==n
                        for o in rec['result'] if o['side']==side]
            row={'width':width,'side':side}
            for k in ['cyclesPer','rate','p50','p95']:
                a,b=values(8,k),values(104,k)
                require(len(a)==len(b)==3,'pairs')
                row[k]=r['paired'](a,b,k)
                row[k]['allPct']=[round((y-x)*100/x,3) for x,y in zip(a,b,strict=True)]
            rows.append(row)
    result={'summarySha256':r['sha'](dest/'summary.json'),
            'method':'Median of three within-pool changes from 8 to 104 prior trades, 32 completions per window. Delta is late minus early. Pct is the median of relative changes. Consistent requires one direction and magnitude >1% for cycles or >10% for host timing. The second window also has different fee history and price. No causal inference.',
            'negativeControls':'36 alterations rejected in memory, six per pair. Backlog, completion count, rate, p95, net cycles and final credit.',
            'rows':rows}
    target=dest/'growth.json'
    if target.exists():require(read(target)==result,'growth drift')
    else:
        with target.open('x') as out:
            json.dump(result,out,indent=2,allow_nan=False)
            out.write('\n')
    print('PASS paired checkpoint changes and controls',target)

if __name__=='__main__':
    tag=sys.argv[1]
    require(tag.startswith('measure-') and tag[len('measure-'):].isalnum(),'folder')
    main(D/tag)
