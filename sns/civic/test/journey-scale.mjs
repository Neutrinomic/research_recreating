// Continue the ordinary 10,000-member growth scenario after the rejected
// round. A second full house must be able to approve and pay every grant.
import assert from 'node:assert/strict';
import {DAY, UNIT} from './harness.mjs';
import {key, submitBatch} from './launch.mjs';

export async function grantsAtCapacity(ctx, app, owners) {
  const {config:c, call, pic, balance, send, read, capacity, advance} = app;
  const as = (who,...args) => call('governance',who,...args);
  const poll = async id => (await read('proposal',id)).some;
  const slots = owners.slice(120,136).map((author,i) => {
    const icp = i%2 === 0;
    return {author, icp, ledger:icp?c.icp:c.token, recipient:owners[2000+i],
      fee:icp?c.icp_fee:c.token_fee, gross:BigInt(i+1)*UNIT};
  });
  const voters = owners.slice(200,456);
  const opening = [await balance(c.token,c.governance),await balance(c.icp,c.governance)];
  for(const [i,p] of slots.entries()){
    p.before = await balance(p.ledger,p.recipient);
    p.id = await as(p.author,'propose','Independent award '+i,
      {tag:'Grant',value:{icp:p.icp,recipient:p.recipient,gross:p.gross}});
    let cursor = 0n;
    for(let page=1; page<=79; page++){
      if(i+1===slots.length) {
        // A caller can disappear immediately after submission. Time service
        // alone must finish all 79 pages despite 15 other active decisions.
        await advance(61n);
        await pic.tick(4);
        cursor=(await poll(p.id)).cursor;
      } else cursor=await read('continue_roll',p.id,cursor);
      assert.equal(cursor,BigInt(Math.min(page*128,owners.length)));
    }
    assert.equal((await poll(p.id)).status,'Open');
  }
  assert.equal((await read('stats')).open,16n);
  assert.equal((await capacity()).reserved,160032n);
  const wait = () => as(owners[136],'propose','Next round',{tag:'Motion',value:null});
  await assert.rejects(wait(), /proposal limit reached/);

  // Interleave support across ALL 16 votes, collecting each reply. A member
  // casting the same position in two polls must get two independent ballots.
  for(let first=0;first<voters.length;first+=4) {
    const people = voters.slice(first,first+4).flatMap(who=>slots.map(()=>who));
    await send('vote',people,i=>[slots[i%slots.length].id,true]);
  }
  for(const p of slots){
    const proposal=await poll(p.id);
    assert.equal(proposal.supporters,257n);
    assert.ok(proposal.yes*5n>=proposal.total);
    assert.equal(proposal.no,0n);
    assert.equal(proposal.status,'Open');
  }
  assert.equal((await capacity()).reserved,160032n-4096n);

  // Let the governance timer close all 16. The refused member can then
  // propose while the previous grants are still awaiting execution.
  for(let i=0;i<16;i++){
    await advance(i===0?6n*DAY:61n);
    await pic.tick(4);
    assert.equal((await read('stats')).open,BigInt(15-i));
  }
  for(const p of slots) {
    assert.equal((await poll(p.id)).status,'Adopted');
    const member=(await read('member',p.author)).some;
    assert.equal(member.held+member.fees,0n);
  }
  assert.equal((await capacity()).reserved,32n);
  const next=await wait();
  let cursor=0n;
  for(let i=0;i<79;i++) cursor=await read('continue_roll',next,cursor);
  assert.equal((await poll(next)).status,'Open');
  await assert.rejects(read('execute_grant',slots[0].id),/timelock/);
  await advance(DAY+1n);

  // Queue every remaining execution before advancing PocketIC. Each asset
  // serializes its own charges. Retry only after checking the prior round's
  // confirmed receipts. The order of the winning callers is immaterial.
  const executions=new Set(), operations=new Set(), receipts=new Set();
  const method=ctx.baseline.wire.execute_grant;
  let rounds=0, busy=0;
  while(executions.size<slots.length) {
    const pending=slots.filter(p=>p.run===undefined);
    const replies=await submitBatch(pic,pending.map(p=>({sender:p.recipient,
      canisterId:c.governance,method:method.methodName,payload:method.encodeRequest([p.id])})));
    const winners=[];
    for(const [i,raw] of replies.entries()) {
      const result=method.decodeResponse(raw), p=pending[i];
      if('err' in result) {
        assert.match(result.err,/pending grant|treasury changed/);
        assert.equal(await read('grant',p.id),null);
        busy++;
      } else {
        p.run=result.ok;
        assert.ok(!executions.has(p.run));
        executions.add(p.run);
        winners.push(p);
      }
    }
    assert.ok(winners.length>0 && ++rounds<=16,'execution queue failed to make progress');
    for(const p of winners) {
      let status;
      for(let ticks=0;ticks<150;ticks++){
        status=(await read('payment_status',p.run)).some;
        if(status.status!=='Pending') break;
        await pic.tick(4);
      }
      assert.equal(status.status,'Confirmed');
      const grant=(await read('grant',p.id)).some;
      const payment=(await read('payment',status.operation_id)).some;
      assert.equal(grant.status,'Confirmed');
      assert.equal(grant.execution,p.run);
      assert.equal(grant.operation_id.some,status.operation_id);
      assert.equal(payment.block.some,grant.block.some);
      assert.equal(status.block.some,grant.block.some);
      assert.equal(payment.attempts,1);
      assert.equal(payment.fee,p.fee);
      assert.equal(payment.gross,p.gross);
      assert.equal(key(payment.to),key(p.recipient));
      assert.equal(key(payment.ledger),key(p.ledger));
      assert.equal(await read('execute_grant',p.id),p.run);
      assert.equal((await poll(p.id)).status,'Executed');
      operations.add(status.operation_id);
      receipts.add(key(p.ledger)+'/'+grant.block.some);
    }
  }
  assert.equal(operations.size,16);
  assert.equal(receipts.size,16);
  assert.ok(busy>0,'no contention observed');
  for(const p of slots)
    assert.equal(await balance(p.ledger,p.recipient),p.before+p.gross-p.fee);
  for(const icp of [false,true]) {
    const paid=slots.filter(p=>p.icp===icp).reduce((sum,p)=>sum+p.gross,0n);
    const budget=await read('budget',icp);
    assert.equal(budget.spent,paid);
    assert.equal(budget.reserved,0n);
    assert.equal(budget.pending,null);
    assert.equal(await balance(icp?c.icp:c.token,c.governance),opening[Number(icp)]-paid);
  }
  // The replacement motion also completes. No admission or payment holds remain.
  await advance(6n*DAY);
  assert.equal((await poll(next)).status,'Rejected');
  for(const domain of [1,3,4]) assert.equal((await capacity(domain)).reserved,0n);
  const summary={seats:owners.length,simultaneous:slots.length,directVotes:4096,
    timerPages:79,timerDecisions:16,executed:executions.size,receipts:receipts.size,
    rounds,busy,waitingMemberCompleted:true};
  console.log('Concurrent grants verified',JSON.stringify(summary));
  return summary;
}
