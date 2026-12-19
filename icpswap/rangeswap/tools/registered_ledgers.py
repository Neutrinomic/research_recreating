"""Bind the reviewed local ICRC scenarios to an installed strict registry and empty C11 pool."""
from hashlib import sha256
from pathlib import Path


APP = Path(__file__).resolve().parents[1]
OUT = APP / "services/receipts/registered"
POOL = "688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0"
REG = "17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a"
PIN = "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739"
MANIFEST = "d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64"


def read(path, digest):
    data = (APP / path).read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"unreviewed {path}")
    return data.decode()


def prepare():
    read("target/candidate11/rangeswap.manifest.json", MANIFEST)
    read("target/reg11-strict/release/build/registry.manifest.json", PIN)
    original = read("services/receipts/build11/activated-official.mjs",
                    "359d4b6ac2dcd29a6a0e7044c9cc6f8a9c1888f9a99007dcfa31553e432ee771")
    receipts = read("services/receipts/build11/activated-receipts.mjs",
                    "8822784c3496f8b16312859ac0ffbdb78f46e822978117f2228c3c01209a1901")
    route = read("services/standard-review/scenario.mjs",
                 "e3f8ace7e370a5191def5c6c003759063d7945b484a630a810d449a5cb2c3f8b")
    imports = """import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {installPeer} from '../../fees/test/registry.mjs';
import {seed as setupRegistry, bytes, digest} from '../../registry/test/wallet.mjs';
"""
    # Keep ledger installation order fixed for the expected canonical pair.
    start = original.index("  const registry = named(")
    end = original.index("  const expires = await deadline(pic);", start)
    activation = """  const maker = as(lp);
  const b = await deploy(ctx, 1), a = await deploy(ctx, 0);
  assert.ok(a.id.toText() < b.id.toText());
  const dir=fileURLToPath(new URL('../../../target/reg11-strict/release/build/', import.meta.url));
  assert.equal(digest(await readFile(dir+'registry.manifest.json')), '@PIN@');
  const {id:registry, wire, hash} = await installPeer(ctx,'registry',dir);
  assert.equal(hash, '@REG@');
  const {gov, govern, a:creator, bank, alice:owner, expires:until} =
    await setupRegistry({...ctx,canisterId:registry,baseline:{wire}});
  assert.equal(new Set([alice,bob,lp,registry,pool,sender,a.id,b.id,owner,gov].map(x=>x.toText())).size,10);
  assert.equal(await call(baseline, 'authorize_registry', bytes(registry)), true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  const price = [0n, 1n << 32n, 0n];
  assert.equal(await outsider('activate_pool', 1n, bytes(lp), bytes(a.id), bytes(b.id), 2n, 3n,
    3000, 60, price), false);
  assert.equal(await govern('set_token',bytes(a.id),2n,true),0);
  assert.equal(await govern('set_token',bytes(b.id),3n,true),0);
  assert.equal(await govern('approve_hash',[...Buffer.from(baseline.wasmSha256,'hex')]),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  await bank.mint(owner,12n);
  await bank.approve(owner,10n);
  assert.equal((await creator('move_funds',6n,2,8n,2n,until)).state,2);
  const issued = await creator('issue',7n,bytes(a.id),bytes(b.id),3000,3n,until);
  assert.equal(issued.state,4);
  const submitted = await creator('create_pool',8n,issued.ticket,price,until);
  const current = (await creator('pool_by_creation',submitted.creation)).some;
  assert.equal(current.phase,3);
  assert.equal(Principal.fromUint8Array(current.id).toText(),pool.toText());
  assert.equal(Buffer.from(current.hash).toString('hex'),baseline.wasmSha256);
  assert.deepEqual(await creator('create_pool',8n,issued.ticket,price,until),submitted);
  assert.equal(await as(gov)('set_mode',0),true);
  console.log('REGISTERED_ICRC', JSON.stringify({pool:baseline.wasmSha256, registry:hash,
    creation:String(submitted.creation), priceLedger:bank.hash}));
""".replace("@PIN@", PIN).replace("@REG@", REG)
    route = (route.replace("562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1", POOL)
             .replace("2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1", REG)
             .replace("2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5", MANIFEST)
             .replace("target/candidate10/", "target/candidate11/")
             .replace("'../", "'../../").replace("'./review.mjs'", "'../../standard-review/review.mjs'"))
    return {"official.mjs": imports + original[:start] + activation + original[end:],
            "receipts.mjs": receipts.replace("'./activated-official.mjs'", "'./official.mjs'"),
            "route.mjs": route}


if __name__ == "__main__":
    (OUT / "target").mkdir(exist_ok=True, parents=True)
    for name, script in prepare().items():
        dest = OUT / name
        if not dest.exists():
            with dest.open("x") as stream:
                stream.write(script)
        if dest.read_text() != script:
            raise ValueError(f"existing {name} differs")
        print(sha256(dest.read_bytes()).hexdigest(), name)
