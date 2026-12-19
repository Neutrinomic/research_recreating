// Populate original V2 on PocketIC. Before KEEP, execute grants to a
// destination that the next image protects. Retain the completed receipts,
// eight unused approvals to protected accounts and two ordinary approvals.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {args as constructorArgs, setup, DAY, UNIT} from './harness.mjs';
import {keepImage} from './chunks.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';

const original='08f87fd7557507d6d23137ff53eec679988c6e9ddf758e741d1a6fbb22f09acf';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const protectedRoles=['root','swap','token','icp'];
const roles=['governance','swap','root'];
const chains=[1,3,4];
const action=(a,recipient)=>({tag:'Grant',value:{icp:a.icp,recipient,gross:a.gross}});
let state;

async function height(pic,{ledger,icp}) {
  const n=icp?IDL.Nat64:IDL.Nat;
  const range=IDL.Record({start:n,length:n});
  const field=icp?'chain_length':'log_length';
  const empty={start:0n,length:0n};
  const bytes=await pic.queryCall({canisterId:ledger,method:icp?'query_blocks':'icrc3_get_blocks',
    arg:icp?IDL.encode([range],[empty]):IDL.encode([IDL.Vec(range)],[[empty]])});
  return IDL.decode([IDL.Record({[field]:n})],bytes)[0][field];
}

// Use both real ledger heights and all account balances. A rejected
// transfer into a protected account must not even cost a transfer fee.
async function books({env,assets}) {
  const {pic,balance,config:c,outsider}=env;
  return Promise.all(assets.map(async a=>({
    height:await height(pic,a),
    treasury:await balance(a.ledger,c.governance),
    wallet:await balance(a.ledger,outsider),
    protected:await Promise.all(protectedRoles.map(role=>balance(a.ledger,c[role]))),
  })));
}

async function receipt(read,id) {
  const grant=(await read('grant',id)).some;
  const payment=(await read('payment',grant.operation_id.some)).some;
  const status=(await read('payment_status',grant.execution)).some;
  return {grant,payment,status};
}

async function wait({env,gov},execution,expected) {
  for(let i=0;i<120;i++) {
    const row=(await gov('payment_status',execution)).some;
    if(row.status===expected) return row;
    assert.equal(row.status,'Pending');
    await env.pic.tick(2);
  }
  assert.fail('grant did not reach '+expected);
}

async function paid(s,{id,a,recipient},execution,attempts) {
  const row=await wait(s,execution,'Confirmed');
  const saved=await receipt(s.gov,id);
  const {grant,payment,status}=saved;
  assert.equal(grant.status,'Confirmed');
  assert.equal(grant.execution,execution);
  assert.deepEqual(status,row);
  assert.equal(payment.id,row.operation_id);
  assert.equal(payment.block.some,row.block.some);
  assert.equal(grant.block.some,row.block.some);
  assert.equal(key(payment.to),key(recipient));
  assert.equal(key(payment.ledger),key(a.ledger));
  assert.equal(payment.gross,a.gross);
  assert.equal(payment.fee,a.fee);
  assert.equal(payment.attempts,attempts);
  assert.equal((await s.gov('proposal',id)).some.status,'Executed');
  assert.equal(await s.gov('execute_grant',id),execution);
  return saved;
}

async function snapshot(s,read=s.gov) {
  const {env,assets,prior,unused}=s;
  return {
    books:await books(s),stats:await read('stats'),seats:await read('ballot_capacity'),
    owners:await Promise.all(env.buyers.map(who=>read('member',who))),
    budgets:await Promise.all(assets.map(a=>read('budget',a.icp))),
    capacity:await Promise.all(chains.map(async n=>(await read('history_capacity',n)).some)),
    receipts:await Promise.all(prior.map(p=>receipt(read,p.id))),
    approvals:await Promise.all(unused.map(async p=>({
      proposal:(await read('proposal',p.id)).some,grant:await read('grant',p.id),
      ballots:await read('ballots',p.id,0n,128),
    }))),
  };
}

async function pause({call,sender},role,value) {
  const gate=await call(role,sender,'set_dispatch_paused',value);
  assert.deepEqual({...gate},{paused:value,pending_timer_callbacks:0,pending_call_callbacks:0n});
}

export async function seed(ctx) {
  const env=await setup(ctx,{count:12});
  const {pic,config:c,buyers,outsider,call,transfer,balance,advance,sender}=env;
  const as=(who,...args)=>call('governance',who,...args);
  const gov=(...args)=>as(outsider,...args);
  const swap=(...args)=>call('swap',outsider,...args);
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),UNIT);
    assert.equal(await call('swap',buyer,'confirm_bid'),UNIT);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const runs=[];
  for(const buyer of buyers) runs.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,runs);
  await swap('launch');
  assert.equal((await gov('stats')).live,true);

  const assets=[
    {icp:false,ledger:c.token,fee:c.token_fee,gross:UNIT},
    {icp:true,ledger:c.icp,fee:c.icp_fee,gross:UNIT/10n},
  ];
  const prior=assets.map(a=>({a,recipient:c.root}));
  const unused=assets.flatMap(a=>protectedRoles.map(role=>({a,role,recipient:c[role]})));
  const external=assets.map(a=>({a,recipient:outsider}));
  const all=[...prior,...unused,...external];
  // Governance was already protected on the original release.
  for(const a of assets) await assert.rejects(as(buyers[0],'propose','Self grant',
    action(a,c.governance)),/invalid grant recipient/);
  for(const [i,p] of all.entries()) {
    const owner=buyers[i];
    p.id=await as(owner,'propose','Grant before KEEP '+i,action(p.a,p.recipient));
    assert.equal(p.id,BigInt(i+1));
    assert.equal(await gov('continue_roll',p.id,0n),12n);
    for(const voter of buyers) if(voter!==owner) await as(voter,'vote',p.id,true);
  }
  await advance(5n*DAY+1n);
  for(const {id} of all) assert.equal(await gov('finalize',id),'Adopted');
  assert.equal((await gov('history_capacity',1)).some.reserved,24n);
  await advance(DAY+1n);
  state={env,gov,as,assets,prior,unused,external};
  const before=await books(state);
  // One old grant is already paid. Stop the other ledger only after the
  // original image has admitted its payment. A live Takt task blocks KEEP.
  await paid(state,prior[1],await gov('execute_grant',prior[1].id),1);
  state.blocked=await gov('execute_grant',prior[0].id);
  await pic.stopCanister({canisterId:c.token,sender});
  const held=await wait(state,state.blocked,'Blocked');
  assert.equal(held.block,null);
  await pic.startCanister({canisterId:c.token,sender});
  assert.equal(await balance(c.token,c.governance),before[0].treasury);
  await advance(360n);
  await pic.tick(6);
  await pause(env,'governance',true);
  state.before=before;
  return state;
}

export async function args(ctx) {
  const {pic,image,baseline,canisterId,sender}=ctx;
  assert.equal(baseline.wasmSha256,original);
  assert.ok(!image.wire.seed_neurons);
  const tuple=await constructorArgs(ctx);
  if(ctx.step===0) return tuple;
  assert.equal(ctx.step,1);
  const {env,gov,prior,before,blocked}=state;
  const arg=image.constructor.encode(tuple);
  const snapshotHash=async()=>digest(await pic.getStableMemory(canisterId));
  const stable=await snapshotHash(),held=await snapshot(state);
  await assert.rejects(keepImage(pic,sender,canisterId,image,arg),/unfinished workflows or calls/);
  assert.equal(await snapshotHash(),stable);
  assert.deepEqual(await snapshot(state),held);
  await pause(env,'governance',false);
  await gov('resume_payment',blocked);
  await paid(state,prior[0],blocked,2);
  await pic.tick(6);
  for(const role of roles) await pause(env,role,true);
  state.arg=arg;
  state.retained=await snapshot(state);
  const {capacity,approvals,books:after}=state.retained;
  assert.deepEqual(capacity.map(c=>c.reserved),[20n,0n,0n]);
  for(const {proposal,grant} of approvals) {
    assert.equal(proposal.status,'Adopted');
    assert.equal(grant,null);
  }
  for(const [i,{a}] of prior.entries()) {
    assert.equal(after[i].height,before[i].height+1n);
    assert.equal(after[i].protected[0],before[i].protected[0]+a.gross-a.fee);
    assert.equal(after[i].treasury,before[i].treasury-a.gross);
  }
  pic.upgradeCanister=async request=>{
    assert.equal(key(request.sender),key(sender));
    assert.equal(key(request.canisterId),key(canisterId));
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(digest(request.wasm),image.wasmSha256);
    assert.deepEqual(request.arg,arg);
    return keepImage(pic,sender,canisterId,image,request.arg);
  };
  return tuple;
}

export async function verify({state:s,current,baseline}) {
  const {env,gov,as,assets,external,unused,retained}=s;
  const {pic,sender,config:c,callImage,outsider,buyers,advance}=env;
  const next=(...args)=>callImage(current,'governance',outsider,...args);
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,s.arg);
  // KEEP cannot establish retroactive consent from a new constructor.
  for (const role of ['governance','swap','root']) {
    assert.equal(await callImage(current,role,sender,'custody_origins'),null);
  }
  assert.equal(await callImage(current,'root',sender,'app_custody',env.app),null);
  await assert.rejects(callImage(current,'root',outsider,'resume_return',env.app),/legacy app custody/);
  assert.deepEqual(await snapshot(s,next),retained);
  // A replay of a completed grant only returns the existing execution.
  for(const {grant} of retained.receipts) {
    assert.equal(await next('execute_grant',grant.id),grant.execution);
  }
  // Exercise old requests against the corrected image before either safe
  // approval uses its independent treasury. Neither budget is at its cap.
  for(const p of unused) {
    await assert.rejects(gov('execute_grant',p.id),/protected grant recipient/,
      'retained '+(p.a.icp?'ICP':'CIV')+' grant to '+p.role);
  }
  for(const a of assets) for(const role of ['governance',...protectedRoles]) {
    await assert.rejects(as(buyers[0],'propose','Protected after KEEP',action(a,c[role])),
      /protected grant recipient/);
  }
  await pic.tick(6);
  assert.deepEqual(await snapshot(s),retained);
  const releases=[];
  for(const [i,p] of external.entries()) {
    const run=await next('execute_grant',p.id);
    const {status}=await paid(s,p,run,1);
    assert.equal(status.block.some,retained.books[i].height);
    releases.push(status.block.some);
  }
  const sent=await snapshot(s,next);
  assert.deepEqual(sent.capacity.map(c=>c.reserved),[16n,0n,0n]);
  assert.deepEqual(sent.approvals,retained.approvals);
  assert.deepEqual(sent.receipts,retained.receipts);
  for(const [i,a] of assets.entries()) {
    const before=retained.books[i];
    assert.deepEqual(sent.books[i],{...before,height:before.height+1n,
      treasury:before.treasury-a.gross,wallet:before.wallet+a.gross-a.fee});
  }

  // The keeper expires one unused grant per minute. Its single record
  // releases the two reserved Council slots without rewriting the ballot.
  for(let i=0;i<unused.length;i++) {
    await advance(i===0?7n*DAY:61n);
    await pic.tick(4);
    assert.equal((await next('history_capacity',1)).some.reserved,16n-2n*BigInt(i+1));
  }
  const page=await next('history_page',1,sent.capacity[0].written,16);
  assert.deepEqual(page.blocks.map(({block})=>{
    const row=Buffer.from(block.disclosure.value.payload);
    return [row[5],row.readBigUInt64BE(6),row.readInt32BE(14)];
  }),unused.map(p=>[36,p.id,-2]));
  for(const p of unused) await assert.rejects(next('execute_grant',p.id),/expired/);
  const final=await snapshot(s);
  assert.deepEqual(final.books,sent.books);
  assert.deepEqual(final.approvals,retained.approvals);
  assert.deepEqual(final.receipts,retained.receipts);
  assert.deepEqual(final.capacity.slice(1),sent.capacity.slice(1));
  assert.deepEqual(final.capacity.map(c=>c.reserved),[0n,0n,0n]);
  for(const b of final.budgets) assert.deepEqual([b.spent,b.reserved,b.pending],[0n,0n,null]);
  await checkClosedHistories(env,current,chains.map(chain=>['governance',chain]));
  assert.notEqual(current.wasmSha256,baseline.wasmSha256);
  const summary={baseline:original,candidate:current.wasmSha256,blockedKeep:true,
    oldReceipts:final.receipts.map(r=>r.payment.block.some),refused:unused.length,
    newRefused:2*(1+protectedRoles.length),external:releases,expired:page.blocks.length,
    remaining:final.capacity.map(c=>c.reserved),heights:final.books.map(b=>b.height)};
  console.log('Protected grants KEEP verified '+JSON.stringify(summary,(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Eight protected approvals expired unused. Both external grants paid once. Prior receipts and votes survived KEEP.';
}
