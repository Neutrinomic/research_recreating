"""Verify the frozen scenario and add current receipt assertions. Print only."""
from hashlib import sha256
from pathlib import Path

APP=Path(__file__).resolve().parents[3]
SOURCE=APP/"test/wallet/registered13.mjs"


def scenario():
    original=SOURCE.read_bytes()
    if sha256(original).hexdigest()!="703112bc429d9931fe72aa09ab7eacb453d86ba783c68cd797452a581dd06da9":
        raise ValueError("review the original trader scenario again")
    text=original.decode()

    def change(old,new,count=1):
        nonlocal text
        if text.count(old)!=count:
            raise ValueError(old)
        text=text.replace(old,new)

    change("../../services/registry/test/","../../registry/test/",3)
    change("from '../rehearse.mjs'", "from '../../../test/rehearse.mjs'")
    change("from '../chunked.mjs'", "from '../../../test/chunked.mjs'")
    change("from './","from '../../../test/wallet/",3)
    change("export async function seed(ctx)", """import {readAll,fence} from '../../owner-activity/test/wallet.mjs';

export async function seed(ctx)""")
    change("c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4",
           "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf")
    change("../../target/candidate13/","../../../target/candidate14/")
    change("703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
           "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a")
    change("b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711",
           "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369")
    change("  const before = await admin", """  // Current owner activity must agree with the older wallet during uncertainty.
  const activity=(owner,query)=>({owner,pool,registry:ctx.canisterId,creation:created.creation,
    ledgers:[left.id,right.id],wire:image.wire,query});
  const feed=activity(trader,desk);
  const pending=await readAll(feed,true,1);
  assert.deepEqual(pending.first.assets.map(a=>[a.available,a.reserved]),[[985n,0n],[0n,2995n]]);
  assert.equal(pending.items.length,1);
  const held=pending.items[0];
  assert.deepEqual([held.id,held.settled,held.legs[0].guidance.method,held.legs[0].block],
    [3n,false,'reconcile_at',null]);
  assert.equal(held.legs[0].reserved,2995n);
  assert.equal(held.legs[0].ledger,right.id.toText());
  assert.deepEqual((await readAll(activity(maker,lp),true,1)).items,[]);
  await assert.rejects(readAll(activity(trader,lp),false,1));
  const invalidateOldPage=await fence(feed);
  const before = await admin""")
    change("  console.log('TRADER13'", """  await invalidateOldPage();
  const paid=await readAll(feed,false,1);
  assert.deepEqual(paid.items.map(row=>row.id),[3n,2n,1n]);
  assert.deepEqual((await readAll(feed,true,1)).items,[]);
  assert.deepEqual(paid.first.assets.map(a=>[a.available,a.reserved]),[[985n,0n],[0n,0n]]);
  const finished=paid.items[0];
  assert.deepEqual([finished.settled,finished.transaction,finished.legs[0].block,finished.legs[0].guidance,
    finished.legs[0].confirmedNet],[true,held.transaction,nextBlock,null,net]);
  assert.equal(await right.balance(trader,Uint8Array.from(sub)),net);
  console.log('OWNER14',JSON.stringify({entries:paid.items.length,transaction:finished.transaction,
    uncertain:Number(held.legs[0].reserved),before:pending.items.length,after:0,stalePageRejected:true}));
  console.log('TRADER14'""")
    return text


if __name__=="__main__":
    print(scenario(),end="")
