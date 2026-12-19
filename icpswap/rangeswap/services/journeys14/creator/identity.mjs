// The signed-in principal changes during the last decimal check. Later a
// different session must recover the registry's original-price return.
import assert from 'node:assert/strict';
import {creatorClient} from '../../creator/pricing/client.mjs';
import {adapter} from '../../registry/test/consent.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {bytes,client,digest,install,seed as setup} from '../../registry/test/wallet.mjs';
export {args} from '../../../test/chunked.mjs';

const poolHash = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const registryHash = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';

export async function seed(ctx) {
  const {pic,canisterId:registry,baseline,sender} = ctx;
  assert.equal(digest(baseline.wasm),registryHash);
  const image = await loadPool();
  assert.equal(digest(image.wasm),poolHash);
  const {alice,bob,b,bank,token,gov,govern,expires} = await setup(ctx);
  const pool = await install(ctx,image.wasm,image.arg);
  assert.equal(await client(pic,pool,image.wire,sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',image.hash),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);

  const consent = adapter(ctx), rows = new Map(), writes = [], discarded = [];
  const key = id => [registry.toText(),bob.toText(),id].join('/');
  let connected = bob, switchOwner = true, dropped;
  const connect = () => creatorClient({
    registry,registryWire:baseline.wire,owner:bob,manager:bank.id,poolHash,connected:()=>connected,
    now:async()=>BigInt(Math.floor(await pic.getTime()))*1000000n,feePpm:3000,quotePerBase:'1',
    base:{ledger:bank.id,decimals:8},quote:{ledger:token.id,decimals:8},
    ledger(id,actor) {
      assert.equal(actor.toText(),bob.toText());
      const peer = [bank,token].find(t=>t.id.toText()===id.toText()).as(actor);
      return {
        icrc1_fee:()=>peer.icrc1_fee(),
        async icrc1_decimals() {
          const value = await peer.icrc1_decimals();
          if (switchOwner && rows.has(key(2n))) connected = alice;
          return value;
        },
      };
    },
    journal:{
      read:async k=>structuredClone(rows.get(k)),
      async insert(k,v) {
        assert.equal(k,key(v.id));
        if (rows.has(k)) return false;
        rows.set(k,structuredClone(v));
        return true;
      },
      async discard(k,v) {
        assert.deepEqual(rows.get(k),v);
        discarded.push(v.id);
        rows.delete(k);
      },
    },
    registryCall(id,actor) {
      assert.deepEqual([id.toText(),actor.toText()],[registry.toText(),bob.toText()]);
      return async (method,...args)=>{
        if (baseline.wire[method].mode!=='query') writes.push([method,...args]);
        const reply = await b(method,...args);
        if (method==='return_code') {
          dropped = reply;
          throw Error('Simulated loss of the return reply after execution');
        }
        return reply;
      };
    },
  });
  const issue = {action:'issue',expires}, give = {action:'return',issuance:2n,expires};
  const draw = {action:'withdraw',gross:8n,expires};
  const height = async () => (await bank.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const before = await b('wallet'), start = await height();
  assert.deepEqual([before.high,before.available],[1n,8n]);
  const first = connect(), obsolete = await first.review(issue);
  await assert.rejects(first.confirm(obsolete),/Wallet changed/);
  assert.equal(connected,alice);
  assert.deepEqual([discarded,rows.size,writes,await b('wallet')],[[2n],0,[],before]);
  connected = bob;
  switchOwner = false;
  await assert.rejects(first.confirm(obsolete),/unmodified review/);

  const current = connect();
  const right = await current.confirm(await current.review(issue));
  assert.deepEqual([right.status,right.id,right.receipt.amount,right.wallet.available],['ready',2n,3n,5n]);
  const earlier = await current.review(give);
  const {operator} = await govern('metadata');
  assert.equal(await govern('set_policy',5n,false,false,operator),0);
  await assert.rejects(current.confirm(earlier),/Terms changed/);
  assert.deepEqual([discarded,rows.has(key(3n)),writes.length],[[2n,3n],false,1]);
  await assert.rejects(current.review({action:'create',issuance:2n,expires}),/Creation disabled/);
  const review = await current.review(give);
  const tx = ['return_code',3n,right.receipt.ticket,expires];
  assert.deepEqual([review.currentPrice,review.originalPrice,review.net],[5n,3n,3n]);
  const fields = await consent.fields(bob,tx);
  assert.deepEqual([fields.Account,fields['Passcode ticket'],fields['Original passcode price'],
    fields['Credit to your creation wallet']],[bob.toText(),String(review.link),'3 atoms','3 atoms']);
  const unknown = await current.confirm(review);
  assert.deepEqual([unknown.status,unknown.id,rows.has(key(3n)),dropped.state],['unknown',3n,true,2]);
  assert.deepEqual(consent.encode(writes.at(-1)),consent.encode(tx));

  const next = connect(), returned = await next.resume(3n);
  assert.deepEqual([returned.status,returned.receipt.link,returned.receipt.amount,returned.wallet.available,
    (await next.resume(2n)).status],['completed',right.receipt.ticket,3n,8n,'returned']);
  await assert.rejects(next.review(give),/missing or unavailable/);
  assert.deepEqual([await height(),await bank.balance(bob),await bank.balance(registry)],[start,0n,8n]);
  await bank.admin.set_fault(1);
  const refused = await next.confirm(await next.review(draw));
  assert.deepEqual([refused.status,refused.wallet.available,await height()],['refused',8n,start]);
  const paid = await next.confirm(await next.review(draw));
  assert.deepEqual([paid.status,paid.receipt.block,paid.wallet.available],['completed',start,0n]);
  assert.deepEqual(await connect().resume(5n),paid);
  assert.deepEqual([await height(),await bank.balance(bob),await bank.balance(registry)],[start+1n,6n,0n]);
  assert.deepEqual(writes.map(([method,id])=>[method,id]),
    [['issue',2n],['return_code',3n],['move_funds',4n],['move_funds',5n]]);
  assert.deepEqual(await b('pools',3,0n,32),[]);
  console.log('RETURN14',JSON.stringify({staleOwnerRejected:true,repriced:5,credit:3,
    recovered:3,restored:8,net:6,paidBlock:String(paid.receipt.block)}));
}
