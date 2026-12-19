// Exercise original generated clients against local populated Civic releases.
// The CLI independently checks both images, module hash and stable memory.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {args as constructorArgs, launchArgs, setup, DAY, UNIT} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {keepImage} from './chunks.mjs';
import {verifier} from './cert/history.mjs';
import {images as ledgerImages} from './ledgers.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = bytes => Buffer.from(bytes).toString('hex');
const stringify = value => JSON.stringify(value,(_,v) => typeof v==='bigint'?String(v):v);
const eqId = (a,b) => assert.equal(a.toText(),b.toText());
const stable = async (pic,id) => {
  const bytes = Buffer.from(await pic.getStableMemory(id));
  return {bytes:bytes.length,sha256:sha(bytes)};
};
async function moduleHash(pic,sender,canisterId) {
  const reply=await pic.client.updateCall({
    canisterId:Principal.managementCanister(),effectivePrincipal:{canisterId},sender,
    method:'canister_status',
    payload:IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}]),
  });
  const [{module_hash:[hash]}]=IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],reply.body);
  return hex(hash);
}

const unsupportedHash='ae2cd92893e412364e8ffd217c1c2d934dc621869b0971ac7c5fe6feacd0a89a';
const baselineHash='d3cb9aa7f6e1ebfb6bcd119272d5b0d72cbc1250b85d046706f5afdf680a552c';
const digest=bytes=>new Uint8Array(createHash('sha256').update(bytes).digest());
const roles=['governance','swap','root'];
const rejection='unfinished workflows or calls';
const catalogRejection='root catalog rejected';
const disabled = {round_duration_seconds:DAY, reward_rate_transition_duration_seconds:0n,
  initial_reward_rate_basis_points:0n, final_reward_rate_basis_points:0n};
const requested = {...disabled, initial_reward_rate_basis_points:500n, final_reward_rate_basis_points:500n};
let seeded;

// Schema references carry build-local names. Compare the resolved original
// methods including their request and response budgets. Only the installer
// gains a new argument shape, which we exercise separately below.
function compareClients(before, after) {
  function expand(value, types) {
    if(Array.isArray(value)) return value.map(v=>expand(v,types));
    if(value===null || typeof value!=='object') return value;
    if(value.k==='ref') {
      assert.ok(Object.hasOwn(types,value.name),value.name);
      return expand(types[value.name],types);
    }
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,expand(v,types)]));
  }
  assert.equal(before.methods.length,61);
  const methods=new Map(after.methods.map(m=>[m.name,m]));
  assert.equal(methods.size,after.methods.length);
  for(const m of before.methods) {
    assert.deepEqual(expand(methods.get(m.name),after.types),expand(m,before.types),m.name);
  }
  for(const name of ['split_neuron','disburse_neuron','reward_parameters','disburse_maturity',
      'custody_origins','app_custody']) {
    assert.ok(methods.has(name),name);
  }
}

export async function args(ctx) {
  const {pic,image,canisterId,sender,baseline,expectedRejection}=ctx;
  if(ctx.step===0) {
    assert.equal(image.wasmSha256,expectedRejection===catalogRejection?unsupportedHash:baselineHash);
    return constructorArgs(ctx);
  }
  assert.equal(ctx.step,1);
  assert.notEqual(image.wasmSha256,baseline.wasmSha256);
  assert.ok(!image.wire.seed_neurons);
  compareClients(baseline.descriptor,image.descriptor);
  // Neither issuance nor a return recipient can be introduced retroactively.
  // Offer valid new launch terms on all roles, including a different owner.
  const {config,app,wasm,outsider}=seeded.env;
  const origins=[{app,wasm_hash:digest(wasm),controllers:[outsider]}];
  const tuple=launchArgs(image,config,requested,origins);
  assert.deepEqual(tuple[0].rewards.some,requested);
  assert.deepEqual(tuple[0].origins[0].controllers,[outsider.toUint8Array()]);
  const arg=image.constructor.encode(tuple);
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,config,null,origins)));
  assert.notDeepEqual(arg,image.constructor.encode(launchArgs(image,config,requested)));
  seeded.upgradeArg=arg;
  // Repeat the blocked withdrawal on the very instance we will upgrade.
  // The standalone rejection run also gets an SDK rollback receipt.
  if(expectedRejection!==rejection) {
    await assert.rejects(keepImage(pic,sender,canisterId,image,arg),new RegExp(rejection));
    await recover(seeded);
    await pic.tick(6);
    for(const role of roles) await pause(seeded.env,true,role);
    seeded.retained=await inspect(seeded);
  }
  pic.upgradeCanister=async request=>{
    eqId(request.canisterId,canisterId);
    eqId(request.sender,sender);
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(sha(request.wasm),image.wasmSha256);
    assert.deepEqual(request.arg,arg);
    return keepImage(pic,sender,canisterId,image,request.arg);
  };
  return tuple;
}

const domains=[['governance',1],['governance',3],['governance',4],['swap',2],['swap',3],['root',5]];
async function journal(env,image,role,chain) {
  const read=(...args)=>env.call(role,env.sender,...args);
  const cap=(await read('history_capacity',chain)).some;
  let pending=0n;
  const blocks=[];
  while(BigInt(blocks.length)<cap.written) {
    const page=await read('history_page',chain,BigInt(blocks.length),16);
    assert.equal(page.log_length,cap.written);
    assert.ok(page.blocks.length);
    for(const {id,block} of page.blocks) {
      assert.equal(id,BigInt(blocks.length));
      const body=Buffer.from(block.disclosure.value.payload);
      assert.equal(body.length,50);
      assert.equal(body.toString('hex',0,4),'43495601');
      assert.equal(body[4],chain);
      pending+=BigInt(body.readInt32BE(14));
      assert.ok(pending>=0n);
      blocks.push(block);
    }
  }
  assert.equal(pending,cap.reserved);
  if(!blocks.length) return {role,chain,cap,hash:null};
  const check=await verifier(env,image,role,chain);
  const proof=(await read('certified_tip',chain)).some;
  return {role,chain,cap,hash:hex(await check(blocks,proof))};
}
async function pause(env,value,role='governance') {
  const s=await env.call(role,env.sender,'set_dispatch_paused',value);
  assert.deepEqual({...s},{paused:value,pending_call_callbacks:0n,pending_timer_callbacks:0});
}

// The ledger is an independent witness. An upgrade cannot turn this sale
// into an inflationary one or give a Civic principal minting authority.
async function ledger({pic,config:c}) {
  const query=async (method,type,arg=IDL.encode([],[]))=>IDL.decode([type],
    await pic.queryCall({canisterId:c.token,method,arg}))[0];
  const range=IDL.Record({start:IDL.Nat,length:IDL.Nat});
  const {log_length:blocks}=await query('icrc3_get_blocks',IDL.Record({log_length:IDL.Nat}),
    IDL.encode([IDL.Vec(range)],[[]]));
  const supply=await query('icrc1_total_supply',IDL.Nat);
  const account=IDL.Record({owner:IDL.Principal,subaccount:IDL.Opt(IDL.Vec(IDL.Nat8))});
  const [mint]=await query('icrc1_minting_account',IDL.Opt(account));
  eqId(mint.owner,Principal.selfAuthenticating(new TextEncoder().encode('civic-local-unused-mint')));
  assert.deepEqual(mint.subaccount,[]);
  return {blocks,supply};
}

async function images({pic,config:c,sender},image) {
  for(const role of roles) assert.equal(await moduleHash(pic,sender,c[role]),image.wasmSha256,role);
  assert.equal(await moduleHash(pic,sender,c.token),ledgerImages['ic-icrc1-ledger.wasm.gz']);
  assert.equal(await moduleHash(pic,sender,c.icp),ledgerImages['ledger-canister.wasm.gz']);
}

// Every call here uses the selected generated client, including history
// pages. After conversion we read the entire snapshot with both clients.
async function inspect(state,image=state.baseline) {
  const env={...state.env,call:(...args)=>state.env.callImage(image,...args)};
  const gov=(...args)=>env.call('governance',env.outsider,...args);
  const swap=(...args)=>env.call('swap',env.outsider,...args);
  const {config:c,buyers,outsider,balance}=env;
  const result={stats:await gov('stats'),sale:await swap('sale'),config:await gov('config'),
    members:[],buyers:[],polls:[],journals:[],ledger:await ledger(env),
    treasury:await balance(c.token,c.governance),recipient:await balance(c.token,outsider),
    icp:await balance(c.icp,c.governance),pool:await balance(c.token,c.swap),
    grant:await gov('grant',2n),budget:await gov('budget',false)};
  for(const who of buyers) {
    const n=(await gov('member',who)).some;
    const tokens=await balance(c.token,c.governance,await gov('staking_account',who));
    assert.equal(tokens,n.stake);
    const key=await gov('motion_key',n.id);
    const exit=(await gov('stake_exit',who))?.some;
    const status=exit && (await gov('payment_status',exit.execution)).some;
    const payment=exit && (await gov('payment',exit.operation_id)).some;
    result.members.push({n,tokens,key,exit,status,payment,wallet:await balance(c.token,who)});
    result.buyers.push(await swap('buyer',who));
  }
  for(let id=1n;id<=4n;id++) result.polls.push({
    proposal:(await gov('proposal',id)).some,ballots:await gov('ballots',id,0n,128)
  });
  for(const [role,id] of domains) result.journals.push(await journal(env,image,role,id));
  return result;
}

async function wait(pic,read,id,expected='Confirmed') {
  for(let i=0;i<120;i++) {
    const row=(await read('payment_status',id)).some;
    assert.equal(row.id,id);
    if(row.status===expected) return row;
    assert.equal(row.status,'Pending');
    await pic.tick(2);
  }
  assert.fail('payment '+id+' did not reach '+expected);
}

async function file({gov,as},owner,id,action) {
  assert.equal(await as(owner,'propose','Civic KEEP '+id,action),id);
  assert.equal(await gov('continue_roll',id,0n),6n);
  assert.equal((await gov('proposal',id)).some.status,'Open');
}

export async function seed(ctx) {
  const env=await setup(ctx,{count:6});
  const {pic,config:c,buyers,outsider,call,transfer,advance,sender}=env;
  eqId(c.governance,ctx.canisterId);
  const swap=(...args)=>call('swap',outsider,...args);
  const as=(actor,...args)=>call('governance',actor,...args);
  const gov=(...args)=>as(outsider,...args);
  const [a,b,d,keyOwner,done,leaving]=buyers;
  const hasMandates=ctx.baseline.wasmSha256===baselineHash;
  const state={env,gov,swap,as,baseline:ctx.baseline,hasMandates};
  await images(env,ctx.baseline);
  assert.equal((await ledger(env)).supply,c.pool+c.reserve);
  await swap('open_sale');
  for(const who of buyers) {
    await transfer(c.icp,who,c.swap,await swap('deposit_subaccount',who),2n*UNIT);
    assert.equal(await call('swap',who,'confirm_bid'),2n*UNIT);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const settled=[];
  for(const who of buyers) settled.push(await swap('settle_buyer',who));
  await waitForSettlements(pic,swap,buyers,settled);
  await swap('launch');
  assert.equal((await gov('stats')).live,true);
  await env.handover();
  for(const who of [done,leaving]) await as(who,'start_dissolving');
  await advance(366n*DAY);
  await wait(pic,gov,await as(done,'disburse'));
  assert.equal(await as(keyOwner,'set_motion_key',0n,{some:outsider}),1n);
  const capacity=async ()=>(await gov('history_capacity',1)).some.reserved;
  assert.equal(await capacity(),1n);
  await file(state,a,1n,{tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}});
  await file(state,b,2n,{tag:'Grant',value:{icp:false,recipient:outsider,gross:UNIT}});
  await file(state,d,3n,{tag:'Upgrade',value:{app:env.app,old_hash:digest(env.wasm),
    new_hash:digest(env.candidate),args_hash:digest(new Uint8Array())}});
  for(const [owner,id] of [[a,1n],[b,2n],[d,3n]]) {
    for(const who of [a,b,d,keyOwner]) if(who!==owner) await as(who,'vote',id,true);
  }
  await advance(6n*DAY);
  for(const id of [1n,2n,3n]) assert.equal(await gov('finalize',id),'Adopted');
  await advance(DAY);
  assert.equal(await capacity(),hasMandates?6n:1n,'key and any first-attempt reservations');
  await as(keyOwner,'start_dissolving');
  await file(state,b,4n,{tag:'Motion',value:null});
  const openReserved=await capacity();
  assert.equal(openReserved,hasMandates?12n:7n);

  await pic.stopCanister({canisterId:c.token,sender});
  const blocked=await as(leaving,'disburse');
  await wait(pic,gov,blocked,'Blocked');
  await pic.startCanister({canisterId:c.token,sender});
  await advance(360n);
  await pic.tick(6);
  await pause(env,true);
  const before=await inspect(state);
  assert.deepEqual(before.polls.map(p=>p.proposal.status),['Adopted','Adopted','Adopted','Open']);
  assert.equal(before.stats.open,1n);
  for(const {proposal,ballots} of before.polls) {
    assert.equal(ballots.length,4);
    assert.equal(proposal.total,ballots.reduce((sum,b)=>sum+b.power,0n));
    assert.equal(proposal.yes,ballots.reduce((sum,b)=>sum+(b.vote===1?b.power:0n),0n));
    assert.equal(proposal.supporters,proposal.status==='Open'?1n:4n);
  }
  assert.equal(before.members[1].n.held,UNIT);
  assert.ok(before.members[3].n.unlock>0n);
  const stake=c.pool/6n-c.token_fee;
  const paid=before.members[4],pending=before.members[5];
  assert.equal(before.ledger.supply,c.pool+c.reserve-7n*c.token_fee);
  assert.equal(before.treasury,c.reserve);
  assert.equal(before.icp,6n*(2n*UNIT-c.icp_fee));
  assert.equal(before.pool,c.pool%6n);
  assert.deepEqual(before.members.slice(0,4).map(m=>m.tokens),Array(4).fill(stake));
  assert.equal(paid.status.status,'Confirmed');
  assert.equal(paid.wallet,stake-c.token_fee);
  assert.equal(paid.tokens,0n);
  assert.equal(pending.status.status,'Blocked');
  assert.equal(pending.exit.execution,blocked);
  assert.equal(pending.payment.block,null);
  assert.equal(pending.payment.gross,stake);
  assert.equal(pending.payment.attempts,1);
  assert.equal(pending.n.withdrawing,true);
  assert.equal(pending.tokens,stake);
  assert.equal(pending.wallet,0n);
  assert.equal(before.journals[0].cap.reserved,openReserved+1n);
  assert.equal(before.journals[1].cap.reserved,1n);
  seeded={...state,before,openReserved,blocked,stable:await stable(pic,c.governance)};
  return seeded;
}

async function recover(state) {
  const {env,gov,as,baseline,before,blocked,openReserved}=state;
  const {pic,config:c,buyers}=env;
  await images(env,baseline);
  assert.deepEqual(await stable(pic,c.governance),state.stable);
  assert.deepEqual(await inspect(state),before);
  // The rejected upgrade must leave dispatch paused and the approval usable.
  await assert.rejects(gov('execute_grant',2n),/ledger call unavailable/);
  assert.deepEqual(await inspect(state),before);
  await pause(env,false);
  await gov('resume_payment',blocked);
  const receipt=await wait(pic,gov,blocked);
  assert.equal(receipt.block.some,before.ledger.blocks);
  assert.equal(await as(buyers[5],'disburse'),blocked);
  await gov('resume_payment',blocked);
  await pic.tick(6);
  const after=await inspect(state);
  assert.equal(after.journals[0].cap.reserved,openReserved);
  assert.equal(after.journals[1].cap.reserved,0n);
  assert.deepEqual(after.polls,before.polls);
  assert.deepEqual(after.members.slice(0,5),before.members.slice(0,5));
  const pending=before.members[5],paid=after.members[5];
  assert.deepEqual({...paid.payment},{...pending.payment,attempts:2,
    last_attempt:paid.payment.last_attempt,block:receipt.block});
  assert.equal(paid.exit.execution,blocked);
  assert.equal(paid.exit.operation_id,pending.exit.operation_id);
  assert.deepEqual(paid.exit.block,receipt.block);
  assert.equal(paid.n.withdrawing,false);
  assert.equal(paid.tokens,0n);
  assert.equal(paid.wallet,pending.tokens-c.token_fee);
  assert.deepEqual(after.ledger,{blocks:before.ledger.blocks+1n,supply:before.ledger.supply-c.token_fee});
  console.log('Blocked KEEP verified '+stringify({hash:baseline.wasmSha256,stable:state.stable,
    operation:paid.exit.operation_id,block:receipt.block.some,recipient:paid.wallet,reserved:openReserved}));
}

export async function rollback(ctx) {
  if(ctx.expectedRejection===catalogRejection) return rejectedCatalog(ctx);
  assert.equal(ctx.expectedRejection,rejection);
  await recover(ctx.state);
  return 'Blocked withdrawal refused KEEP. All roles, certified histories, fee holds, ballots and balances survived. Dispatch remained paused until manual resume. One original transfer completed on retry.';
}

async function executeRetained(state) {
  const {env,gov,as,retained}=state;
  const {buyers,pic,config:c,balance,outsider}=env;
  const [a,b,d,keyOwner]=buyers;
  const keyId=retained.members[3].n.id;
  const frozen=retained.polls[3].ballots.find(b=>b.id===keyId);
  assert.equal(frozen.vote,0);
  assert.ok(frozen.power>0n);
  const capacity=async ()=>(await gov('history_capacity',1)).some.reserved;
  const status=async id=>(await gov('proposal',id)).some.status;
  await gov('vote_motion',4n,keyId,1n,true);
  const [signed]=await gov('ballots',4n,keyId-1n,1);
  assert.deepEqual({...signed},{...frozen,vote:1});
  assert.equal((await gov('proposal',4n)).some.yes,retained.polls[3].proposal.yes+frozen.power);
  assert.equal(await as(keyOwner,'set_motion_key',1n,null),2n);
  assert.equal((await gov('motion_key',keyId)).some.principal,null);
  if(await status(4n)==='Open') await as(d,'vote',4n,true);
  assert.equal(await status(4n),'Adopted');
  assert.equal((await gov('member',b)).some.held,0n);
  assert.equal(await capacity(),state.hasMandates?5n:0n);
  await gov('execute_fee',1n);
  assert.equal((await gov('stats')).fee,2n*UNIT);
  assert.equal((await gov('stats')).revision,1n);
  await assert.rejects(gov('execute_fee',1n),/already executed/);
  assert.equal(await capacity(),state.hasMandates?4n:0n);

  const run=await gov('execute_grant',2n);
  const grant=await wait(pic,gov,run);
  assert.equal(grant.block.some,retained.ledger.blocks);
  assert.equal((await gov('grant',2n)).some.block.some,grant.block.some);
  assert.equal(await gov('execute_grant',2n),run);
  assert.equal(await balance(c.token,c.governance),retained.treasury-UNIT);
  assert.equal(await balance(c.token,outsider),retained.recipient+UNIT-c.token_fee);
  assert.equal(await capacity(),state.hasMandates?2n:0n);

  const upgrade=()=>gov('execute_upgrade',3n,env.candidate,new Uint8Array());
  const execution=await upgrade();
  const job=async ()=>(await env.call('root',outsider,'upgrade_job',3n)).some;
  for(let i=0;i<200 && (await job()).status!=='Done';i++) await pic.tick();
  const complete=await job();
  assert.equal(complete.status,'Done');
  assert.equal(complete.execution,execution);
  assert.deepEqual(complete.spec,retained.polls[2].proposal.action.value);
  for(let i=0;i<2;i++) await gov('resume_upgrade',3n);
  await assert.rejects(upgrade(),/already executed/);
  assert.equal(await capacity(),0n);
  assert.deepEqual(await env.status(),digest(env.candidate));
  assert.equal(await env.counter(),7);
  assert.equal(await env.queryTarget('release_marker'),2);
  assert.equal(await env.queryTarget('dispatch_paused'),false);
  assert.deepEqual((await pic.getControllers(env.app)).map(p=>p.toText()),[c.root.toText()]);

  await as(keyOwner,'stop_dissolving');
  assert.equal((await gov('member',keyOwner)).some.unlock,0n);
  await file(state,a,5n,{tag:'Motion',value:null});
  assert.equal((await gov('proposal',5n)).some.fee,2n*UNIT);
  await assert.rejects(gov('vote_motion',5n,keyId,1n,true),/key|revision/);
  await as(keyOwner,'vote',5n,true);
  if(await status(5n)==='Open') await as(d,'vote',5n,true);
  assert.equal(await status(5n),'Adopted');
  assert.equal((await gov('member',a)).some.held,0n);
  assert.equal(await capacity(),0n);
  return {grant:grant.block.some,execution};
}

// Exercise the old client against either a successful conversion or a
// rolled-back installation. Require new blocks in all three role histories.
async function useOriginalClient(state) {
  const {env,gov,swap,retained}=state;
  const {pic,config:c,balance,transfer,outsider}=env;
  assert.deepEqual(await inspect(state),retained);
  assert.deepEqual(await env.status(),digest(env.wasm));
  assert.equal(await env.counter(),7);
  await assert.rejects(gov('claim',366n*DAY),/stake out of range/);
  // A stale client can lose a reply on either side of KEEP.
  for(const i of [4,5]) {
    const {exit,status}=retained.members[i];
    assert.equal(await state.as(env.buyers[i],'disburse'),exit.execution);
    await gov('resume_payment',exit.execution);
    assert.deepEqual((await gov('payment_status',exit.execution)).some,status);
  }
  await pic.tick(6);
  assert.deepEqual(await ledger(env),retained.ledger);
  const wallet=await balance(c.icp,outsider);
  const account=await swap('deposit_subaccount',outsider);
  await transfer(c.icp,outsider,c.swap,account,UNIT);
  const refund=await wait(pic,swap,await swap('refund'));
  assert.equal(await balance(c.icp,c.swap,account),0n);
  assert.equal(await balance(c.icp,outsider),wallet-2n*c.icp_fee);
  const receipts=await executeRetained(state);
  await env.advance(8n*DAY);
  await pic.tick(8);
  const post=await inspect(state);
  assert.deepEqual(post.polls.map(p=>p.proposal.status),['Executed','Executed','Executed','Adopted']);
  assert.equal(post.stats.open,0n);
  assert.deepEqual(post.members.slice(4),retained.members.slice(4));
  assert.deepEqual(post.members.map(m=>m.tokens),retained.members.map(m=>m.tokens));
  assert.deepEqual(post.ledger,{blocks:retained.ledger.blocks+1n,supply:retained.ledger.supply-c.token_fee});
  for(const [i,row] of post.journals.entries()) {
    assert.equal(row.cap.reserved,0n);
    assert.ok(row.hash,'missing certified history for '+row.role+'/'+row.chain);
    assert.ok(row.cap.written>retained.journals[i].cap.written);
  }
  return {post,receipts:{...receipts,refund:refund.block.some}};
}

async function rejectedCatalog({state,candidate,baseline}) {
  const {env,gov,retained,upgradeArg}=state;
  const {pic,sender,config:c}=env;
  assert.equal(baseline.wasmSha256,unsupportedHash);
  await images(env,baseline);
  assert.deepEqual(await inspect(state),retained);
  const rejected=['governance']; // checked by the CLI
  for(const role of ['swap','root']) {
    const before=await stable(pic,c[role]);
    await assert.rejects(keepImage(pic,sender,c[role],candidate,upgradeArg),new RegExp(catalogRejection));
    assert.deepEqual(await stable(pic,c[role]),before);
    assert.deepEqual(await inspect(state),retained);
    rejected.push(role);
  }
  await images(env,baseline);
  await assert.rejects(gov('execute_grant',2n),/ledger call unavailable/);
  for(const role of roles) await pause(env,false,role);
  const {post,receipts}=await useOriginalClient(state);
  await images(env,baseline);
  console.log('Catalog rollback verified '+stringify({baseline:baseline.wasmSha256,
    candidate:candidate.wasmSha256,rejected,...receipts,ledger:post.ledger,journals:post.journals}));
  return 'All three old roles rejected an incompatible catalog and retained their balances, votes and history. After manual resume the old client completed all three approvals, a motion and an ICP refund.';
}

async function useSuccessorClient(state,image,post) {
  const {env,gov}=state;
  const {pic,config:c,buyers,balance,callImage}=env;
  const owner=buyers[0];
  const next=(...args)=>callImage(image,'governance',owner,...args);
  const old=post.members[0].n;
  const primary=await gov('staking_account',owner);
  assert.deepEqual((await next('neuron_account',old.id)).some,primary);
  assert.deepEqual(await next('my_neurons',0n,128n),[old]);
  // Both paid generations must survive the conversion, even if a member
  // retries from a stale V2 client which never saw the V1 payment.
  for(const i of [4,5]) {
    const {n,exit}=post.members[i];
    assert.deepEqual((await next('neuron_exit',n.id)).some,exit);
    await assert.rejects(callImage(image,'governance',buyers[i],'disburse_neuron',
      n.id,null,0n,null),/stale withdrawal generation/);
  }
  // The pre-upgrade and newly completed motion cannot create an entitlement.
  const maturity=(await next('maturity',old.id)).some;
  assert.equal(maturity.free,0n);
  assert.equal(maturity.staked,0n);
  assert.deepEqual(maturity.pending,[]);
  await assert.rejects(next('disburse_maturity',old.id,100,0n,null),/voting rewards inactive/);
  const gross=20n*UNIT;
  const memo=701n;
  for(const role of ['swap','root']) {
    await assert.rejects(callImage(image,role,owner,'split_neuron',old.id,gross,memo),/wrong role/);
  }
  const split=()=>next('split_neuron',old.id,gross,memo);
  const id=await split();
  const paid=await wait(pic,gov,id);
  const receipt=(await next('split_status',owner,memo)).some;
  assert.equal(receipt.execution,id);
  assert.equal(receipt.operation_id,paid.operation_id);
  assert.equal(receipt.status,'Confirmed');
  assert.equal(receipt.parent,old.id);
  assert.equal(receipt.child,7n);
  assert.equal(receipt.gross,gross);
  assert.equal(receipt.fee,c.token_fee);
  assert.equal(receipt.block.some,post.ledger.blocks);
  assert.deepEqual(receipt.block,paid.block);
  // Read new rows with the original client too. member(owner) remains
  // the primary. A later split must leave old ballot weights untouched.
  const parent=(await gov('member',owner)).some;
  const child=(await gov('get_neuron',receipt.child)).some;
  assert.deepEqual({...parent},{...old,stake:old.stake-gross});
  assert.deepEqual(child.owner,old.owner);
  assert.equal(child.delay,old.delay);
  assert.equal(child.since,old.since);
  assert.equal(child.stake,gross-c.token_fee);
  assert.deepEqual(await next('my_neurons',0n,128n),[parent,child]);
  const account=(await next('neuron_account',child.id)).some;
  const nonce=Buffer.alloc(8);
  nonce.writeBigUInt64BE(memo);
  const expected=createHash('sha256').update('\x0cneuron-stake')
    .update(owner.toUint8Array()).update(nonce).digest('hex');
  assert.equal(hex(account),expected);
  assert.notDeepEqual(account,primary);
  assert.equal(await balance(c.token,c.governance,account),child.stake);
  assert.equal(await balance(c.token,c.governance,primary),parent.stake);
  const payment=(await gov('payment',paid.operation_id)).some;
  assert.deepEqual(payment.from,primary);
  assert.deepEqual(payment.sub,account);
  assert.deepEqual(payment.to,c.governance.toUint8Array());
  assert.equal(payment.gross,gross);
  assert.equal(payment.fee,c.token_fee);
  assert.equal(await split(),id);
  const afterSplit=await ledger(env);
  assert.deepEqual(afterSplit,{blocks:post.ledger.blocks+1n,supply:post.ledger.supply-c.token_fee});
  // A migrated member can dissolve the new position independently and
  // withdraw a portion to a chosen ICRC subaccount. Retry must not repay.
  const portion=5n*UNIT;
  const sub=Array(32).fill(7);
  const recipient={some:{owner:env.outsider,subaccount:{some:sub}}};
  const withdraw=()=>next('disburse_neuron',child.id,{some:portion},0n,recipient);
  await assert.rejects(withdraw(),/stake locked/);
  await next('start_dissolving_neuron',child.id);
  await env.advance(child.delay+1n);
  assert.equal(await balance(c.token,env.outsider,sub),0n);
  const partial=await wait(pic,gov,await withdraw());
  assert.equal(partial.block.some,afterSplit.blocks);
  const exit=(await next('neuron_exit',child.id)).some;
  assert.equal(exit.execution,partial.id);
  assert.equal(exit.generation,1n);
  assert.equal(exit.block.some,partial.block.some);
  await assert.rejects(withdraw(),/stale withdrawal generation/);
  assert.equal(await balance(c.token,env.outsider,sub),portion-c.token_fee);
  assert.equal(await balance(c.token,c.governance,account),child.stake-portion);
  assert.equal((await gov('get_neuron',child.id)).some.stake,child.stake-portion);
  assert.deepEqual((await gov('member',owner)).some,parent);
  await env.advance(2n);
  await pic.tick(8);
  const final=await inspect(state);
  assert.deepEqual(await inspect(state,image),final);
  assert.deepEqual(final.polls,post.polls);
  assert.deepEqual(final.ledger,{blocks:afterSplit.blocks+1n,supply:afterSplit.supply-c.token_fee});
  for(const j of final.journals) assert.equal(j.cap.reserved,0n);
  return {split:receipt,partial:exit,ledger:final.ledger,journals:final.journals};
}

export async function verify({state,current,baseline}) {
  const {env,retained,upgradeArg}=state;
  const {pic,sender,config:c,callImage}=env;
  assert.equal(baseline.wasmSha256,baselineHash);
  // The CLI upgrades governance. Install exactly the same bytes and
  // nonzero launch arguments on both other paused, populated roles.
  for(const role of ['swap','root']) await keepImage(pic,sender,c[role],current,upgradeArg);
  await images(env,current);
  for(const role of roles) {
    assert.deepEqual({...await callImage(current,role,sender,'reward_parameters')},disabled);
    assert.deepEqual(await callImage(current,role,sender,'config'),retained.config);
    assert.equal(await callImage(current,role,sender,'custody_origins'),null);
  }
  assert.equal(await callImage(current,'root',sender,'app_custody',env.app),null);
  await assert.rejects(callImage(current,'root',env.outsider,'resume_return',env.app),/legacy app custody/);
  assert.deepEqual((await pic.getControllers(env.app)).map(p=>p.toText()),[c.root.toText()]);
  assert.deepEqual(await inspect(state,current),retained);
  // No manual unpause follows the drained KEEPs.
  const {post,receipts}=await useOriginalClient(state);
  assert.deepEqual(await inspect(state,current),post);
  assert.equal(await callImage(current,'root',sender,'app_custody',env.app),null);
  const added=await useSuccessorClient(state,current,post);
  await images(env,current);
  console.log('Drained KEEP verified '+stringify({baseline:baselineHash,candidate:current.wasmSha256,
    retained:sha(stringify(retained)),oldClientMethods:baseline.descriptor.methods.length,
    newClientMethods:current.descriptor.methods.length,upgradeArgHash:sha(upgradeArg),
    offeredRate:requested.initial_reward_rate_basis_points,retainedRate:disabled.initial_reward_rate_basis_points,
    ...receipts,...added}));
  return 'Governance, swap and root resumed automatically. Both clients verified retained data. The old client exercised votes, exits, approvals and a refund. The new client split a retained stake and partially withdrew the child once. Nonzero launch settings could not enable issuance.';
}
