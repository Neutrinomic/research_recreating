// A member can select a wallet or subaccount. The five service principals
// cannot return ordinary incoming funds. Refuse before credit changes.
export {args} from './harness.mjs';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {DAY, UNIT, setup} from './harness.mjs';
import {key, subaccount, waitForSettlements} from './launch.mjs';
import {readNat} from './ledgers.mjs';

const parameters = {round_duration_seconds:DAY, reward_rate_transition_duration_seconds:0n,
  initial_reward_rate_basis_points:500n, final_reward_rate_basis_points:500n};
const initialSupply=7_305_000_000n;
const amount=800_000n; // Four days at 5% divided evenly among five voters.
const sub=Array(32).fill(0x71);
const zero=Array(32).fill(0);
const some=value=>({some:value});
const dest=(owner,bytes)=>some({owner,subaccount:bytes.length?some(bytes):null});
const print=(value)=>console.log(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));

export async function seed(ctx) {
  const {config:c,pic,buyers,outsider,call,transfer,balance}=await setup(ctx,{
    count:5,min_bid:3n*UNIT,cap:15n*UNIT,pool:60n*UNIT,
    reserve:initialSupply+5n*10_000n-60n*UNIT,rewards:parameters,
  });
  const as=(who,...args)=>call('governance',who,...args);
  const read=(...args)=>as(outsider,...args);
  const swap=(...args)=>call('swap',outsider,...args);
  const civ=(to,bytes=[])=>balance(c.token,to,bytes);
  const supply=()=>readNat(pic,c.token,'icrc1_total_supply');
  const at=async seconds=>{
    assert.ok(BigInt(Math.floor(await pic.getTime()/1000))<=seconds);
    await pic.setTime(Number(seconds)*1000);
    await pic.tick(40);
  };
  await swap('open_sale');
  for(const owner of buyers){
    await transfer(c.icp,owner,c.swap,await swap('deposit_subaccount',owner),c.max_bid);
    assert.equal(await call('swap',owner,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const executions=[];
  for(const owner of buyers) executions.push(await swap('settle_buyer',owner));
  await waitForSettlements(pic,swap,buyers,executions);
  await swap('launch');
  assert.equal(await supply(),initialSupply);
  const poll=await as(buyers[0],'propose','Local participation',{tag:'Motion',value:null});
  assert.equal(await read('continue_roll',poll,0n),5n);
  for(const user of buyers.slice(1)) await as(user,'vote',poll,true);
  const decision=(await read('proposal',poll)).some;
  assert.equal(decision.status,'Adopted');
  await at(decision.deadline);
  for(let i=0;i<32;i++){
    const s=await read('settle_rewards');
    if(s.round===4n&&s.phase==='Idle') break;
    await pic.tick(4);
  }
  assert.equal((await read('reward_status')).total_distributed,amount*5n);
  const targets=[
    ['CIV default',c.token,[]],['CIV sub',c.token,sub],
    ['ICP default',c.icp,[]],['ICP sub',c.icp,sub],
    ['regular recipient',outsider,sub],
  ];
  const rows=[];
  for(const [i,[name,to,bytes]] of targets.entries()){
    const who=buyers[i], id=(await read('member',who)).some.id;
    const maturity=async()=>(await as(who,'maturity',id)).some;
    const vault=()=>civ(c.governance,subaccount('stake',who));
    const recipient=()=>civ(to,bytes);
    const exit=()=>read('neuron_exit',id);
    const seat=async()=>(await read('get_neuron',id)).some;
    assert.equal(await recipient(),0n);
    assert.equal((await maturity()).free,amount);
    assert.equal((await seat()).stake,await vault());
    assert.equal(await exit(),null);
    rows.push({name,who,id,to,bytes,maturity,vault,recipient,exit,seat,ledger:i<4});
  }
  const unused=Principal.selfAuthenticating(new TextEncoder().encode('civic-local-unused-mint'));
  const protectedAccounts=[
    ['governance',c.governance,[]],['governance issuer',c.governance,Array(32).fill(0x52)],
    ['root',c.root,[]],['root sub',c.root,sub],['swap',c.swap,[]],['swap sub',c.swap,sub],
    ['unused issuer',unused,[]],['unused issuer zero',unused,zero],
    ['anonymous',Principal.anonymous(),[]],['management',Principal.managementCanister(),[]],
    ['short subaccount',outsider,[1]],
  ];
  async function snapshot(row){
    const history=await Promise.all([1,2,3,4,5].map(i=>read('history_capacity',i)));
    return {history,maturity:await row.maturity(),exit:await row.exit(),seat:await row.seat(),
      vault:await row.vault(),wallet:await civ(row.who),supply:await supply(),
      recipients:await Promise.all(rows.map(r=>r.recipient())),payments:await read('payments',1n,64)};
  }
  const mismatches=[];
  async function request(row,kind,[name,to,bytes],expectRefusal){
    const before=await snapshot(row);
    const recipient=dest(to,bytes);
    const ask=kind==='maturity'
      ?()=>as(row.who,'disburse_maturity',row.id,100,before.maturity.revision,recipient)
      :()=>as(row.who,'disburse_neuron',row.id,some(UNIT),0n,recipient);
    let response;
    try{response=await ask();}
    catch(error){
      assert.match(error.message,bytes.length===1?/subaccount must have 32 bytes/:/invalid or protected payout account/);
      assert.deepEqual(await snapshot(row),before,kind+' refusal changed state for '+name);
      print({kind,name,refused:error.message,unchanged:true});
      if(!expectRefusal) mismatches.push(kind+' unexpectedly refused '+name);
      return false;
    }
    if(expectRefusal) mismatches.push(kind+' admitted '+name);
    assert.equal(name,row.name,'unexpectedly accepted existing control '+name);
    if(kind==='maturity'){
      const m=await row.maturity();
      assert.equal(m.free,0n);
      assert.equal(m.pending.length,1);
      const pending=m.pending[0];
      assert.equal(pending.amount,amount);
      assert.equal(pending.request,response);
      assert.equal(key(pending.to),key(to));
      assert.equal(key(pending.sub),key(bytes));
      assert.equal(pending.due,decision.deadline+7n*DAY);
      assert.equal(await row.recipient(),0n);
      assert.equal(await supply(),initialSupply);
      row.request=response;
    }else{
      row.execution=response;
      row.beforeStake=before;
    }
    return true;
  }
  const blocks=new Set();
  async function paid(row,kind,execution){
    for(let i=0;i<120;i++){
      const state=(await read('payment_status',execution)).some;
      if(state.status==='Pending'){await pic.tick(4);continue;}
      assert.equal(state.status,'Confirmed');
      const p=(await read('payment',state.operation_id)).some;
      assert.equal(p.failed,false);
      assert.equal(key(p.ledger),key(c.token));
      assert.equal(key(p.to),key(row.to));
      assert.equal(key(p.sub),key(row.bytes));
      assert.equal(p.gross,kind==='maturity'?amount:UNIT);
      assert.equal(p.fee,kind==='maturity'?0n:c.token_fee);
      assert.equal(typeof p.block.some,'bigint');
      assert.ok(!blocks.has(p.block.some));
      blocks.add(p.block.some);
      const after=await row.recipient();
      const before=kind==='maturity'?0n:row.beforeStake.recipients[rows.indexOf(row)];
      assert.equal(after-before,p.gross-p.fee);
      print({kind,name:row.name,owner:row.to.toText(),block:p.block.some,before,after,fee:p.fee,
        revision:(await row.maturity()).revision,generation:(await row.exit())?.some.generation??0n});
      return;
    }
    assert.fail('payment did not complete');
  }

  for(const address of protectedAccounts) await request(rows[0],'maturity',address,true);
  for(const [i,row] of rows.entries()) await request(row,'maturity',targets[i],row.ledger);
  await at(decision.deadline+7n*DAY);
  for(const row of rows){
    if(row.request===undefined) continue;
    const m=await row.maturity();
    const execution=m.latest?.some.execution??m.pending[0]?.execution?.some??await read('finalize_maturity',row.id);
    await paid(row,'maturity',execution);
    const settled=await row.maturity();
    assert.equal(settled.free,0n);
    assert.equal(settled.pending.length,0);
    assert.equal(settled.latest.some.request,row.request);
  }
  const afterMint=initialSupply+BigInt(blocks.size)*amount;
  assert.equal(await supply(),afterMint);
  let unlock=0n;
  for(const row of rows){
    await as(row.who,'start_dissolving');
    const t=(await row.seat()).unlock;
    if(t>unlock) unlock=t;
  }
  await at(unlock);
  for(const address of protectedAccounts) await request(rows[0],'stake',address,true);
  let debits=0n;
  for(const [i,row] of rows.entries()){
    if(!await request(row,'stake',targets[i],row.ledger)) continue;
    await paid(row,'stake',row.execution);
    assert.equal((await row.exit()).some.generation,1n);
    assert.equal((await row.seat()).stake,row.beforeStake.seat.stake-UNIT);
    assert.equal(await row.vault(),row.beforeStake.vault-UNIT);
    debits++;
  }
  assert.equal(await supply(),afterMint-debits*c.token_fee);
  assert.deepEqual(mismatches,[]);
  for(const row of rows){
    const denied=row.ledger;
    assert.equal(await row.recipient(),denied?0n:amount+UNIT-c.token_fee);
    if(denied){
      assert.equal(await row.exit(),null);
      assert.equal((await row.maturity()).free,amount);
      assert.equal((await row.maturity()).pending.length,0);
    }
  }
  assert.equal(blocks.size,2);
  print({uniqueBlocks:blocks.size,afterMint,afterWithdrawals:await supply()});
}
