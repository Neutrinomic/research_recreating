// Installed controls for the unseeded image. No external ledger calls.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, deadline, intent, ledger, named, waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const {pic, canisterId:pool, sender, baseline:{wire}}=ctx;
  const as=owner=>async (name,...args)=>{
    const m=wire[name];
    const request={sender:owner,canisterId:pool,method:m.methodName,arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode==='query'?pic.queryCall(request):pic.updateCall(request)));
  };
  const registry=named('continuity-issuer'), admin=as(sender), user=as(alice), stranger=as(bob);
  const bytes=p=>p.toUint8Array();
  const tokens=[await ledger(ctx,pool,2n),await ledger(ctx,pool,3n)];
  if(tokens[0].id.toText()>tokens[1].id.toText()) tokens.reverse();
  const [a,b]=tokens, fee0=a.fee, fee1=b.fee, expires=await deadline(pic);
  const terms={fee0,fee1,expires}, fund=intent(1,4,7000,{...terms});
  const mint={...terms, id:2n,op:1,position:0n,lower:60,upper:180,desired0:3000n,desired1:0n,
    minimum0:0n,minimum1:0n,liquidity:[],limit:0,order:0n,other:bytes(Principal.anonymous()),subaccount:[]};
  const limits=()=>admin('operator_limits');
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  assert.equal(await as(registry)('activate_pool',1n,bytes(alice),bytes(a.id),bytes(b.id),fee0,fee1,3000,60,[0n,1n<<32n,0n]),true);
  assert.match(await user('version'),/^\d+\.\d+\.\d+/);
  await assert.rejects(user('operator_limits'),/controller required/);
  assert.equal((await user('pool_terms')).can_deposit,true);
  assert.equal((await stranger('pool_terms')).can_deposit,false);
  await a.mint(alice,7000n+2n*fee0);
  assert.equal(await user('submit',fund),5);
  assert.equal((await admin('operator_health')).users,0);
  await a.approve(alice,7000n+fee0);
  assert.equal((await user('submit_detailed',fund)).reason,'accepted');
  await waitFor(pic,user,1n);
  assert.equal(await user('liquidity',mint),0);
  assert.equal((await user('quote',false,100n)).gross,(await user('quote_for_all',false,100n)).quote.some.gross);
  assert.ok((await user('quote',false,100n)).gross>0n);
  assert.equal((await stranger('quote',false,100n)).gross,0n);
  const s=await limits();
  assert.deepEqual([s.modes,s.policy_changes,s.max_fee_changes,s.positions,s.ticks,s.foreign_used,s.activity_configured,s.forwarding_backlog],
    [0,0,640,1,2,0,false,0n]);
  assert.equal(s.can_restore_mode,true);
  assert.equal(await admin('set_mode',0),true);
  const before=await admin('operator_health');
  for(let i=0;i<36;i++) {
    const call=as(named('unfunded'+i));
    const r=await call('submit_detailed',intent(1,1+i%4,100,terms));
    assert.deepEqual([r.code,r.reason,r.high],[5,'insufficient',0n]);
  }
  const after=await admin('operator_health');
  assert.deepEqual([after.users,after.admissions,after.records],[before.users,before.admissions,before.records]);
  assert.equal(await admin('set_mode',1),true);
  assert.equal((await user('pool_terms')).can_deposit,false);
  assert.equal((await user('pool_terms')).can_exit,true);
  for(const r of [0,1,2,3,4]) assert.equal(await user('submit',intent(3,r,100,terms)),6);
  assert.equal(await user('liquidity',{...mint,id:3n}),6);
  assert.equal(await user('submit',fund),0);
  assert.equal(await user('liquidity',mint),0);
  assert.equal((await user('balances')).high,2n);
  assert.equal(await admin('set_access',bytes(alice),2),true);
  assert.equal((await user('pool_terms')).can_deposit,true);
  assert.equal(await admin('set_access',bytes(alice),0),true);
  assert.equal((await user('pool_terms')).can_deposit,false);
  assert.equal(await as(registry)('retire_pool',1n),true);
  const stuck={sender,canisterId:b.id};
  await pic.stopCanister(stuck);
  try {
    assert.equal(await stranger('request_fee_refresh'),false);
    assert.equal(await user('fee_refresh_after'),0n);
    assert.equal(await user('request_asset_fee_refresh',2),false);
    assert.equal(await user('fee_refresh_after'),0n);
    const latest=fee0+1n;
    await a.changeFee(latest);
    assert.equal(await user('request_asset_fee_refresh',0),true);
    assert.ok(await user('fee_refresh_after')>0n);
    assert.equal(await user('request_asset_fee_refresh',1),false);
    const m=await user('metadata');
    assert.deepEqual([m.fee0,m.fee1],[latest,fee1]);
    const payment=intent(3,5,100,{...terms,fee0:latest});
    assert.equal(await user('submit',payment),0);
    assert.equal((await waitFor(pic,user,3n)).output.state,4);
    assert.equal(await a.balance(alice),100n-latest);
    assert.equal(await user('submit',payment),0);
    assert.equal(await a.balance(alice),100n-latest);
    assert.equal((await limits()).fee_changes,1);
  } finally {await pic.startCanister(stuck)}
  const p=await user('position',1n);
  const close={...mint,id:4n,op:4,position:1n,lower:0,upper:0,desired0:0n,fee0:fee0+1n,liquidity:p.liquidity};
  assert.equal(await user('liquidity',close),0);
  await waitFor(pic,user,4n);
  const end=await limits();
  assert.deepEqual([end.positions,end.ticks,end.modes,end.policy_changes],[0,0,2,2]);
  console.log('Creator expiry, 36 unfunded refusals, ledger outage, retirement and LP close verified.');
}
