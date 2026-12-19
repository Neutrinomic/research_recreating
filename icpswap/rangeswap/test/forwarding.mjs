// Measure a caller that drains every indexed fill through Reactor. The
// non-forwarding control retains the same fill records on the pool.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {intent, setup, install, waitFor, named} from './rehearse.mjs';
export {args} from './chunked.mjs';

const WIDTH = 4, WARM = 64, N = 32;
const at = (data, p) => [...data].sort((a,b)=>a-b)[Math.ceil(p*data.length)-1];
async function cycles({pic, sender}, canisterId) {
  const reply=await pic.updateCall({sender,method:'canister_status',
    canisterId:Principal.managementCanister(),targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  return IDL.decode([IDL.Record({cycles:IDL.Nat})],reply)[0].cycles;
}
async function exercise(ctx,on,fresh) {
  const f=await setup(ctx,{fresh});
  const {admin, as, canisterId:pool, token0, token1, expires, pic}=f;
  const {baseline,sender}=ctx;
  let peer, receiver;
  if (on) {
    peer = await install(ctx,baseline.wasm,baseline.constructor.encode([null]));
    receiver = (name,...args) => {
      const m = baseline.wire[name], q={sender,canisterId:peer,method:m.methodName,arg:m.encodeRequest(args)};
      return (m.mode==='query'?pic.queryCall(q):pic.updateCall(q)).then(r=>m.decodeResponse(r));
    };
    assert.equal(await admin('configure_activity', peer.toUint8Array(), false),true);
    assert.equal(await receiver('configure_activity',pool.toUint8Array(),true),true);
  }
  const traders=[];
  for(let i=0;i<WIDTH;i++) {
    const owner=named('forward-owner-'+i), call=as(owner);
    const wallet={owner,call,id:0,expected:[2000n,2000n]};
    for(const t of [token0,token1]){
      await t.mint(owner,2000n+2n*t.fee);
      await t.approve(owner,2000n+t.fee);
      assert.equal(await call('submit',intent(++wallet.id,4,2000n,{expires,zero_for_one:t===token0})),0);
      assert.equal((await waitFor(pic,call,wallet.id)).funding.state,4);
    }
    traders.push(wallet);
  }
  const vault=[2996n,2996n], records=[], fillTimes=[], drainTimes=[];
  let confirmed=0n;
  const submit=baseline.wire.submit;
  async function wave(step, collect) {
    const left=step%2===0;
    const start=performance.now(), tickets=[];
    for(const t of traders){
      const req=intent(++t.id,0,100n,{expires,zero_for_one:left});
      tickets.push(await pic.client.submitCall({canisterId:pool, sender:t.owner,
        method:submit.methodName,payload:submit.encodeRequest([req])}));
    }
    for(const ticket of tickets)
      assert.equal(submit.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body)),0);
    if(collect) fillTimes.push(performance.now()-start);
    const gross=[];
    for(const t of traders) {
      const op=await t.call('operation',BigInt(t.id));
      assert.deepEqual([op.decision,op.used,op.settled],[2,100n,true]);
      assert.ok(op.fee === 1n || op.fee === 2n); // Rounding is per price step.
      const input=Number(!left);
      t.expected[input]-=100n;
      t.expected[1-input]+=op.gross;
      vault[input]+=100n;
      vault[1-input]-=op.gross;
      gross.push([op.gross,op.fee]);
    }
    records.push(gross.sort(([a,b],[c,d])=>Number(a-c || b-d)));
    if(!on) return;
    const begin=performance.now();
    for(let i=0;i<WIDTH;i++){
      assert.equal(await admin('flush_activity'),true);
      ++confirmed;
      for(let j=0;j<64;j++){
        await pic.tick(3);
        const s=await admin('activity_status');
        if(s.confirmed===confirmed && !s.pending) break;
        assert.ok(j<63,'Reactor receipt deadline');
      }
    }
    if(collect) drainTimes.push(performance.now()-begin);
  }
  for(let i=0;i<WARM/WIDTH;i++) await wave(i,false);
  await pic.tick(12);
  const start=[await cycles(ctx,pool),on?await cycles(ctx,peer):0n];
  for(let i=WARM/WIDTH;i<(WARM+N)/WIDTH;i++) await wave(i,true);
  await pic.tick(12);
  const end=[await cycles(ctx,pool),on?await cycles(ctx,peer):0n];
  const status=await admin('activity_status');
  assert.deepEqual([status.count,status.confirmed,status.pending],[BigInt(WARM+N),confirmed,false]);
  if(on){
    assert.equal((await receiver('activity_status')).count,confirmed);
    for(let i=1n;i<=confirmed;i++)
      assert.deepEqual(await admin('activity_record',i),await receiver('activity_record',i));
  }
  const metadata=await admin('metadata');
  assert.deepEqual([metadata.inventory0,metadata.inventory1],vault);
  const physical=vault.map((v,i)=>traders.reduce((sum,t)=>sum+t.expected[i],v));
  assert.deepEqual([await token0.balance(pool),await token1.balance(pool)],physical);
  for(const t of traders) {
    const b=await t.call('balances');
    assert.deepEqual([b.available0,b.available1,b.reserved0,b.reserved1],[...t.expected,0n,0n]);
  }
  return {records,vault,report:{on,confirmed,poolPerTrade:Number(start[0]-end[0])/N,
    peerPerTrade:Number(start[1]-end[1])/N, waveMsP50:at(fillTimes,.5),waveMsP95:at(fillTimes,.95),
    drainMsP50:on?at(drainTimes,.5):null,drainMsP95:on?at(drainTimes,.95):null}};
}
export async function seed(ctx) {
  const off=await exercise(ctx,false,false);
  const on=await exercise(ctx,true,true);
  assert.deepEqual(off.records,on.records);
  assert.deepEqual(off.vault,on.vault);
  console.log('FORWARDING '+JSON.stringify({wasm:ctx.baseline.wasmSha256, width:WIDTH, history:WARM,
    measured:N, off:off.report, on:on.report},(_,v)=>typeof v==='bigint'?v.toString():v));
}
