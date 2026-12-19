"""Stage the V7 observer from the reviewed local V6 maintenance client."""
import hashlib
from pathlib import Path
import re
import os

ROOT = Path(__file__).resolve().parent
OLD = ROOT.parent/'upgrade14/renewed'
CLAIMS = ROOT.parent/'protocol-claims'
OUT = ROOT/'target/client'
PIN = 'ab8134382a83c981fb718e675e0b2bac1b6a22191e69cb129f0f1546de7fbf72'
FIXTURE = '56e840b07c1330b57f37181f105f403aaa34d865c0798244bb94cc95e80e0fcb'


def check(path, expected):
    data = path.read_bytes()
    if path.resolve() != path or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'changed input {path}')
    return data.decode()


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'unexpected anchor {old}')
    return text.replace(old, new)


def client(name, source):
    def path(match):
        spec = match[1]
        if spec == './images.mjs':
            return "from '../../images.mjs'"
        if spec == '../../room.mjs':
            return "from './room.mjs'"
        if not spec.startswith('../'):
            return match[0]
        real = (OLD/'target/client'/spec).resolve()
        return "from '" + os.path.relpath(real, OUT) + "'"
    text = re.sub(r"from '([^']+)'", path, source).replace('V6','V7')
    if name == 'plan':
        text = once(text, "assert.ok(['direct','single','linked','series','chain'].includes(path));",
                    "assert.equal(path,'direct');")
        text = once(text, 'source.version, 13', 'source.version, 14')
        text = once(text, 'destination.version, 14', 'destination.version, 15')
        text = once(text, 'version >= 13', 'version >= pkg.source.version')
        text = once(text, 'version === 14', 'version === pkg.destination.version')
        if text.count('version === 13') != 2:
            raise ValueError('baseline selector')
        text = text.replace('version === 13', 'version === pkg.source.version')
    if name == 'coordinator':
        text = once(text, 'target.version>=14', 'target.version>=plan.package.destination.version')
        text = once(text, "external.delivery", "external.delivery || external.desk")
        text = once(text, "ledger or connected service changed while stopped", "ledger or receiver changed while stopped")
    if name == 'observe':
        text = "import {allocation,verifyAccounts} from '../../owners.mjs';\n" + text
        for a,b in [
            ('fee hold required','resolve the pending withdrawal before maintenance'),
            ('positions,hasFeed)', 'positions,hasFeed,isAllocated)'),
            ('protectedAttempts(rows,capacities));', 'protectedAttempts(rows,capacities),isAllocated(owner));'),
            ("assert.equal(accounts.filter(a=>a.rows.length).length,health.users,'incomplete account coverage');",
             'verifyAccounts({accounts,health,isAllocated});'),
            ('  const {access,accounts,grants}=await ownersView',
             '''  const isAllocated=allocation({people,terms,positions:lp.positions,rows:receipts.rows,open:receipts.open});
  const {access,accounts,grants}=await ownersView'''),
            ('lp.positions,!!wire.owner_activity);', 'lp.positions,!!wire.owner_activity,isAllocated);')
        ]:
            text = once(text,a,b)
    return text


def room(text):
    # The independent population check now happens in verifyAccounts.
    for a,b in [
        ('Math.min(USERS,health.admissions)', 'USERS'),
        ('known,request,attempts)', 'known,request,attempts,allocated=known)'),
        ("assert.ok(!known || users > 0,'missing owner account');",
         """assert.equal(typeof allocated,'boolean');
  assert.ok(!known || allocated,'request without account');
  assert.ok(!allocated || users > 0,'missing owner account');"""),
        ('const eligible = known ?', 'const eligible = allocated ?')
    ]:
        text = once(text,a,b)
    return text


def fixture():
    # Keep LP rounding and trader/vault assertions from the C15 tests.
    text = check(CLAIMS/'fixture.mjs', FIXTURE)
    text = re.sub(r"from '(\.\.[^']+)'",lambda m: "from '"+os.path.relpath((CLAIMS/m[1]).resolve(),OUT)+"'",text)
    for a,b in [
        ("export async function setup(ctx, images, reviewedRegistry = V6)",
         "export async function setup(ctx, images, reviewedRegistry, receiver, bare=false)"),
        ("[lp, trader, receiver, trigger] = ['lp','trader','receiver','trigger']",
         "[lp, trader, trigger] = ['lp','trader','trigger']"),
        ("  const fees = await terms(m);\n  for (const [i, t]", "  if (bare) return m;\n  const fees = await terms(m);\n  for (const [i, t]"),
        ('async function earn(m, wire, sides)', 'async function earn(m, wire, sides, input0)'),
        ('zero ? 20000n : 18000n', 'zero ? input0 : 18000n'),
        ('retire = false, observe', 'retire = false, input0 = 20000n, observe'),
        ('await earn(m, wire, sides);','await earn(m, wire, sides, input0);')
    ]:
        text = once(text,a,b)
    return text


def outputs():
    entries = {item[66:]:item[:64] for item in check(OLD/'SHA256SUMS',PIN).splitlines()}
    read = lambda k: check(OLD/k,entries[k])
    files = {'fixture.mjs':fixture(),'room.mjs':room(read('room.mjs')),'room.test.mjs':read('room.test.mjs')}
    for name in ['connect','return-pin','observe','local','plan','coordinator']:
        file = name+'.mjs'
        files[file] = client(name,read('target/client/'+file))
    for f in ['lanes.mjs','feed.mjs']:
        read(f)
    return files


def main():
    if OUT.resolve()!=OUT:
        raise ValueError('unexpected client directory')
    OUT.mkdir(exist_ok=True,parents=True)
    for name,data in outputs().items():
        file=OUT/name
        if file.is_symlink() or (file.exists() and file.stat().st_nlink!=1):
            raise ValueError(file)
        file.write_text(data)
    print('Staged V7 maintenance client from the reviewed V6 observer and C15 market fixture.')


if __name__ == '__main__':
    main()
