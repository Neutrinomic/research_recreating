// Independent extension. Only a fresh owner request may spend staged
// balances left by the two decoded refusals in the first cohort.
import {Assert} from 'node:assert';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {deadline} from '../../../test/rehearse.mjs';
import {releases,V5} from '../images.mjs';
import {selection} from '../local.mjs';
import {coordinator} from '../coordinator.mjs';
import {prepareReturns} from '../return-scene.mjs';
import {returnBlocks} from '../return-blocks.mjs';
export {args} from '../fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});

export async function seed(ctx) {
  const images=await releases();
  const {f,t,host,entries,tokens}=await prepareReturns(ctx,images);
  const dir=mkdtempSync(join(tmpdir(),'rangeswap-new-return-'));
  const {pic}=ctx;
  let approval;
  const service=coordinator(dir,host,()=>approval);
  try {
    approval=await service.review('new-return',selection(f,images.source));
    await service.admit('new-return');
    const result=await service.run('new-return');
    assert.equal(result.tasks[0].stage,'Done',JSON.stringify(result));
    assert.equal(result.confirmed,1);
    assert.deepEqual(await host.backups(t.id.toText()),[]);
  } finally { rmSync(dir,{recursive:true,force:true}); }

  const clients=[images.source,images.destination].map(image=>
    client(pic,t.id,image.wire,t.trader));
  const lp=client(pic,t.id,images.destination.wire,t.lp);
  const staging=Uint8Array.from(await clients[0]('staging_subaccount'));
  const tips=()=>Promise.all(tokens.map(async l=>(await l.admin.icrc3_get_blocks([])).log_length));
  const vault=()=>Promise.all(tokens.map(l=>l.balance(t.id)));
  const initial=await tips(), balances=await vault();
  assert.deepEqual(initial,[6n,12n,4n]);
  assert.deepEqual(balances,[3000n,3500n,2996n]);
  const proofs=[];
  for(const [asset,token] of t.ledgers.entries()) {
    const ledger=bytes(token.id), original=entries[asset*2+1];
    const act=(desk,id,gross,fee,expires)=>desk('return_staged',ledger,id,gross,fee,expires);
    const replay=desk=>act(desk,1n,original.gross,original.fee,original.expires);
    for(const desk of clients) assert.deepEqual(await replay(desk),original.status);
    assert.equal(original.status.state,4);
    assert.equal(await token.balance(t.id,staging),21n);
    const desk=clients[asset];
    const check=await desk('staged_return_balance',ledger);
    assert.deepEqual(check,{code:0,balance:21n,fee:token.fee});
    const expires=await deadline(pic);
    const sign=(who,fee=check.fee)=>act(who,2n,check.balance,fee,expires);
    assert.equal((await sign(desk,check.fee+1n)).code,5,'stale fee');
    assert.deepEqual(await replay(desk),original.status);
    assert.equal((await tips())[asset],initial[asset]);
    // The LP's unreadable result cannot be replaced by the same ID 2.
    assert.equal((await sign(lp)).code,7);
    const paid=await sign(desk);
    assert.deepEqual(paid,{code:0,id:2n,state:3,gross:21n,fee:token.fee,expires,block:{some:initial[asset]}});
    for(const reader of clients) {
      assert.deepEqual(await sign(reader),paid);
      assert.equal((await replay(reader)).code,6);
      assert.deepEqual(await reader('staged_return_status',ledger),paid);
    }
    const log=await token.admin.icrc3_get_blocks([{start:0n,length:100n}]);
    assert.deepEqual([log.archived_blocks,log.log_length,BigInt(log.blocks.length)],
      [[],initial[asset]+1n,initial[asset]+1n]);
    const blocks=log.blocks.map(({id,block},i)=>{assert.equal(id,BigInt(i));return block;});
    const [proof]=returnBlocks([{slot:original.slot,owner:bytes(t.trader),ledger,status:paid,sent_at:null}],
      ledger,bytes(t.id),blocks,new Set());
    // Read the memo independently of the enrolled physical slot.
    const tx=Object.fromEntries(Object.fromEntries(blocks.at(-1).Map).tx.Map);
    const memo=Buffer.from(tx.memo.Blob);
    assert.deepEqual([memo.toString('ascii',0,8),memo.readBigUInt64BE(8),memo.readBigUInt64BE(16)],
      ['rsxback1',129n+2n*BigInt(asset),2n]);
    const net=21n-token.fee;
    assert.equal(await token.balance(t.trader),net);
    assert.equal(await token.balance(t.id,staging),0n);
    assert.deepEqual(await lp('staged_return_status',ledger),entries[2*asset].status);
    proofs.push({...proof,net});
  }
  assert.equal(await t.ledgers[0].balance(t.id,Uint8Array.from(await lp('staging_subaccount'))),3n);
  assert.deepEqual(await clients[1]('operation',t.hold.id),t.pending);
  assert.deepEqual(await clients[1]('balances'),t.credit);
  assert.deepEqual(await lp('mistransfer_status',bytes(tokens[2].id)),entries[4].status);
  assert.deepEqual(await vault(),balances);
  const final=await tips();
  assert.deepEqual(final,[7n,13n,4n]);
  console.log('UPGRADE14_NEW_RETURN '+JSON.stringify({registry:V5,source:images.source.wasmSha256,
    destination:images.destination.wasmSha256,original:'1',fresh:'2',initial,final,proofs,
    vault:balances,held:t.credit.reserved1,dust:'3'},(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Verified two fresh pair returns after KEEP, exact slots in the ledger and no extra debit on replay.';
}
