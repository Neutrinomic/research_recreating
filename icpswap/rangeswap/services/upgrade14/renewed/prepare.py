"""Materialize the registered V6 observer from sealed V5 sources. Offline."""
import hashlib
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
OLD = HERE.parent
OUT = HERE / 'target/client'
MODULES = ('images', 'local', 'plan', 'coordinator', 'lineage', 'connect', 'return-pin',
           'observe', 'paths', 'observe.test')


def checked(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'changed input {path}')
    return data


def once(text, before, after):
    if text.count(before) != 1:
        raise ValueError(f'unexpected anchor {before}')
    return text.replace(before, after)


def observe(text):
    text = once(text, "const key = (owner,id) => hex(owner)+'/'+id;", """
import {indexTransactions,key,ownerRenewals,protectedAttempts} from '../../lanes.mjs';
import {ownerFeed} from '../../feed.mjs';
import {normalizeHealth,normalizeOwner} from '../../room.mjs';""")
    # Replace the two definitions with the tested imports above.
    for start, end in [('// Every physical admission', 'async function ownerRows'),
                       ('// C14 adds the owner feed.', 'function splitTerms')]:
        text = text[:text.index(start)] + text[text.index(end):]
    changes = [
        ('assert.ok(row.sequence>sequence);', """assert.ok(row.sequence>sequence);
    if(!state.acknowledged) assert.equal(row.sequence,sequence+1,'pending prefix');"""),
        ('const {status,created}=operation;', """const {status,created}=operation;
      assert.notEqual(status.route,7,'renewal in ordinary request page');"""),
        ('context,indexed,positions,hasFeed)', 'context,{indexed,shared},positions,hasFeed)'),
        ('    assert.equal(info.request.next_request,balances.high+1n);\n', ''),
        ('    const idsOwned=positions.filter(p=>hex(p.owner)===hex(owner)).map(p=>p.id);\n', ''),
        ('    if(hasFeed) await ownerFeed', """    const idsOwned=positions.filter(p=>hex(p.owner)===hex(owner)).map(p=>p.id);
    const {renewals,capacities}=await ownerRenewals(read,context,owner,balances,idsOwned.length,
      rows,indexed,shared,matches);
    await normalizeOwner(read,context,balances,rows.length>0,info.request,protectedAttempts(rows,capacities));
    if(hasFeed) await ownerFeed"""),
        ('retired:false,balances},rows);','retired:false,balances},rows,renewals,same);'),
        ('balances,rows,staging});','balances,rows,staging,renewals,capacities});'),
        ('  health.totals=totals.map', """  normalizeHealth(health,records,modes);
  health.totals=totals.map"""),
        ('const context={identity,terms,limits:', 'const context={identity,terms,metadata,limits:'),
    ]
    for before, after in changes:
        text = once(text, before, after)
    return text


def project(name, text):
    # Keep untouched imports pointed at the sealed source, including the
    # fixture, journal and order inventory. All release objects must share
    # one images.mjs instance for the original provenance checks.
    def relocate(m):
        path = m.group(2)
        if path in {f'./{entry}.mjs' for entry in MODULES}:
            return m[0]
        return m.group(1) + '../../../' + path + "'"
    text = re.sub(r"(from '|new URL\(')(\.[^']+)'", relocate, text)
    text = re.sub(r'\bV5\b', 'V6', text)
    if name == 'images':
        text = once(text, 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf',
                    'd90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2')
        text = once(text, '4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1',
                    '151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a')
        text = once(text, 'reg14-strict/final/build', '../services/registry-v6/target/exact/build')
    if name == 'observe.test':
        # The independent capacity reading now catches this altered owner
        # balance before comparison against the aggregate reserves.
        text = once(text, '/owner reserves/', r'/renewal capacity\.available/')
    if name == 'observe':
        text = observe(text)
    return text


def main():
    checks = checked(OLD/'SHA256SUMS',
                     'd09e367feeba599284460fd1d98b6bddb2256aa093b6a30277388b5f23bfca1e')
    deps = checked(OLD/'dependencies.sha256',
                   '93f0ed92576e13843a8001f4c863863e5d9fa7cadd63d841171ed972f92d7e49')
    pins = {}
    for line in (checks + deps).decode().splitlines():
        sha, filename = line.split('  ', 1)
        checked(OLD/filename, sha)
        pins[filename] = sha
    staged = {}
    for module in MODULES:
        file = module + '.mjs'
        staged[file] = project(module, checked(OLD/file, pins[file]).decode())
    if OUT.resolve() != OUT:
        raise ValueError('unexpected staging path')
    OUT.mkdir(parents=True, exist_ok=True)
    for file, text in staged.items():
        dest = OUT/file
        if dest.is_symlink() or (dest.exists() and dest.stat().st_nlink != 1):
            raise ValueError('unexpected staging output')
        dest.write_text(text)
    print(f'Checked {len(pins)} inputs and staged {len(staged)} local modules.')


if __name__ == '__main__':
    main()
