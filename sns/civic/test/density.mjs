// Local profiling build only. Exercise a maximum-size page through the frozen
// pre-compaction generated client and compare it with the current codec.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {encodeAwaitCanisterCallRequest} from '@dfinity/pic/dist/pocket-ic-client-types.js';
import * as original from './client-original/civic.wire.ts';
import {setup, DAY} from './harness.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const count=10_000, voters=128, edges=64;
  const {buyers, call, config, pic, advance}=await setup(ctx,{count, profile:true});
  const run=(who,method,...args)=>call('governance',buyers[who-1],method,...args);
  const read=(...args)=>run(1,...args);
  const canisterId=config.governance;
  const first=(await read('history_capacity',1)).some;
  let rounds=0;
  for(let target=1; target<=voters; target++) {
    const tickets=new Set();
    for(let i=0;i<edges;i++) {
      const sender=buyers[count-1-(target-1)*edges-i];
      const m=original.follow;
      const response=await pic.client.submitCall({canisterId,sender,method:m.methodName,
        payload:m.encodeRequest([BigInt(target)])});
      tickets.add(encodeAwaitCanisterCallRequest(response));
    }
    assert.equal(tickets.size,edges);
    for(let j=0;j<20 && tickets.size;j++) {
      await pic.tick(); rounds++;
      for(const messageId of tickets) {
        const response=await pic.client.ingressStatus({messageId});
        if (!response) continue;
        const decoded=original.follow.decodeResponse(new Uint8Array(response.body));
        assert.ok('ok' in decoded,decoded.err);
        tickets.delete(messageId);
      }
    }
    assert.equal(tickets.size,0);
  }
  const neurons=await read('neurons',0n,128);
  assert.equal(neurons.length,128);
  for(const n of neurons) {
    assert.equal(n.followers.length,64);
    assert.deepEqual([...n.followers].map(Number).sort((a,b)=>b-a),
      Array.from({length:64},(_,i)=>count-64*(Number(n.id)-1)-i));
  }
  const motion={tag:'Motion',value:null};
  const id=await run(128,'propose','Cross-page follower test',motion);
  await run(10_000,'follow',0n);
  assert.deepEqual(await read('ballots',id,0n,128),[]);
  let cursor=0n;
  for(let row=0; row<79; row++) cursor=await read('continue_roll',id,cursor);
  assert.equal(cursor,10_000n);
  await read('vote',id,false);
  const beforeDuplicate=(await read('history_capacity',1)).some;
  await assert.rejects(run(10_000,'vote',id,true),/already voted/);
  assert.deepEqual((await read('history_capacity',1)).some,beforeDuplicate);
  const m=original.ballots;
  const rawPage=async (poll,after)=>new Uint8Array(await pic.queryCall({
    canisterId,sender:buyers[0],method:m.methodName,arg:m.encodeRequest([poll,BigInt(after),128])}));
  const firstPage=await rawPage(id,0);
  let num=0, copied=0, yes=0n, no=0n, total=0n;
  for(let cursor=0;cursor<count;cursor+=128) {
    const raw=await rawPage(id,cursor);
    const rows=m.decodeResponse(raw);
    assert.deepEqual(rows,ctx.baseline.wire.ballots.decodeResponse(raw));
    assert.equal(rows.length,Math.min(128,count-cursor));
    for(const seat of rows) {
      num++;
      assert.equal(seat.id,BigInt(num));
      assert.deepEqual(Uint8Array.from(seat.owner),buyers[num-1].toUint8Array());
      const target=num<=count-voters*edges?0:1+Math.floor((count-num)/edges);
      assert.equal(seat.follow,BigInt(target));
      assert.deepEqual(seat.followers,num<=128?neurons[num-1].followers:[]);
      const choice=target||num;
      assert.equal(seat.vote,choice===1?2:choice===128?1:0);
      assert.equal(seat.copied,!!target&&!!seat.vote);
      if(seat.copied) copied++;
      if(seat.vote===1) yes+=seat.power;
      if(seat.vote===2) no+=seat.power;
      total+=seat.power;
    }
  }
  assert.equal(num,count); assert.equal(copied,128);
  const p=(await read('proposal',id)).some;
  assert.equal(p.yes,yes); assert.equal(p.no,no); assert.equal(p.total,total);
  const next=await run(2,'propose','Subsequent roll',motion);
  cursor=0n;
  for(let row=0;row<79;row++) cursor=await read('continue_roll',next,cursor);
  assert.equal(m.decodeResponse(await rawPage(next,0))[0].followers.length,63);
  await advance(7n*DAY);
  for(const poll of [id,next]) assert.equal(await read('finalize',poll),'Rejected');
  assert.deepEqual(await rawPage(id,0),firstPage);
  const end=(await read('history_capacity',1)).some;
  assert.equal(end.reserved,0n);
  assert.equal(end.written-first.written,8192n+2n*81n+2n);
  const result={wasm:ctx.baseline.wasmSha256,count,num,copied,
    recordDelta:Number(end.written-first.written),maxPageBytes:firstPage.length,rounds,
    oldestPageSha256:createHash('sha256').update(firstPage).digest('hex')};
  await writeFile(join(process.env.CIVIC_PROFILE_DIR, 'density-summary.json'),
    JSON.stringify(result,null,2));
  console.log(result);
}
