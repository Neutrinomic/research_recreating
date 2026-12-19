// Fresh PocketIC fixture only. Only setup and the separate owner recovery
// use pool or ledger writes. The streaming adapter admits queries and status.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline,intent,ledger,named,waitFor} from '../../test/rehearse.mjs';
import {inspectPool,bytes,text} from '../refunds/inventory.mjs';
import {reviewChunk} from './stream.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const {pic,canisterId:pool,baseline,sender}=ctx;
  const registry=named('stream-registry'),creator=named('stream-creator'),creation=43n;
  const key=randomBytes(32);
  const larger=baseline.wasmSha256==='688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0';
  if (!larger) assert.equal(baseline.wasmSha256,'562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1');
  const extra=larger?80:0;
  const as=owner=>(method,...args)=>ctx.callAs(owner,baseline,method,...args);
  const admin=as(sender),manager=as(registry);
  const sorted=[await ledger(ctx,pool,2n),await ledger(ctx,pool,3n)];
  if (text(sorted[0].id)>text(sorted[1].id)) sorted.reverse();
  const [a,b]=sorted;
  const fees={fee0:a.fee,fee1:b.fee},expires=await deadline(pic);
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  assert.equal(await manager('activate_pool',creation,bytes(creator),bytes(a.id),bytes(b.id),
    a.fee,b.fee,3000,60,[0n,1n<<32n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  const subnet=await pic.getCanisterSubnetId(pool);
  const network=createHash('sha256').update(new Uint8Array(await pic.getPubKey(subnet))).digest('hex');
  const status=async()=>{
    const arg=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:pool}]);
    const response=await pic.updateCall({sender,targetSubnetId:subnet,canisterId:Principal.managementCanister(),
      method:'canister_status',arg});
    const [s]=IDL.decode([IDL.Record({version:IDL.Nat64,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
      settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
      status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})],response);
    return {pool:text(pool),version:s.version,running:'running' in s.status,
      wasm:Buffer.from(s.module_hash[0]).toString('hex'),controllers:s.settings.controllers.map(text)};
  };
  const client={network,principal:text(sender),canisterId:text(pool),wasm:baseline.wasmSha256,status,
    async query(name,...args) {
      assert.equal(baseline.wire[name].mode,'query');
      return {pool:text(pool),value:await admin(name,...args)};
    }};
  const scope=async()=>{
    const h=await admin('operator_health');
    return {registry:text(registry),pool:text(pool),creator:text(creator),creation,
      ledgers:sorted.map(t=>text(t.id)),tier:3000,spacing:60,network,wasm:baseline.wasmSha256,
      controller:text(sender),controllers:[text(sender)],revision:h.records,version:h.version};
  };
  await assert.rejects(reviewChunk(await scope(),client,{key}),/Original retired/);
  const lp=named('stream-lp'),dust=named('stream-dust'),late=named('stream-late');
  const deposit=async(owner,id,asset,amount)=>{
    const t=sorted[asset],wallet=as(owner);
    await t.mint(owner,amount+2n*t.fee);
    await t.approve(owner,amount+t.fee);
    assert.equal(await wallet('submit',intent(id,4,amount,{...fees,expires,zero_for_one:asset===0})),0);
    assert.equal((await waitFor(pic,wallet,id)).funding.state,4);
  };
  for (let i=1;i<=13;i++) await deposit(alice,i,1,20n);
  await deposit(bob,1,0,44n);
  await deposit(lp,1,0,3000n*BigInt(1+extra));
  const base={lower:0,upper:0,desired0:0n,desired1:0n,liquidity:[],minimum0:0n,minimum1:0n,
    other:bytes(Principal.anonymous()),limit:0,order:0n,...fees,expires,subaccount:[]};
  assert.equal(await as(lp)('liquidity',{...base,id:2n,op:1,position:0n,lower:60,upper:180,desired0:3000n}),0);
  await waitFor(pic,as(lp),2n);
  assert.equal(await as(lp)('liquidity',{...base,id:3n,op:7,position:1n,limit:120}),0);
  await waitFor(pic,as(lp),3n);
  for (let i=0;i<extra;i++) {
    const id=BigInt(i+4);
    assert.equal(await as(lp)('liquidity',{...base,id,op:1,position:0n,lower:60,upper:180,desired0:3000n}),0);
    assert.equal((await as(lp)('operation',id)).settled,true);
  }
  await a.mint(dust,3n*a.fee);
  await a.stage(dust,2n*a.fee);
  assert.equal(await as(dust)('submit',intent(1,3,2n*a.fee,{...fees,expires})),0);
  await waitFor(pic,as(dust),1n);
  assert.equal(await manager('retire_pool',creation),true);
  await assert.rejects(as(alice)('retirement_inventory',creation,0n,0n,16),/controller required/);
  await a.fault(1);
  assert.equal(await as(bob)('submit',intent(2,5,44n,{...fees,expires})),0);
  assert.equal((await waitFor(pic,as(bob),2n)).output.state,5);
  await b.fault(2);
  assert.equal(await as(alice)('submit',intent(14,5,200n,{...fees,expires,zero_for_one:false})),0);
  await waitFor(pic,as(alice),14n,r=>r.output.state===3);
  assert.equal(await b.balance(alice),200n-b.fee);
  await a.mint(late,77n+a.fee);
  await a.stage(late,77n);
  await a.fault(2);
  assert.equal((await as(late)('return_staged',bytes(a.id),1n,77n,a.fee,expires)).state,2);
  await pic.tick(12);

  const first=await scope();
  const paused=await reviewChunk(first,client,{key,maxPages:1});
  assert.equal(paused.state,'paused');
  assert.equal(paused.progress.consumed,16);
  assert.equal(paused.canClear,false);
  assert.equal('available' in paused,false);
  const original=await inspectPool(first,admin,{limit:2});
  const readAll=async (target,checkpoint=null)=>{
    for (let turn=0;turn<36;turn++) {
      const row=await reviewChunk(target,client,{key,maxPages:1,checkpoint});
      assert.equal(row.canClear,false);
      if (row.state==='complete') return row;
      checkpoint=row.checkpoint;
    }
    assert.fail('Unexpected page count');
  };
  const result=await readAll(first,paused.checkpoint);
  const values=Object.values(original.owners);
  const sum=field=>[0,1].map(i=>values.reduce((n,r)=>n+r[field][i],0n));
  for (const field of ['available','reserved','dust']) assert.deepEqual(result[field],sum(field));
  for (const field of ['inventory','protocol','fees']) assert.deepEqual(result[field],original[field]);
  assert.deepEqual([result.owners,result.operations,result.positions].map(BigInt),original.counts);
  assert.deepEqual([result.owners,result.operations,result.positions,result.orders,result.pending],[4,20+extra,1+extra,1,1]);
  assert.deepEqual(result.reserved,[0n,200n]);
  assert.deepEqual(result.dust,[a.fee,0n]);
  assert.deepEqual(result.releasedPayoutHistory,[44n,0n]);
  assert.deepEqual(result.returns,{open:1,foreign:0,pairedGross:[77n,0n],disputed:0});
  assert.deepEqual(result.progress.pages,{inventory:larger?12:2,obligations:1,returns:5});
  assert.deepEqual(first,await scope());
  assert.deepEqual(await reviewChunk(first,client,{key}),result);

  const block=(await b.history()).log_length-1n;
  assert.equal(await as(alice)('reconcile_at',14n,1,block),true);
  await waitFor(pic,as(alice),14n);
  await pic.tick(8);
  const next=await scope();
  assert.ok(next.revision>first.revision);
  await assert.rejects(readAll(first,paused.checkpoint),/changed/);
  await assert.rejects(readAll(next,paused.checkpoint),/another review/);
  const settled=await readAll(next);
  assert.deepEqual(settled.grossPaid,[0n,200n]);
  assert.deepEqual(settled.reserved,[0n,0n]);
  assert.equal(settled.returns.open,1);
  assert.equal(await b.balance(alice),200n-b.fee);
  assert.equal(await a.balance(late),77n-a.fee);
  await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[sender,bob]});
  await assert.rejects(readAll(next),/Controller/);
  console.log(larger?'Candidate11':'Candidate10','matched existing inventory over 4 owners,',result.operations,
    'operations,',result.positions,'positions, one order and 5 recovery pages.');
  console.log('Confirmed 200 gross reserved then paid once, 44 released, fee-sized dust and 77 unknown staged. Rejected obsolete checkpoints and controller drift.');
}
