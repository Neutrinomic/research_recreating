// Ordinary Wasm, a real PocketIC sale, and actual local ledger balances.
// No controller API for inserting voters or assigning maturity.
import {writeFile} from 'node:fs/promises';
import {readLargeTrace} from './trace-reader.mjs';
import {checkIndex} from './member-index.mjs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {args,setup,DAY,UNIT} from './harness.mjs';
import {readNat} from './ledgers.mjs';
import {parameters,at} from './sns-rewards.mjs';
import {key,submitBatch,subaccount,waitForSettlements,transferBatch} from './launch.mjs';
export {args};
const size=Number(process.env.CIVIC_BUYERS);
const n=BigInt(size);
const json=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?String(v):v);
const epoch=performance.now();
function step(message) {console.log(message,Math.round(performance.now()-epoch),'ms')}

export async function seed(ctx) {
  assert.ok([1000,10000].includes(size));
  assert.ok(!ctx.baseline.wire.seed_neurons);
  const env=await setup(ctx,{count:size,rewards:parameters,min_raise:(n-1n)*UNIT,cap:n*UNIT,
    min_bid:UNIT,min_buyers:100n,max_bid:3n*UNIT});
  const {config:c,pic,buyers,outsider,call,balance}=env;
  const swap=(...args)=>call('swap',outsider,...args);
  const as=(who,...args)=>call('governance',who,...args);
  const read=(...args)=>as(outsider,...args);
  const supply=()=>readNat(pic,c.token,'icrc1_total_supply');
  const batch=async(canisterId,name,owners,params)=>{
    const m=ctx.baseline.wire[name];
    const raw=await submitBatch(pic,owners.map(sender=>({sender,canisterId,method:m.methodName,
      payload:m.encodeRequest(params(sender))})));
    return raw.map(buf=>{const r=m.decodeResponse(buf);assert.ok('ok' in r,r.err);return r.ok});
  };
  await swap('open_sale');
  const wire=ctx.baseline.wire;
  const ticketIds=new Map(), samples=[];
  const ticketMode=Boolean(wire.new_sale_ticket);
  const dir=process.env.CIVIC_TICKET_PROFILE_DIR;
  let profile;
  const reserved=async()=>(await swap('history_capacity',2)).some.reserved;
  if(ticketMode){
    const source=Array.from({length:32},(_,i)=>i);
    const args=()=>[UNIT,{some:source}];
    const record=(owner,row)=>{
      assert.equal(key(row.owner),key(owner));
      assert.deepEqual([...row.subaccount.some],source);
      assert.equal(row.amount_icp_e8s,UNIT);
      assert.ok(row.ticket_id>=0n && row.ticket_id<n);
      ticketIds.set(key(owner),row.ticket_id);
    };
    for(let i=0;i<size-1;i+=40){
      const group=buyers.slice(i,Math.min(i+40,size-1));
      const start=performance.now();
      const issued=await batch(c.swap,'new_sale_ticket',group,args);
      samples.push(performance.now()-start);
      group.forEach((p,j)=>record(p,issued[j]));
    }
    const post=(path,params={})=>pic.client.post(path,{
      canister_id:Buffer.from(c.swap.toUint8Array()).toString('base64'),...params});
    await post('/update/start_instruction_profiling',{max_executions:1,read_mask:false,write_mask:false});
    const last=buyers.at(-1);
    try {record(last,await call('swap',last,'new_sale_ticket',...args()))}
    finally {await post('/update/stop_memory_access_tracing')}
    const trace=await readLargeTrace({pic,canisterId:c.swap},join(dir,'ticket-trace.json.gz'));
    const charges=trace.executions.filter(e=>e.function.endsWith(' '+wire.new_sale_ticket.methodName));
    assert.equal(charges.length,1);
    const e=charges[0];
    assert.ok(e.instruction_profile && e.attempt.instructions_available && !e.detail_truncated && !trace.truncated);
    assert.ok(!Number(trace.dropped_instructions) && !Number(trace.dropped_executions));
    assert.ok(!Object.values(trace.modules).some(m=>m.origin_map_truncated));
    assert.equal(ticketIds.size,size);
    assert.equal(new Set(ticketIds.values()).size,size);
    assert.equal(ticketIds.get(key(last)),n-1n);
    assert.equal((await swap('sale')).buyers,0n);
    assert.equal(await reserved(),1n+n);
    const sorted=[...samples].sort((a,b)=>a-b);
    const elapsed=samples.reduce((a,b)=>a+b,0);
    profile={buyers:size,batches:samples.length,createMs:elapsed,p50Ms:sorted[Math.ceil(samples.length/2)-1],
      p95Ms:sorted[Math.ceil(samples.length*0.95)-1],perSecond:(size-1)*1000/elapsed,
      lastInstructions:Number(e.instructions),profiler:trace.server_binary_hash};
    assert.ok(profile.lastInstructions>0);
    step('All tickets issued');
  }
  async function checkTickets(group,issued){
    await Promise.all(group.map(async p=>{
      const active=await call('swap',p,'get_open_ticket');
      if(issued)assert.equal(active.some.ticket_id,ticketIds.get(key(p)));
      else assert.equal(active,null);
    }));
  }
  for(let i=0;i<size;i+=40) {
    const group=buyers.slice(i,i+40);
    await transferBatch(pic,group.map(owner=>[c.icp,owner,c.swap,subaccount('swap',owner),UNIT,c.icp_fee]));
    if(ticketMode)await checkTickets(group,true);
    const confirmed=ticketMode ? await batch(c.swap,'confirm_ticket',group,p=>[ticketIds.get(key(p))])
        : await batch(c.swap,'confirm_bid',group,()=>[]);
    if(ticketMode)await checkTickets(group,false);
    for(const x of confirmed) assert.equal(x,UNIT);
    if((i+40)%1000===0)step('Confirmed '+(i+40));
  }
  assert.equal((await swap('sale')).buyers,n);
  if(ticketMode){
    assert.equal(await reserved(),1n+4n*n);
    const counts={...profile,lookups:2*size,consumed:size};
    console.log('Ticket workload',json(counts));
    await writeFile(join(dir,'ticket-workload.json'),json({...counts,samples}));
  }
  assert.equal(await swap('close_sale'),'Committed');
  for(let i=0;i<size;i+=40) {
    const group=buyers.slice(i,i+40);
    const ids=await batch(c.swap,'settle_buyer',group,p=>[p.toUint8Array()]);
    await waitForSettlements(pic,swap,group,ids);
    if((i+40)%1000===0)step('Settled '+(i+40));
  }
  assert.equal((await swap('sale')).settled,n);
  await swap('launch');
  const stats=await read('stats');
  assert.ok(stats.live);
  assert.equal(stats.neurons,n);
  assert.equal(await balance(c.token,c.swap),0n);
  assert.equal(await balance(c.token,c.governance),c.reserve);
  assert.equal(await balance(c.icp,c.governance),n*(UNIT-c.icp_fee));
  const stake=c.pool/n-c.token_fee;
  const issued=c.pool+c.reserve-n*c.token_fee;
  assert.equal(await supply(),issued);
  const receipts=new Set();
  for(let i=1;i<=2*size;i+=64) {
    const rows=await swap('payments',BigInt(i),64);
    assert.equal(rows.length,Math.min(64,2*size-i+1));
    for(const [j,p] of rows.entries()) {
      assert.equal(p.id,BigInt(i+j));
      assert.ok(p.block && !p.failed);
      assert.equal(p.attempts,1);
      assert.equal(key(p.sender),key(c.swap));
      assert.equal(key(p.to),key(c.governance));
      if(key(p.ledger)===key(c.token)) {
        assert.equal(p.gross,stake+c.token_fee);
        assert.equal(p.sub.length,32);
      } else {
        assert.equal(key(p.ledger),key(c.icp));
        assert.equal(p.gross,UNIT);
        assert.equal(p.sub.length,0);
      }
      receipts.add(key(p.ledger)+'/'+p.block.some);
    }
  }
  assert.equal(receipts.size,2*size);
  step('Launch and journals verified');
  // Map real accepted buyers to the neuron IDs assigned during settlement.
  const seats=new Map();
  for(let cursor=0n;cursor<n;) {
    const rows=await read('neurons',cursor,128);
    assert.ok(rows.length && rows.length<=128);
    for(const row of rows) {
      assert.equal(row.id,++cursor);
      seats.set(key(row.owner),row.id);
    }
  }
  assert.equal(seats.size,size);
  const seat=p=>seats.get(key(p));
  const traceGrant=async (name,stem,work)=>{
    const post=(path,params={})=>pic.client.post(path,{
      canister_id:Buffer.from(c.governance.toUint8Array()).toString('base64'),...params});
    await post('/update/start_instruction_profiling',{max_executions:1,read_mask:false,write_mask:false});
    try { await work(); } finally { await post('/update/stop_memory_access_tracing'); }
    const trace=await readLargeTrace({pic,canisterId:c.governance},join(dir,stem+'-trace.json.gz'));
    const matched=trace.executions.filter(e=>e.function.endsWith(' '+wire[name].methodName));
    assert.equal(matched.length,1);
    const e=matched[0];
    assert.ok(e.function.endsWith(' '+wire[name].methodName));
    assert.ok(e.instruction_profile && e.attempt.instructions_available && !e.detail_truncated && !trace.truncated);
    assert.ok(!Number(trace.dropped_instructions) && !Number(trace.dropped_executions));
    assert.ok(!Object.values(trace.modules).some(m=>m.origin_map_truncated));
    assert.ok(Number(e.instructions)>0);
    return Number(e.instructions);
  };
  const councilReserved=async()=>(await read('history_capacity',1)).some.reserved;
  const beforeGrants=await councilReserved();
  const grantArgs=p=>[seat(p),0n,outsider.toUint8Array(),[4]];
  for(let i=0;i<size-1;i+=40){
    const updates=await batch(c.governance,'add_neuron_permissions',buyers.slice(i,Math.min(i+40,size-1)),grantArgs);
    assert.ok(updates.every(rev=>rev===1n));
  }
  const last=buyers.at(-1);
  const grantCost=await traceGrant('add_neuron_permissions','grant',async()=>{
    assert.equal(await as(last,'add_neuron_permissions',seat(last),0n,outsider,[4]),1n);
  });
  assert.equal(await councilReserved(),beforeGrants+n);
  let pages=0,after=0n;
  while(after<n){
    const ids=await read('delegated_neurons',after,128);
    assert.ok(ids.length && ids.length<=128);
    for(const id of ids)assert.equal(id,++after);
    pages++;
  }
  assert.deepEqual(await read('delegated_neurons',after,128),[]);
  assert.equal(pages,Math.ceil(size/128));
  assert.deepEqual(await as(last,'delegated_neurons',0n,128),[]);
  step('All grants and index pages verified');
  async function publish(who,action) {
    const id=await as(who,'propose',action.tag,action);
    let cursor=0n;
    for(let i=0;i<Math.ceil(size/128);i++) cursor=await read('continue_roll',id,cursor);
    assert.equal(cursor,n);
    return id;
  }
  const motion=await publish(buyers[0],{tag:'Motion',value:null});
  const fee=await publish(buyers[1],{tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}});
  assert.equal((await read('stats')).open,2n);
  const voters=buyers.slice(2,2+size/4);
  const voteCost=await traceGrant('vote_as_delegate','vote',()=>read('vote_as_delegate',seat(voters[0]),1n,fee,true));
  for(const id of [motion,fee]){
    for(let i=id===fee?1:0;i<voters.length;i+=40){
      const ids=voters.slice(i,i+40).map(seat);
      await batch(c.governance,'vote_as_delegate',ids.map(()=>outsider),()=>[ids.shift(),1n,id,true]);
    }
  }
  const supporters=(await read('proposal',fee)).some.supporters;
  assert.equal(supporters,2n);
  const prior=await councilReserved();
  for(let i=0;i<size;i+=40) {
    const removed=await batch(c.governance,'revoke_all_neuron_permissions',buyers.slice(i,i+40),p=>[seat(p),1n]);
    assert.ok(removed.every(rev=>rev===2n));
  }
  assert.equal(await councilReserved(),prior-n);
  assert.deepEqual(await read('delegated_neurons',0n,128),[]);
  await assert.rejects(read('vote_as_delegate',seat(last),1n,fee,true),/stale/);
  const delegation={count:size,pages,grants:size,cleared:size,votes:2*voters.length,supporters:Number(supporters),grantCost,voteCost};
  await writeFile(join(dir,'delegation.json'),json(delegation));
  console.log('Delegated workload',json(delegation));
  step('Both proposals voted');
  const proposal=async id=>(await read('proposal',id)).some;
  const end=(await proposal(fee)).deadline;
  assert.ok(end>(await proposal(motion)).deadline);
  await at(pic,end);
  for(const id of [motion,fee]) assert.equal(await read('finalize',id),'Adopted');
  await assert.rejects(read('execute_fee',fee),/timelock/);
  const status=()=>read('reward_status');
  const round=(end-(await status()).genesis)/DAY;
  let event=await status();
  for(let i=0;i<4*Math.ceil(size/128)+10 && (event.round<round || event.phase!=='Idle');i++)
    event=await read('settle_rewards');
  assert.equal(event.phase,'Idle');
  assert.equal(event.round,round);
  assert.equal(event.queued,0n);
  assert.ok(event.total_distributed>0n);
  await at(pic,end+DAY);
  await read('execute_fee',fee);
  assert.equal((await proposal(fee)).status,'Executed');
  assert.equal((await read('stats')).fee,2n*UNIT);
  await assert.rejects(read('execute_fee',fee),/already executed/);
  step('Executed fee and earned maturity');
  const people=voters.slice(0,16);
  const records=new Map();
  for(const owner of people){
    const row=(await read('member',owner)).some;
    const b=(await as(owner,'maturity',row.id)).some;
    const sub=(await read('neuron_account',row.id)).some;
    assert.equal(row.stake,stake);
    assert.equal(await balance(c.token,c.governance,sub),stake);
    assert.ok(b.free>2n*c.token_fee);
    records.set(owner,{owner,sub,id:row.id,revision:b.revision,amount:b.free/2n,rest:b.free-b.free/2n});
  }
  const runs=await batch(c.governance,'merge_maturity',people,p=>{
    const row=records.get(p);return [row.id,50,row.revision,stake];
  });
  assert.equal(new Set(runs).size,16);
  await pic.tick(100);
  let increment=0n;
  const blocks=new Set();
  for(const [i,p] of people.entries()){
    const item=records.get(p);
    const r=(await as(p,'maturity_merge',item.id)).some;
    assert.equal(r.execution,runs[i]);
    assert.equal(r.new_stake_e8s.some,stake+item.amount);
    assert.equal(await balance(c.token,c.governance,item.sub),stake+item.amount);
    assert.equal((await read('member',p)).some.stake,stake+item.amount);
    blocks.add(r.block.some);
    increment+=r.amount;
    const m=(await as(p,'maturity',item.id)).some;
    assert.equal(m.free,item.rest);
    await as(p,'disburse_maturity',item.id,100,m.revision,null);
  }
  assert.equal(await supply(),issued+increment);
  assert.equal(blocks.size,16);
  await at(pic,end+8n*DAY);
  await at(pic,end+8n*DAY+61n);
  await pic.tick(100);
  for(const [p,item] of records) {
    const m=(await as(p,'maturity',item.id)).some;
    assert.equal(m.pending.length,0);
    assert.equal(await balance(c.token,p),item.rest);
    blocks.add(m.latest.some.block);
    increment+=item.rest;
  }
  assert.equal(blocks.size,32);
  assert.equal(await supply(),issued+increment);
  const owner=people.at(-1), row=records.get(owner);
  await as(owner,'start_dissolving');
  await at(pic,(await read('member',owner)).some.unlock);
  const exit=await as(owner,'disburse_neuron',row.id,null,0n,null);
  await pic.tick(50);
  assert.equal((await read('payment_status',exit)).some.status,'Confirmed');
  assert.equal((await read('member',owner)).some.stake,0n);
  assert.equal(await balance(c.token,c.governance,row.sub),0n);
  assert.equal(await balance(c.token,owner),stake+row.amount+row.rest-c.token_fee);
  assert.equal(await supply(),issued+increment-c.token_fee);
  for(const domain of [1,3]) assert.equal((await read('history_capacity',domain)).some.reserved,0n);
  assert.equal((await swap('history_capacity',3)).some.reserved,0n);
  await checkIndex(env,records,stake,owner,(await read('payment_status',exit)).some,blocks,dir,ctx.baseline.wasmSha256);
  const evidence={count:size,wasm:ctx.baseline.wasmSha256,settled:size,saleReceipts:receipts.size,
    votes:2*voters.length,feeExecuted:true,issued:increment,merges:runs.length,mintBlocks:blocks.size,
    payouts:records.size,exit:true,finalSupply:await supply()};
  console.log('Member journey',json(evidence));
  return evidence;
}
