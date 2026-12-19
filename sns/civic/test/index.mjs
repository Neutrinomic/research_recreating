import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {walletIndex} from '../examples/index.mjs';
import {launch,at} from './sns-rewards.mjs';
import {key} from './launch.mjs';
import {paid} from './merge.mjs';
import {UNIT} from './harness.mjs';
export {args} from './harness.mjs';

export async function catchUp(env) {
  const idx=walletIndex(env.pic,env.config);
  for(let turn=0;turn<40;turn++) {
    if(await idx.status()===await idx.length()) return idx;
    await env.advance(11n);
    await env.pic.tick(12);
  }
  assert.fail('CIV index did not catch up');
}

export async function seed(ctx) {
  const env=await launch(ctx,{count:4,archive:true});
  const {config:c,pic,sender,read,call,buyers:[a,b],outsider:x,as,id,transfer,balance}=env;
  const dir=await call('root',x,'list_sns_canisters');
  for(const name of ['governance','root','swap','icp','ledger'])
    assert.equal(key(dir[name]),key(c[name==='ledger'?'token':name]));
  assert.deepEqual(dir.dapps.map(key),c.apps.map(key));
  assert.equal(key(dir.index.some),key(c.index));
  for (const role of ['governance','swap','root'])
    assert.equal(key((await call(role,x,'token_index')).some),key(c.index));
  await assert.rejects(read('list_sns_canisters'),/wrong Civic query role/);
  const api=await catchUp(env);
  assert.ok(await api.bound());
  assert.equal(key(await api.indexId()),key(c.index));
  assert.equal(key(await api.ledgerId()),key(c.token));
  const stake=Uint8Array.from((await read('neuron_account',id(a))).some);
  const view=await api.observe(c.governance,{bytes:stake});
  assert.equal(view.state,'synchronized');
  assert.equal(view.live,(await read('get_neuron',id(a))).some.stake);
  assert.equal(view.rows.length,1);
  assert.equal(view.rows[0].transaction.transfer[0].amount,view.live);
  const zero=Buffer.alloc(32), first=Buffer.alloc(32,1), max=Buffer.alloc(32,255);
  const distribution=await api.transactions(c.swap);
  assert.equal(distribution.oldest,0n);
  assert.equal(distribution.rows.at(-1).id,0n);
  assert.equal(distribution.rows.at(-1).transaction.mint[0].amount,c.pool);
  for (const options of [{limit:0n},{before:0n}]) {
    const p=await api.transactions(c.swap,options);
    assert.deepEqual(p.rows,[]);
    assert.equal(p.oldest,0n);
  }
  assert.deepEqual((await api.transactions(c.swap,{before:1n})).rows.map(r=>r.id),[0n]);
  await assert.rejects(api.observe(a,{before:1n<<64n}),/unsigned/);
  await assert.rejects(api.observe(a,{bytes:Buffer.alloc(31)}),/32 bytes/);
  const empty=await api.observe(x);
  assert.deepEqual([empty.state,empty.live,empty.oldest,empty.rows],['synchronized',0n,undefined,[]]);
  assert.equal((await walletIndex(pic,{...c,index:null}).observe(a)).state,'unindexed');
  assert.equal((await walletIndex(pic,{...c,index:c.swap}).observe(a)).state,'binding mismatch');
  const before=await read('stats');
  for(const icp of [false,true]) await assert.rejects(as(a,'propose','Index payment',
    {tag:'Grant',value:{icp,recipient:c.index,gross:UNIT}}),/protected grant recipient|invalid grant/);
  assert.deepEqual(await read('stats'),before);
  await as(a,'start_dissolving');
  await at(pic,(await read('get_neuron',id(a))).some.unlock+1n);
  for(const subaccount of [null,{some:Array.from(first)}]) {
    await assert.rejects(as(a,'disburse_neuron',id(a),null,0n,{some:{owner:c.index,subaccount}}),/protected/);
  }
  await pic.stopCanister({canisterId:c.index,sender});
  const execution=await as(a,'disburse_neuron',id(a),{some:20n*UNIT},0n,null);
  const receipt=await paid(env,execution);
  const payout=20n*UNIT-c.token_fee;
  const down=await api.observe(a);
  assert.deepEqual(down,{state:'history unavailable',live:payout});
  assert.equal(await balance(c.token,a),payout);
  assert.equal((await read('payment',receipt.operation_id)).some.attempts,1);
  await assert.rejects(as(a,'disburse_neuron',id(a),{some:20n*UNIT},0n,null),/stale/);
  await pic.startCanister({canisterId:c.index,sender});
  const lag=await api.observe(a);
  assert.ok(['behind','synchronized'].includes(lag.state));
  const moved=[];
  const send=async(to,sub=[])=>moved.unshift(await transfer(c.token,a,to,sub,UNIT));
  await send(b); await send(a,first); await send(a,max); await send(a,zero);
  await catchUp(env);
  const ids=[...moved,receipt.block.some];
  const newest=await api.observe(a,{limit:2n});
  assert.equal(newest.state,'synchronized');
  assert.equal(newest.live,payout-3n*UNIT-4n*c.token_fee);
  assert.equal(await api.indexedBalance(a,zero),newest.live);
  assert.equal(newest.rows[0].transaction.transfer[0].fee[0],c.token_fee);
  assert.equal(newest.next,ids[1]);
  await send(b);
  await catchUp(env);
  let page=newest;
  const walk=[];
  for(let pass=0;pass<4;pass++) {
    walk.push(...page.rows.map(row=>row.id));
    if(page.next===null) break;
    page=await api.observe(a,{before:page.next,limit:2n});
    assert.equal(page.state,'synchronized');
  }
  assert.deepEqual(walk,ids);
  assert.equal(page.next,null);
  assert.equal(page.rows.at(-1).transaction.transfer[0].amount,payout);
  assert.equal((await api.observe(a)).rows[0].id,moved[0]);
  assert.deepEqual((await api.subaccounts(a)).map(key),[zero,first,max].map(key));
  assert.deepEqual((await api.observe(a,{listing:true,after:first})).accounts.map(key),[key(max)]);
  assert.deepEqual(await api.subaccounts(a,max),[]);
  assert.equal((await api.observe(a,{bytes:max})).live,UNIT);
  const length=await api.length();
  const head=await api.blocks(0n,2n);
  assert.equal(head.chain_length,length);
  assert.equal(head.blocks.length,2);
  assert.ok(head.blocks[0].Map.length);
  assert.deepEqual((await api.blocks(length,2n)).blocks,[]);
  assert.deepEqual(await api.collectors(),[]);
  const archives=await api.archives();
  assert.ok(archives.length && archives[0].start===0n);
  assert.ok(archives[0].end>=receipt.block.some);
  assert.deepEqual(await api.archives(archives.at(-1).canister_id),[]);
  // Controlled changes at read boundaries. All other replies come from
  // the installed images, including the ledger and the initial pin checks.
  for(const [method,n,result,state] of [
    ['ledger_id',2,IDL.encode([IDL.Principal],[c.icp]),'binding mismatch'],
    ['icrc3_get_blocks',2,IDL.encode([IDL.Record({log_length:IDL.Nat})],[{log_length:length+1n}]),'changed during read'],
    ['status',0,IDL.encode([IDL.Record({num_blocks_synced:IDL.Nat})],[{num_blocks_synced:length+1n}]),'inconsistent'],
    ['icrc1_balance_of',2,IDL.encode([IDL.Nat],[0n]),'inconsistent'],
    ['get_account_transactions',1,Uint8Array.of(0),'history unavailable'],
  ]) {
    let calls=0;
    const client=walletIndex({queryCall:req=> {
      if(req.method===method && (++calls===n || n===0)) return result;
      return pic.queryCall(req);
    }},c);
    const resultPage=await client.observe(a);
    assert.equal(resultPage.state,state,method);
    assert.equal(resultPage.rows,undefined);
    assert.equal(resultPage.live,await balance(c.token,a));
  }
  await pic.stopCanister({canisterId:c.token,sender});
  assert.deepEqual(await api.observe(a),{state:'ledger unavailable',live:null});
  await pic.startCanister({canisterId:c.token,sender});
  console.log('CIV wallet index verified', JSON.stringify({methods:7,readControls:5,blocks:Number(length),
    receipt:String(receipt.block.some),olderRows:walk.length,archiveEnd:Number(archives[0].end),subaccounts:3,
    outage:down.state,afterRestart:lag.state,settled:newest.state}));
}
