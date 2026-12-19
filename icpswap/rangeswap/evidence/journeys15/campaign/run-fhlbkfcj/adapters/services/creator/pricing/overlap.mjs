// Delay delivery of a real registry reply across a replacement wallet prompt.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {bytes, client, digest, install, seed as setup} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {creatorClient} from './client.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {pic, canisterId:registry, baseline, sender} = ctx;
  const {bank,token,gov,govern,bob,b,expires} = await setup(ctx);
  const image = await loadPool(fileURLToPath(new URL('../../../services/protocol-claims/target/exact/fresh/',import.meta.url)));
  const poolHash = digest(image.wasm);
  assert.equal(poolHash,'6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069');
  assert.equal(baseline.wasmSha256,'041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c');
  const pool = await install(ctx,image.wasm,image.arg);
  assert.equal(await client(pic,pool,image.wire,sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({sender,canisterId:pool,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',image.hash),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  const rows = new Map(), writes = [];
  const {operator} = await govern('metadata');
  const price = async amount => assert.equal(await govern('set_policy',amount,true,true,operator),0);
  let reprice, response, release;
  const connect = ()=>creatorClient({
    owner:bob, manager:bank.id, registry, registryWire:baseline.wire, poolHash, connected:()=>bob,
    now:async()=>BigInt(Math.floor(await pic.getTime()))*1000000n, feePpm:3000, quotePerBase:'1',
    base:{ledger:bank.id,decimals:8},quote:{ledger:token.id,decimals:8},
    ledger:(id,who)=>[bank,token].find(t=>t.id.toText()===id.toText()).as(who),
    journal:{
      read:async k=>structuredClone(rows.get(k)),
      async insert(k,v) {
        if (rows.has(k)) return false;
        rows.set(k,structuredClone(v));
        return true;
      },
      async discard(k,v) {
        assert.deepEqual(rows.get(k),v);
        rows.delete(k);
      },
    },
    registryCall:(id,who)=>{
      assert.equal(id.toText(),registry.toText());
      assert.equal(who.toText(),bob.toText());
      return async (method,...args)=>{
        if (baseline.wire[method].mode !== 'query') writes.push([method,args[0]]);
        if (method !== 'issue') return b(method,...args);
        if (reprice) await price(5n);
        const result = await b(method,...args);
        response.resolve(result);
        await release.promise;
        return result;
      };
    },
  });
  const wallet = connect();
  const issue = {action:'issue',expires};
  const exit = {action:'withdraw',gross:8n,expires};
  for (reprice of [true,false]) {
    response = Promise.withResolvers();
    release = Promise.withResolvers();
    const plan = await wallet.review(issue);
    assert.deepEqual([plan.id,plan.amount],[2n,3n]);
    const old = wallet.confirm(plan);
    const result = await Promise.race([response.promise,old.then(()=>assert.fail('premature reply'))]);
    assert.equal(rows.size,1);
    if (reprice) {
      assert.deepEqual([result.code,result.id,result.ticket,result.kind,result.state],[1,0n,0n,0,0]);
      await assert.rejects(wallet.review(exit),/unresolved/);
    } else {
      assert.deepEqual([result.code,result.id,result.kind,result.state],[0,2n,4,4]);
      await assert.rejects(wallet.review(exit),/Insufficient/);
    }
    release.resolve();
    await assert.rejects(old,/Wallet changed/);
    assert.equal(rows.size, reprice ? 0 : 1);
    if (reprice) {
      assert.equal((await wallet.review(exit)).id,2n);
      await price(3n);
    }
  }
  const recovered = connect();
  const right = await recovered.resume(2n);
  assert.deepEqual([right.status,right.wallet.available],['ready',5n]);
  const refund = await recovered.confirm(await recovered.review({action:'return',issuance:2n,expires}));
  assert.deepEqual([refund.status,refund.wallet.available],['completed',8n]);
  const paid = await recovered.confirm(await recovered.review(exit));
  assert.deepEqual([paid.status,paid.wallet.available],['completed',0n]);
  assert.equal(await bank.balance(bob),6n);
  assert.equal(await bank.balance(registry),0n);
  assert.deepEqual(writes,[['issue',2n],['issue',2n],['return_code',3n],['move_funds',4n]]);
  console.log('PROMPT15',JSON.stringify({poolHash,staleDeclineReleased:2,acceptedResumed:2,returned:3,net:6}));
}
