"""Build a read-only offline walkthrough from an independently checked local batch."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import verify as v


LABELS=dict(unknown='Lost payment reply',transfer='LP ownership transfer',dust='Fee-sized credit',
            booking='Waiting for confirmation',credit='Two tokens due',bare='Empty account',drift='Changed receiver')


def story(name,r):
    checks={c['label']:c for c in r['checkpoints']}
    steps=[]
    def add(key,title,detail,version='C15',kind='normal',reserved=None):
        data=checks[key]
        steps.append(dict(title=title,detail=detail,version=version,kind=kind,
             available=data['available'],held=reserved or ['0','0'],
             wallet=[x[1] for x in data['custody']],completed=data['completed'],
             high=data['high'],active=data['active']))
    holder=name=='transfer'
    first=r['views'][0]
    early=name in ('unknown','booking')
    note='The receiver owns a pool account. Its first request number is still available.'
    if holder:
        note='The new LP owns position 1. Neither the new LP nor the fee receiver has submitted a pool request yet.'
    if name=='bare':
        note='Binding the receiver assigns one account even with no funds or requests. A read by an observer adds no account.'
    add('credit','Account allocated',note,'C14')
    if name=='drift':
        add('credit','Installation stopped',
            'Receiver management changed after the snapshot. The registry still points to C14. Keep the snapshot and review the change before any further action.',
            'C14','hold')
    else:
        if name=='unknown':
            x=r['recovery']
            add('scheduled-0-sent','Reply missing',
                f"The ledger shows a wallet payment of {int(x['amount'])-int(x['fee'])} atoms. The pool still reserves {x['amount']} until it can verify the exact transfer. Keep the reserve and do not send again.",
                'C14','hold',[x['amount'],'0'])
            add('scheduled-0-sent','Evidence accepted',
                f"Only block {x['block']} on token 0 matched the original request. The pool cleared the reserve. A repeated proof changed nothing. Receiver bookkeeping is still pending.",'C14')
        elif early:
            add('scheduled-0-sent','Ledger paid',
                'The ledger paid 20 after the fee. The receiver still has an open claim. The next step is to read the pool receipt.','C14')
        add('retained','Upgrade confirmed',
            'Both pool clients agree on account ownership and balances. Registry V7 records C15. The receiver may resume.' if not early else
            'The pool upgraded after the payment. Receiver command 1 is still waiting for its receipt, with 20 already in the wallet.')
        if name=='dust':
            add('scheduled-0-kept','Credit retained',
                'A two-atom withdrawal would spend the entire amount on its fee. The pool keeps both atoms available. The receiver completes a command without a payment.','C15','hold')
            add('combined','Income added',
                'A later collection adds 11 and 10. Token 0 now has 13 available, including both atoms held over from the first collection.')
        cycle='combined' if name=='dust' else 'scheduled'
        if name!='bare':
            commands=[c for c in r['commands'] if c['code']==0]
            for i,c in enumerate(commands):
                if not early or i:
                    add(f'{cycle}-{i}-sent',f'Token {i} paid',
                        f"Pool request {c['pool_id']} used {c['amount']} atoms. The receiver wallet gained {c['paid']} after the {c['fee'+str(i)]}-atom fee. Command {c['id']} still awaits confirmation.")
                add(f'{cycle}-{i}-booked',f'Token {i} confirmed',
                    f"Command {c['id']} recorded token {i} ledger block {c['payout_block']}. The wallet balance stayed unchanged.")
        add('unchanged','Repeat checked','A forced repeat checked both sides. With nothing due, it created no pool request and no ledger payment.','C15','done')
        if holder:
            left,right=r['exit']['legs']
            add('unchanged','New LP withdrew',
                f"The former owner’s close was refused. The new LP used request 1 through the earlier client and received {int(left['net']):,} and {int(right['net']):,} atoms. Retrying through C15 left both wallets unchanged.",'C15','done')
    return dict(name=LABELS[name],users=first['users'],callers=first['holders'],steps=steps)


def render(out):
    evidence=v.verify(out)
    scenes={}
    for name in LABELS:
        path=out/'checks'/name/'result.json'
        data=path.read_bytes()
        v.require(hashlib.sha256(data).hexdigest()==evidence['installed'][name]['result'],'unchanged case')
        scenes[name]=story(name,v.parse(data))
    text=json.dumps(scenes,separators=(',',':'),ensure_ascii=False).replace('<','\\u003c')
    template=(v.ROOT/'viewer.html.in').read_text()
    v.require(template.count('RECEIPT_DATA')==1,'one data block')
    return template.replace('RECEIPT_DATA',text)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    print(render(parser.parse_args().output.resolve()),end='')
