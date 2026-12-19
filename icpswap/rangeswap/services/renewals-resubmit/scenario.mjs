import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {pocket} from '../upgrades/pocket.mjs';
import {alice,named} from '../../test/rehearse.mjs';
import {renewalWallet} from '../renewals/client.mjs';
import {createHash} from 'node:crypto';
import {sameNumber} from './same-number.mjs';
export {args,seed} from '../../test/renewal/terminal.mjs';

export async function verify(ctx) {
  const {pic,current,canisterId,state:{ledgers,actors,saved}}=ctx;
  const query=(method,...args)=>ctx.callAs(alice,current,method,...args);
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const network=createHash('sha256').update(new Uint8Array(
    await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)))).digest('hex');
  const update=(method,arg)=>pic.updateCall({sender:alice,canisterId,method,arg});
  const actor={network,canisterId,principal:alice,wire:current.wire,query,sign:update,
    icrc21:arg=>update('icrc21_canister_call_consent_message',arg)};
  const island=pocket(ctx);
  assert.equal((await island.status(canisterId.toText())).digest,current.wasmSha256);
  assert.equal(await ctx.call(current,'set_mode',1),true);
  if(await island.dispatchPaused(canisterId.toText(),true))
    assert.ok(await island.pause(canisterId.toText(),false));
  const folder=mkdtempSync(fileURLToPath(new URL('./target/install-',import.meta.url)));
  let skew=0n;
  const opts={actor,owner:alice,path:join(folder,'owner.sqlite'),
    identity:{network:actor.network,pool:canisterId,registry:named('continued-factory'),
      creation:1n,ledgers:ledgers.map(l=>l.id)},
    now:async()=>await now()+skew,
    ledger:id=>actors[ledgers.findIndex(l=>l.id.toText()===id.toText())]};
  const send=actor.sign;
  const approve=()=>true;
  for(let i=0;i<2;i++) {
    const input=ledgers[i].id;
    const w=renewalWallet({...opts,create:i===0});
    const old=await w.review(input,await now()+30_000_000_000n);
    let held;
    actor.sign=async(method,bytes)=>{
      held=[method,bytes];
      throw Error('Transport lost before admission');
    };
    assert.equal((await w.sign(old,approve)).state,'uncertain');
    assert.equal((await w.inspect(input)).state,'missing');
    w.close();
    actor.sign=send;
    let r=sameNumber(opts,input);
    try {
      await assert.rejects(r.review(await now()+180_000_000_000n),/expire/);
      if(i===0) {
        await pic.advanceTime(31_000);
        await pic.tick(2);
      } else {
        // Even a fast client clock cannot authorize two physical payments.
        skew=31_000_000_000n;
      }
      const p=await r.review(await now()+180_000_000_000n);
      assert.deepEqual(p.prior,[old]);
      assert.equal(p.proposed.id,old.id);
      assert.notEqual(p.proposed.argumentHex,old.argumentHex);
      assert.ok((await r.consent(p)).includes('Number 1'));
      actor.sign=async(method,bytes)=>{
        assert.equal(Buffer.from(bytes).toString('hex'),p.proposed.argumentHex);
        if(i===1) {
          const wire=current.wire.renew_withdrawal;
          assert.equal(wire.decodeResponse(await send(...held)).reason,'accepted');
        }
        return send(method,bytes);
      };
      const result=await r.sign(p,shown=>{assert.deepEqual(shown,p);return true;});
      assert.equal(result.state,i===0?'admitted':'conflict');
      await assert.rejects(r.sign(p,approve),/Review/);
      r.close();
      r=sameNumber(opts,input);
      actor.sign=send;
      skew=0n;
      let row;
      for(let n=0;n<60;n++) {
        row=await r.inspect();
        if(row.state==='paid') break;
        await pic.tick(2);
      }
      assert.equal(row.state,'paid');
      assert.deepEqual(row.winner,i===0?p.proposed:old);
      assert.equal(row.versions,2);
      assert.equal((await ledgers[i].history()).log_length,3n);
      assert.equal(await ledgers[i].balance(alice),old.net);
      assert.equal((await query('renewal_capacity',i===0)).next,2n);
      assert.equal((await query('renewal_status',i===0,2n)).id,0n);
      await assert.rejects(r.review(await now()+180_000_000_000n),/Inspect/);
    } finally {r.close();}
  }
  const b=await query('balances');
  assert.deepEqual([b.high,b.available0,b.available1,b.reserved0,b.reserved1],[saved.book.high,0n,0n,0n,0n]);
  assert.deepEqual((await query('operation_page',b.high-16n,16)).rows,saved.history.rows);
  return 'Two lost submissions. Same-number fresh approval won on asset 0. Delayed original won on asset 1 despite a fast local clock. Each ledger paid once, both numbers stayed 1, ordinary MAX and the prior sixteen rows stayed intact.';
}
