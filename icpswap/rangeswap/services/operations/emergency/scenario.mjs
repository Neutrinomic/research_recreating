import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Principal} from '@icp-sdk/core/principal';
import {client,install,bytes,digest,seed as wallet} from '../../registry/test/wallet.mjs';
import {named,intent,waitFor} from '../../../test/rehearse.mjs';
import {emergencyPause,CANDIDATE9} from './pause.mjs';
export {args} from '../../../test/chunked.mjs';

// Pin the independently verified local registry and its generated client.
const pins = {
  'wasm':'367b1b6557ff2bcec5f625540317693f1bb1559b5412d6b298781f7810d410bc',
  'wire.json':'5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1',
  'wire.ts':'e67726d7bc76c9b452fb5bb1359c51e2196cae521977bf4259848ceedbc71055',
  'wire.runtime.mjs':'449dc8938b8426ec53f9328ca4036082c391f1cadfe86fea2baba164f649053d',
  'wire.codec.mjs':'d117747ff6eebe864e7e14cbd02391b803451bbaf760d90081000afbecff33b7',
};
async function loadRegistry() {
  const file=ext=>new URL('../../../target/registry/main9/build/registry.'+ext,import.meta.url);
  const files={};
  for(const [name,hash] of Object.entries(pins)) {
    files[name]=await readFile(file(name));
    assert.equal(digest(files[name]),hash,name+' digest');
  }
  const desc=JSON.parse(files['wire.json']);
  const {createPayloadCodec}=await import(file('wire.runtime.mjs'));
  const wire=await import(file('wire.ts'));
  const init=desc.constructor;
  const codec=createPayloadCodec({schema:init.request,bytes:init.requestBytes,
    allocation:init.requestAllocation,depth:init.requestDepth,nodes:init.requestNodes},desc.types);
  return {wasm:files.wasm,arg:codec.encode([null]),wire};
}

export async function seed(ctx) {
  const {pic,canisterId:pool,sender,baseline}=ctx;
  const poolWire=baseline.wire;
  assert.equal(baseline.wasmSha256,CANDIDATE9);
  const image=await loadRegistry();
  const registry=await install(ctx,image.wasm,image.arg);
  const registryWire=image.wire;
  const {govern,b,gov,bank,token,x,y,expires}=await wallet({...ctx,canisterId:registry,baseline:image});
  const as=p=>client(pic,pool,poolWire,p), admin=as(gov);
  assert.equal(await as(sender)('authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[gov,registry]});
  assert.equal(await govern('approve_hash',[...Buffer.from(CANDIDATE9,'hex')]),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  const ticket=await b('issue',2n,x,y,3000,3n,expires);
  const created=await b('create_pool',3n,ticket.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(created.state,2);
  const creation=created.creation;
  assert.deepEqual([...created.pool],[...bytes(pool)]);
  const delegate=named('delegate');
  assert.equal(await govern('set_admins',[bytes(delegate)],[]),0);
  const delegated=client(pic,registry,registryWire,delegate);
  await assert.rejects(as(delegate)('set_mode',2),/controller required/);
  await assert.rejects(as(delegate)('operator_health'),/controller required/);
  assert.equal(await admin('set_mode',0),true);

  const [left,right]=bank.id.toText()<token.id.toText()?[bank,token]:[token,bank];
  const terms={fee0:left.fee,fee1:right.fee,expires};
  async function approve(coin,user,n) {
    await coin.mint(user,n+2n*coin.fee);
    const r=await coin.as(user).icrc2_approve({spender:{owner:pool,subaccount:[]},
      amount:n+coin.fee,fee:[coin.fee],expected_allowance:[0n],expires_at:[],
      from_subaccount:[],memo:[],created_at_time:[]});
    assert.ok('Ok' in r);
  }
  async function deposit(coin,user,id,n) {
    await approve(coin,user,n);
    const trader=as(user);
    assert.equal(await trader('submit',intent(id,4,n,{...terms,zero_for_one:coin===left})),0);
    assert.equal((await waitFor(pic,trader,id)).decision,5);
  }
  const maker=named('maker'), taker=named('taker'), pending=named('pending');
  await deposit(left,maker,1,50_000n);
  await deposit(right,maker,2,50_000n);
  const lp=as(maker), trader=as(taker), payer=as(pending);
  const nobody=bytes(Principal.anonymous());
  assert.equal(await lp('liquidity',{...terms,id:3n,op:1,position:0n,lower:-600,upper:600,
    desired0:50_000n,desired1:50_000n,minimum0:0n,minimum1:0n,liquidity:[],limit:0,
    order:0n,other:nobody,subaccount:[]}),0);
  await waitFor(pic,lp,3);
  await deposit(left,taker,1,12_000n);
  async function trade(id,route,ready) {
    assert.equal(await trader('submit',intent(id,route,1000n,terms)),0);
    const row=await waitFor(pic,trader,id,ready);
    assert.equal(row.decision,2);
    return row;
  }

  // One payout and one funding transfer commit before losing their receipts.
  await approve(left,taker,1000n);
  await right.admin.set_fault(2);
  const paid=await trade(2,2,row=>row.output.state===3);
  assert.equal((await trader('balances')).reserved1,paid.output.gross);
  await approve(left,pending,1000n);
  await left.admin.set_fault(2);
  assert.equal(await payer('submit',intent(1,2,1000n,terms)),0);
  await waitFor(pic,payer,1,row=>row.funding.state===3);

  let sends=0, statusCalls=0;
  const io={
    identity:()=>gov,
    query:req=>pic.queryCall({...req,sender:gov}),
    async update({effectiveCanisterId,...req}) {
      if(req.method==='canister_status') {
        assert.equal(req.canisterId.toText(),'aaaaa-aa');
        assert.equal(effectiveCanisterId.toText(),pool.toText());
        // Advance the IC version again between the second set of pool
        // limits and the management reading. The policy stays unchanged.
        if (++statusCalls===2) await trade(4,0);
        return pic.updateCall({...req,sender:gov,targetSubnetId:await pic.getCanisterSubnetId(pool)});
      }
      assert.equal(req.method,'set_mode');
      assert.equal(req.canisterId.toText(),pool.toText());
      assert.deepEqual([...poolWire.set_mode.decodeRequest(req.arg)],[2]);
      sends++;
      const res=await pic.updateCall({...req,sender:gov});
      assert.equal(poolWire.set_mode.decodeResponse(res),true);
      throw new Error('dropped committed response');
    },
  };
  const enrollment={pool:pool.toText(),registry:registry.toText(),controller:gov.toText(),
    creation,wasm:CANDIDATE9};
  const options={enrollment,poolWire,registryWire,io};
  await assert.rejects(emergencyPause({...options,io:{...io,identity:()=>delegate}}).prepare(),/caller/);
  await assert.rejects(emergencyPause({...options,enrollment:{...enrollment,creation:creation+1n}}).prepare(),/registration/);
  const operator=emergencyPause(options);
  const review=await operator.prepare();
  assert.equal(review.pending,2);
  const batch=(version,revision,mode)=>[1n,revision,2,mode,nobody,[creation],[version]];
  const old=(await govern('pool_profile',creation)).some;
  const proof=await operator.execute(review,async proposal=>{
    assert.equal(proposal.value,2);
    await trade(3,0);
    const stale=batch(old.version,proposal.revision,2);
    assert.equal(await govern('execute_batch',...stale),2);
    assert.equal(sends,0);
    return true;
  });
  assert.equal(sends,1);
  assert.equal(statusCalls,3);
  assert.equal(proof.reply,'unknown');
  assert.equal(proof.state,'paused-observed');
  assert.equal(proof.observed.mode,2);
  assert.equal(proof.observed.dispatchPaused,false);
  await assert.rejects(operator.execute(review,()=>true),/consumed/);
  await assert.rejects(emergencyPause(options).prepare(),/already paused/);
  assert.equal((await admin('metadata')).mode,2);
  assert.equal(await trader('submit',intent(5,0,1000n,terms)),6);

  // Read real ledger evidence while business mode 2 holds new payment sends.
  const delivered=await right.balance(taker);
  assert.equal(delivered,paid.output.gross-right.fee);
  assert.equal((await trader('operation',4n)).decision,2);
  assert.equal((await trader('operation',2n)).output.state,3);
  assert.equal(await trader('reconcile',2n,1),true);
  assert.equal((await waitFor(pic,trader,2)).output.state,4);
  assert.equal(await trader('reconcile',2n,1),false);
  assert.equal((await trader('balances')).reserved1,0n);
  assert.equal(await right.balance(taker),delivered);
  assert.equal(await payer('reconcile',1n,0),true);
  const refund=await waitFor(pic,payer,1,row=>row.refund.state===1);
  assert.deepEqual([refund.decision,refund.refund.gross],[3,1000n]);
  await pic.advanceTime(10_000);
  await pic.tick(12);
  assert.equal((await admin('drive_payments',0,16)).started,0);
  const held=await payer('balances');
  assert.deepEqual([held.available0,held.reserved0,await left.balance(pending)],[0n,1000n,0n]);
  assert.equal((await operator.inspect()).mode,2);

  // Another authority may subsequently change the mode. These calls are
  // separate registry operations and never issued by the emergency client.
  const profile=(await govern('pool_profile',creation)).some;
  const revision=(await govern('metadata')).changes;
  assert.equal(await delegated('execute_batch',...batch(profile.version,revision,2)),3);
  assert.equal(await delegated('execute_batch',...batch(profile.version,revision,1)),0);
  assert.equal((await operator.inspect()).mode,1);
  assert.equal(sends,1);
  console.log('Busy pool and stale batch, one lost reply, reserved refund, verified payout and separate registry role.',CANDIDATE9,pins.wasm);
  return 'Observed an emergency pause without retry. A delegated registry administrator later selected exit mode.';
}
