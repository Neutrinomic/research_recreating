// Expired withdrawals occupy a full queue. Releasing one provably unsent
// transfer must immediately make room for a different member.
import assert from 'node:assert/strict';
import {setup,DAY,UNIT} from '../harness.mjs';
import {waitForSettlements,submitBatch,transferBatch,subaccount} from '../launch.mjs';
import {paid} from '../merge.mjs';
import {readNat} from '../ledgers.mjs';
import {checkClosedHistories} from '../cert/history.mjs';
export {args} from '../harness.mjs';

export async function seed(ctx) {
  assert.ok(!ctx.baseline.wire.seed_neurons);
  const count=130;
  const env=await setup(ctx,{count,max_bid:UNIT,cap:BigInt(count)*UNIT});
  const {pic,config:c,buyers,outsider,sender,call,advance,balance}=env;
  const blocked=buyers.slice(0,128);
  const last=buyers[128];
  const as=(who,...args)=>call('governance',who,...args);
  const read=(...args)=>as(outsider,...args);
  const swap=(...args)=>call('swap',outsider,...args);
  const wait=(...args)=>paid({...env,read},...args);
  const supply=()=>readNat(pic,c.token,'icrc1_total_supply');
  const stake=c.pool/BigInt(count)-c.token_fee;
  const member=async who=>(await read('member',who)).some;
  const quota=async()=>Promise.all([1,3].map(async k=>(await read('history_capacity',k)).some.reserved));
  await swap('open_sale');
  for(let i=0;i<count;i+=32) {
    const group=buyers.slice(i,i+32);
    await transferBatch(pic,group.map(owner=>[c.icp,owner,c.swap,subaccount('swap',owner),UNIT,c.icp_fee]));
    for(const owner of group) assert.equal(await call('swap',owner,'confirm_bid'),UNIT);
  }
  assert.equal(await swap('close_sale'),'Committed');
  for(let i=0;i<count;i+=32) {
    const group=buyers.slice(i,i+32), ids=[];
    for(const owner of group) ids.push(await swap('settle_buyer',owner));
    await waitForSettlements(pic,swap,group,ids);
  }
  await swap('launch');
  const funder=buyers[129];
  for(const owner of buyers) await as(owner,'start_dissolving');
  await advance(366n*DAY);
  await wait(await as(funder,'disburse'));
  assert.equal((await member(funder)).stake,0n);
  async function add(start) {
    for(let i=0;i<4;i++) await transferBatch(pic,Array.from({length:36},(_,k)=>
        [c.token,funder,outsider,[],1n+BigInt(start+36*i+k),c.token_fee]));
  }
  await pic.stopCanister({canisterId:c.token,sender});
  const jobs=[];
  for(const owner of blocked) jobs.push(await as(owner,'disburse'));
  assert.equal(new Set(jobs).size,blocked.length);
  const ops=[];
  for(const job of jobs) {
    const status=await wait(job,'Blocked');
    ops.push((await read('payment',status.operation_id)).some);
  }
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  await assert.rejects(read('resume_payment',jobs[0]),/expired/);
  const before=await member(last);
  await assert.rejects(as(last,'disburse'),/payment queue full/);
  assert.deepEqual(await member(last),before);
  await assert.rejects(as(last,'recover_withdrawal',ops[0].id,ops[0].created_at_time),/owner/);
  assert.deepEqual(await quota(),[128n,128n]);
  const method=ctx.baseline.wire.recover_withdrawal;
  await add(0);
  const opening=await supply();
  const pre=await read('history_capacity',3);
  assert.equal(pre.some.written,130n);
  assert.equal(pre.some.reserved,128n);
  let released=0, calls=0;
  let next;
  for(let i=0;i<128;i+=8){
    const results=await submitBatch(pic,ops.slice(i,i+8).map((p,k)=>({
      canisterId:c.governance,sender:blocked[i+k],method:method.methodName,
      payload:method.encodeRequest([p.id,p.created_at_time])})));
    calls+=results.length;
    for(const result of results){
      const answer=method.decodeResponse(result);
      assert.ok(answer.ok,answer.err);
      assert.equal(answer.ok.status,'Scanning');
      next??=answer.ok.next_end;
      assert.equal(answer.ok.next_end,next);
    }
  }
  assert.ok(next>0n);
  assert.deepEqual(await read('history_capacity',3),pre);
  await assert.rejects(as(last,'disburse'),/payment queue full/);
  async function recover(group) {
    let todo=group;
    for(let i=0;i<3 && todo.length;i++) {
      const results=await submitBatch(pic,todo.map(j=>({
        canisterId:c.governance,sender:blocked[j],method:method.methodName,
        payload:method.encodeRequest([ops[j].id,ops[j].created_at_time])})));
      calls+=results.length;
      todo=todo.filter((j,k)=>{
        const answer=method.decodeResponse(results[k]);
        assert.ok(answer.ok,answer.err);
        if(answer.ok.status==='Scanning') return true;
        assert.equal(answer.ok.status,'Released');
        assert.equal(answer.ok.block,null);
        released++;
        return false;
      });
    }
    assert.equal(todo.length,0);
    const held=128n-BigInt(released);
    assert.deepEqual(await quota(),[held,held]);
  }
  await recover([0]);
  assert.equal(await supply(),opening);
  await wait(jobs[0],'Declined');
  assert.equal((await member(blocked[0])).stake,stake);
  const receipts=new Set();
  async function pay(owner) {
    const job=await as(owner,'disburse');
    assert.ok(!jobs.includes(job));
    const {block}=await wait(job);
    assert.ok(!receipts.has(block.some));
    receipts.add(block.some);
    assert.equal(await balance(c.token,owner),stake-c.token_fee);
    assert.equal((await member(owner)).stake,0n);
    assert.equal(await balance(c.token,c.governance,await read('staking_account',owner)),0n);
  }
  // A new interrupted exit must be able to take the slot immediately.
  await pic.stopCanister({canisterId:c.token,sender});
  const fresh=await as(last,'disburse');
  const held=await wait(fresh,'Blocked');
  const newOp=(await read('payment',held.operation_id)).some;
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  await add(144);
  assert.deepEqual(await quota(),[128n,128n]);
  const check=()=>as(last,'recover_withdrawal',newOp.id,newOp.created_at_time);
  const page=await check();
  assert.equal(page.status,'Scanning');
  assert.equal(page.next_end,next+144n);
  assert.deepEqual(await quota(),[128n,128n]);
  const second=await check();
  assert.equal(second.status,'Scanning');
  assert.equal(second.next_end,page.next_end-128n);
  assert.deepEqual(await quota(),[128n,128n]);
  assert.equal((await check()).status,'Released');
  await wait(fresh,'Declined');
  await pay(last);
  assert.deepEqual(await quota(),[127n,127n]);
  for(let i=1;i<128;i+=8) await recover(Array.from({length:Math.min(8,128-i)},(_,k)=>k+i));
  assert.equal(released,128);
  assert.equal(calls,256);
  assert.equal(await supply(),opening-145n*c.token_fee);
  for(const [j,owner] of blocked.entries()) {
    await wait(jobs[j],'Declined');
    assert.equal(await balance(c.token,owner),0n);
    assert.equal((await member(owner)).stake,stake);
    await pay(owner);
  }
  assert.deepEqual(await quota(),[0n,0n]);
  assert.equal(receipts.size,count-1);
  assert.equal(await supply(),opening-(144n+BigInt(count-1))*c.token_fee);
  await checkClosedHistories({...env,read},ctx.baseline,[['governance',1],['governance',3]]);
  const result={full:128,reused:1,released:released+1,calls:calls+3,paid:receipts.size,heldWhenWaitingMemberPaid:127,finalHolds:0};
  console.log('Exit capacity verified '+JSON.stringify(result));
  return result;
}
