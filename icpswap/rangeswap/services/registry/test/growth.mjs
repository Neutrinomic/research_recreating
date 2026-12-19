// Public requests through the generated client. Cover growth beyond both
// original cutoffs in the standard gate, separately from the full-size run.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {client,seed as wallet} from './wallet.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  const {bank,b,x,y,govern,expires}=await wallet(ctx);
  const who=i=>Principal.selfAuthenticating(new TextEncoder().encode('growth/smoke/'+i));
  const owner=i=>client(ctx.pic,ctx.canisterId,ctx.baseline.wire,who(i));
  for (let i=0;i<31;i++){
    await bank.mint(who(i),12n);
    await bank.approve(who(i),10n);
    assert.equal((await owner(i)('move_funds',1n,2,8n,2n,expires)).state,2);
  }
  assert.equal((await govern('balances')).length,33);
  assert.deepEqual(await owner(0)('balances'),[]);
  let id=1n;
  for(let turn=0;turn<46;turn++){
    const grant=await b('issue',++id,x,y,3000,3n,expires);
    assert.equal(grant.state,4);
    assert.equal((await b('return_code',++id,grant.ticket,expires)).state,2);
  }
  assert.equal((await govern('metadata')).admissions,129);
  assert.equal((await b('wallet')).available,8n);
  const MAX=(1n<<64n)-1n, exit=owner(30);
  const promise=await exit('issue',MAX-5n,x,y,3000,3n,expires);
  assert.equal(promise.state,4);
  const full=await exit('growth_capacity');
  const held=(await exit('growth_review',y,x,3000)).some;
  assert.deepEqual([held.funding,held.pending,held.rights,held.matching,held.records,held.high,held.admissions],
    [false,0,1,true,full.records,MAX-5n,130]);
  assert.equal((await owner(29)('growth_review',x,y,3000)).some.matching,false);
  assert.equal(await exit('growth_review',x,x,3000),null);
  const nobody=client(ctx.pic,ctx.canisterId,ctx.baseline.wire,Principal.anonymous());
  assert.equal(await nobody('growth_review',x,y,3000),null);
  assert.deepEqual([full.owners,full.rights,full.ordinary_remaining,full.exit_attempts],[33,1,0,4]);
  assert.equal((await exit('move_funds',MAX-4n,3,5n,2n,expires)).code,6);
  assert.deepEqual(await exit('growth_capacity'),full);
  assert.equal((await exit('return_code',MAX-4n,promise.ticket,expires)).state,2);
  await bank.admin.set_fault(2);
  const withdraw=['move_funds',MAX-3n,3,8n,2n,expires];
  const pending=await exit(...withdraw);
  assert.equal(pending.state,1);
  const fresh=(await exit('growth_review',x,y,3000)).some;
  assert.deepEqual([fresh.pending,fresh.rights,fresh.matching,fresh.high],[1,0,false,MAX-3n]);
  assert.ok(fresh.records>held.records);
  assert.deepEqual(await exit(...withdraw),pending);
  assert.equal(await exit('reconcile',MAX-3n),true);
  assert.equal((await exit(...withdraw)).state,2);
  assert.equal((await exit('growth_capacity')).exit_attempts,3);
  assert.equal((await exit('wallet')).available,0n);
  assert.equal(await bank.balance(who(30)),6n);
  assert.equal(await bank.balance(ctx.canisterId),248n);
  assert.deepEqual(await exit('operations',MAX,32),[]);
  assert.equal((await govern('revenue')).some.free,248n);
}
