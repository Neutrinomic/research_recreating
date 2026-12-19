"""Exercise the first ticket-only refund when ordinary Funds slots run out."""
from pathlib import Path
import json,os,shutil,sys
import reserved

CASES=('ticketroom',)
LIMITS={
    Path('src/audit/mod.rs'):(
        b'pub(crate) const SWAP_FUNDS_SLOTS: u64 = 6 * crate::types::MAX_NEURONS + 2;',
        b'pub(crate) const SWAP_FUNDS_SLOTS: u64 = MAX_RECORDS - 4;'),
    Path('src/swap/tickets.rs'):(
        b'pub(super) const MAX_TICKETS: u64 = 2 * MAX_NEURONS;',
        b'pub(super) const MAX_TICKETS: u64 = 2;')
}

def audit(out, ordinary, server):
    n=reserved.audit(out,ordinary,server,CASES,LIMITS)
    prefix='Protected ticket refunds '
    row,=[json.loads(line[len(prefix):]) for line in (out/'ticketroom/session.log').read_text().splitlines() if line.startswith(prefix)]
    reserved.require(row=={phase:dict(protected=2,ordinary=1,held=0,winners=buyers)
        for phase,buyers in [('committed',3),('aborted',1)]}, 'ticket refund outcomes')
    return n

if __name__=='__main__':
    cli, manifest, directory=sys.argv[1:]
    out=Path(directory).resolve()
    reserved.run(shutil.which(cli) or cli,out,CASES,LIMITS)
    audit(out,json.loads(Path(manifest).read_bytes())['wasmSha256'],reserved.digest(Path(os.environ['POCKET_IC_BIN'])))
    print('Four protected and two ordinary refunds completed at the Funds limit.')
