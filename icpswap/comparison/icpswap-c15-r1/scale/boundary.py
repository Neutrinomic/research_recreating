"""Reproduce the ninth trade from the aborted v2 campaign. Excluded from all timings."""
import os,runpy,sys
from pathlib import Path
if __name__=='__main__':
    os.umask(0o077)
    d=Path(__file__).resolve().parent
    r=runpy.run_path(str(d/'run.py'))
    tag=sys.argv[1]
    r['require'](tag.isascii() and tag.isalnum(),'folder')
    out=d/('boundary-'+tag)
    out.mkdir()
    def pin():
        bundle=r['check']()
        for f in [d/'boundary.py',d/'boundary.mjs']:
            bundle['files'][str(f)]=r['md'](f)
        return bundle
    pins=pin()
    r['save'](out/'pins.json',pins)
    setup=r['COMPARE'].read_text().split('async function trade(ctx, f, wallet, left)')[0]
    accounts=(d/'workload.mjs').read_text().split('function directOracle(n)')[0]
    (out/'adapter.mjs').write_text(setup+accounts+(d/'boundary.mjs').read_text())
    r['execute'](out,0,1)
    r['require'](pin()==pins,'pin drift')
