import {scan} from './manager-pages.mjs';
// Fresh PocketIC only. The first pool uses the normal creation race.
// A second activated pool lets us test all-member preflight and retirement.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client,install} from '../../registry/test/wallet.mjs';
import {active,loadPool} from '../../registry/test/rehearse.mjs';
export {args} from '../../registry/test/wallet.mjs';
const actor=name=>Principal.selfAuthenticating(new TextEncoder().encode('batch/'+name));
const nobody=bytes(Principal.anonymous());

export async function seed(ctx) {
  const {pic,canisterId,baseline}=ctx;
  const {wire,wasm,arg}=await loadPool();
  const {govern,creation,gov,id,bank,token}=await active(ctx);
  const registry=who=>client(pic,canisterId,baseline.wire,who);
  const admin=actor('admin'),validator=actor('validator'),member=actor('member'),recipient=actor('recipient');
  const op=registry(admin),check=registry(validator),as=registry(member);
  const info=await govern('service_info');
  assert.equal(info.version,'0.1.0');
  assert.ok(info.cycles>info.create_cost && info.ic_version>0n);
  assert.deepEqual([...info.registry],[...bytes(canisterId)]);
  assert.equal(await as('set_admins',[],[]),3);
  assert.equal(await govern('validate_admins',[nobody],[]),1);
  assert.equal(await govern('validate_admins',[bytes(admin),bytes(admin)],[]),1);
  assert.equal(await govern('validate_admins',[bytes(admin)],[bytes(admin)]),1);
  assert.equal(await govern('validate_admins',Array.from({length:9},(_,i)=>bytes(actor('A'+i))),[]),1);
  const lists=[[bytes(admin)],[bytes(validator)]];
  assert.equal(await govern('validate_admins',...lists),0);
  assert.equal(await govern('set_admins',...lists),0);
  assert.equal(await check('validate_admins',[],[]),0);
  assert.equal(await check('set_admins',[],[]),3);
  assert.equal(await op('set_admins',[],[]),3);
  assert.deepEqual((await check('get_admins')).map(a=>a.map(x=>[...x])),lists.map(a=>a.map(x=>[...x])));
  assert.deepEqual(await as('get_admins'),[[],[]]);
  assert.equal(await as('pool_profile',creation),null);

  // The new refundable ticket is fully backed during a governance payout.
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  await bank.mint(member,12n);
  await bank.approve(member,10n);
  assert.equal((await as('move_funds',1n,2,8n,2n,expires)).state,2);
  const grant=await as('issue',2n,bytes(bank.id),bytes(token.id),500,3n,expires);
  assert.equal(grant.state,4);
  const [code]=await as('passcodes',bytes(member),0n,32);
  assert.deepEqual(code.receipt,grant);
  assert.deepEqual(await op('passcodes',bytes(member),0n,32),[]);
  assert.deepEqual(await as('passcodes',nobody,0n,32),[]);
  assert.deepEqual(await as('balances'),[]);
  assert.equal((await govern('balances')).length,3);
  assert.equal((await govern('passcodes',nobody,0n,32)).length,4);
  assert.equal((await govern('creations',nobody,0n,32)).length,2);
  const revenue=async()=> (await govern('revenue')).some;
  const t=await revenue();
  assert.deepEqual([t.free,t.refundable,t.earned,t.paid,t.pending],[18n,3n,3n,0n,false]);
  assert.equal(await bank.balance(canisterId),24n);
  const payout=[1n,bytes(recipient),3n,2n];
  assert.equal(await op('transfer_validate',...payout),3);
  assert.equal(await registry(ctx.sender)('transfer_surplus',...payout),3);
  assert.equal(await govern('transfer_validate',1n,bytes(canisterId),3n,2n),1);
  assert.equal(await govern('transfer_validate',1n,bytes(recipient),4n,2n),5);
  assert.equal(await govern('transfer_validate',...payout),0);
  await bank.admin.set_fault(2);
  assert.equal(await govern('transfer_surplus',...payout),10);
  assert.equal((await revenue()).pending,true);
  assert.equal(await govern('transfer_surplus',...payout),9);
  assert.equal(await govern('transfer_surplus',2n,bytes(recipient),3n,2n),6);
  assert.equal(await bank.balance(canisterId),21n);
  const returned=await as('return_code',3n,grant.ticket,expires);
  assert.equal(returned.amount,3n);
  assert.equal(returned.state,2);
  assert.equal((await as('wallet')).available,8n);
  const next=await as('issue',4n,bytes(bank.id),bytes(token.id),500,3n,expires);
  assert.equal(next.state,4);
  assert.equal((await revenue()).refundable,3n);
  assert.equal(await bank.balance(recipient),1n);
  assert.equal(await govern('reconcile_surplus',1n,{some:0n}),false);
  assert.equal(await as('reconcile_surplus',1n,null),false);
  assert.equal(await govern('reconcile_surplus',1n,null),true);
  assert.equal(await govern('reconcile_surplus',1n,null),false);
  const receipt=(await govern('treasury_status',1n)).some;
  assert.equal(receipt.state,2);
  assert.equal(receipt.balance,24n);
  assert.ok(receipt.block.some>0n);
  assert.equal((await revenue()).paid,3n);
  assert.equal(await govern('transfer_surplus',2n,bytes(recipient),3n,2n),5);
  assert.equal(await bank.balance(recipient),1n);

  const other=await install(ctx,wasm,arg);
  const fresh=client(pic,other,wire,ctx.sender);
  assert.equal(await fresh('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({canisterId:other,sender:ctx.sender,controllers:[gov,canisterId]});
  assert.equal(await govern('queue_pool',bytes(other)),0);
  const made=await as('create_pool',5n,next.ticket,[0n,1n<<32n,0n],expires);
  assert.equal(made.state,2);
  assert.deepEqual((await as('creations',bytes(member),0n,1))[0].receipt,made);
  assert.deepEqual(await as('creations',bytes(member),made.ticket,32),[]);
  assert.equal((await revenue()).earned,6n);
  await bank.admin.set_fault(1);
  const again=[2n,bytes(recipient),3n,2n];
  assert.equal(await govern('transfer_surplus',...again),4);
  assert.equal((await govern('treasury_status',2n)).some.state,3);
  assert.equal((await revenue()).paid,3n);
  assert.equal(await bank.balance(recipient),1n);
  await bank.admin.set_fault(2);
  assert.equal((await as('move_funds',6n,3,5n,2n,expires)).state,1);
  assert.equal(await bank.balance(member),3n);
  assert.equal(await bank.balance(canisterId),16n);
  const last=[3n,bytes(recipient),3n,2n];
  assert.equal(await govern('transfer_validate',...last),6);
  assert.equal(await as('reconcile',6n),true);
  assert.equal(await govern('transfer_validate',...last),0);
  assert.equal(await govern('transfer_surplus',...last),0);
  const final=await revenue();
  assert.deepEqual([final.free,final.refundable,final.earned,final.paid,final.pending],[13n,0n,6n,6n,false]);
  assert.equal(await bank.balance(canisterId),final.free);
  assert.equal(await bank.balance(recipient),2n);
  console.log('Caller-scoped history, refundable rights during an uncertain payout, withdrawal, realized surplus, recovery and refusal verified.');

  const target=[creation,made.creation];
  const pools=[id,other].map(p=>client(pic,p,wire,member));
  const terms=async()=>Promise.all(pools.map(p=>p('pool_terms')));
  const plan=async(n,op,value,who=nobody)=>{
    await pic.tick(12);
    const versions=[];
    for(const c of target) {
      const current=(await check('pool_profile',c)).some;
      assert.ok(current.cycles>0n && current.version>0n);
      assert.equal(current.creation,c);
      versions.push(current.version);
    }
    const rev=(await govern('metadata')).changes;
    return [BigInt(n),rev,op,value,who,target,versions];
  };
  const roles=await plan(1,1,3,bytes(admin));
  assert.equal(await check('validate_batch',...roles),0);
  assert.equal(await check('execute_batch',...roles),3);
  assert.equal(await op('execute_batch',...roles),3);
  assert.equal(await govern('execute_batch',...roles.slice(0,5),[creation,creation],roles[6]),1);
  assert.equal(await govern('execute_batch',...roles.slice(0,5),[creation,9999n],roles[6]),8);
  assert.equal(await govern('execute_batch',...roles.slice(0,6),[roles[6][0],roles[6][1]+1n]),2);
  const poolAdmins=[id,other].map(p=>client(pic,p,wire,admin));
  const adminRoles=async()=>Promise.all(poolAdmins.map(async p=>(await p('pool_terms')).role));
  assert.deepEqual(await adminRoles(),[0,0]);
  assert.equal(await govern('execute_batch',...roles),0);
  assert.equal(await govern('execute_batch',...roles),9);
  assert.deepEqual(await adminRoles(),[3,3]);
  assert.deepEqual([...(await check('batch_status',1n)).some.states],[3,3]);
  const image=Buffer.from((await govern('metadata')).hash).toString('hex');
  // The legacy scenario predates C14. Require the guarded permissions and
  // Rechain observations on this exact build, without a legacy fallback.
  assert.equal(image,'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369');
  async function history(batch) {
    for(const i of [0,1]) {
      const o=(await govern('batch_observation',BigInt(batch),i)).some;
      assert.ok(o.floor>0n);
      assert.equal(o.observed?.some,o.floor,'authenticated history confirmed control '+batch+' on target '+i);
      assert.equal(await as('reconcile_control',BigInt(batch),i,o.floor),false);
    }
  }
  await history(1);
  const disable=await plan(2,3,0);
  assert.equal(await check('validate_batch',...disable),0);
  assert.equal(await govern('set_admins',[],[bytes(validator)]),0);
  assert.equal(await op('execute_batch',...disable),3);
  assert.equal(await govern('execute_batch',...disable),2);
  assert.equal(await govern('set_admins',...lists),0);
  assert.equal(await op('execute_batch',...await plan(2,3,0)),0);
  assert.deepEqual((await terms()).map(t=>t.orders),[false,false]);
  await history(2);
  // The registry has controller-level set_mode on each pool. A delegated
  // principal may preview ordinary mode changes but never issue them.
  const modes=async()=>Promise.all(pools.map(async p=>(await p('metadata')).mode));
  for (const mode of [0,1,2]) {
    const proposal=await plan(3,2,mode);
    assert.equal(await op('validate_batch',...proposal),mode===2?3:0);
    assert.equal(await op('execute_batch',...proposal),3);
    assert.equal(await check('execute_batch',...proposal),3);
    assert.equal(await govern('batch_status',3n),null);
  }
  assert.deepEqual(await modes(),[1,1]);
  const freeze=await plan(3,2,2);
  assert.equal(await registry(ctx.sender)('execute_batch',...freeze),0);
  assert.deepEqual(await modes(),[2,2]);
  await history(3);
  for (const mode of [0,1]) {
    const release=await plan(4,2,mode);
    assert.equal(await op('validate_batch',...release),0);
    assert.equal(await op('execute_batch',...release),3);
    for(const p of poolAdmins) assert.equal(await p('set_operator_mode',mode),false);
    assert.equal(await govern('batch_status',4n),null);
    assert.deepEqual(await modes(),[2,2]);
  }
  assert.equal(await govern('execute_batch',...await plan(4,2,0)),0);
  assert.deepEqual(await modes(),[0,0]);
  await history(4);
  {
    // These pool-local privileges were separately granted by governance.
    for(const p of poolAdmins) {
      assert.equal(await p('set_operator_mode',2),false);
      assert.equal(await p('set_operator_mode',1),true);
      assert.equal(await p('set_operator_mode',0),true);
    }
    assert.deepEqual(await modes(),[0,0]);
  }
  {
    const earlier=(await govern('batch_observation',4n,1)).some;
    const direct=client(pic,other,wire,gov);
    assert.equal(await direct('set_mode',1),true);
    assert.equal(await govern('reconcile_control',4n,1,earlier.floor),false);
    assert.equal((await direct('metadata')).mode,1);
    console.log('Authenticated Rechain observations of pool role, order and mode changes. Later mode retained.',image);
  }
  const stale=await plan(5,1,0,bytes(admin));
  await pic.updateCanisterSettings({canisterId:other,sender:gov,controllers:[gov,canisterId,member]});
  assert.equal(await govern('execute_batch',...stale),4);
  await pic.updateCanisterSettings({canisterId:other,sender:gov,controllers:[gov,canisterId]});
  assert.equal(await govern('execute_batch',...stale),2);
  assert.deepEqual(await adminRoles(),[3,3]);
  assert.equal(await govern('execute_batch',...await plan(5,1,0,bytes(admin))),0);
  assert.deepEqual(await adminRoles(),[0,0]);
  await history(5);
  for(const p of poolAdmins) assert.equal(await p('set_operator_mode',1),false);
  const retire=await plan(6,4,0);
  assert.equal(await op('execute_batch',...retire),3);
  assert.equal(await govern('execute_batch',...retire),0);
  assert.deepEqual((await terms()).map(t=>t.retired),[true,true]);
  assert.deepEqual(await govern('pools',3,0n,32),[]);
  assert.equal((await govern('pools',5,0n,32)).length,2);
  const log = await scan(govern);
  const transfers = log.entries.filter(e=>e.tag==='treasury' && e.reply!==null);
  assert.deepEqual(transfers.map(e=>[e.request.some,e.reply.some,e.state_at_revision.some]),
    [[1n,true,2],[2n,false,3],[3n,true,2]]);
  assert.equal(transfers[0].ledger_block.some,receipt.block.some);
  assert.equal(transfers[1].ledger_block,null);
  assert.equal(transfers[2].ledger_block.some,(await govern('treasury_status',3n)).some.block.some);
  const batchEvents=log.entries.filter(e=>e.tag.startsWith('batch_'));
  assert.equal(batchEvents.filter(e=>e.tag==='batch_start').length,6);
  for (const e of batchEvents) {
    for(const k of ['owner','request','ticket','reply','ledger_block','state_at_revision']) {
      assert.equal(e[k],null);
    }
  }
  assert.equal(log.revision,(await govern('growth_capacity')).records);
  console.log('MANAGER_CONTROLS '+JSON.stringify({revision:String(log.revision),
    batches:batchEvents.length,results:transfers.map(t=>t.reply.some)}));
  console.log('Admin and validator separation, stale versions, controller drift, two-pool roles, orders, modes and retirement verified.');
}
