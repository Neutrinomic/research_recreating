import assert from 'node:assert/strict';
import {seed as trade} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';
export async function seed(ctx){
  const {a,gov}=await trade(ctx);
  const {call,baseline,canisterId}=ctx;
  await a.actor.set_fault(2);
  const beneficiary=gov.toUint8Array();
  assert.equal(await call(baseline,'request',7n,4,0,0,0n,0,0n,beneficiary),true);
  assert.equal(await call(baseline,'advance'),true);
  const saved=await call(baseline,'status');
  assert.equal(saved.active.stage,2);
  assert.equal(await a.balance(canisterId),0n);
  assert.equal(await a.balance(gov),2n);
  const prior=baseline.wire.debug_log ? (await call(baseline,'debug_log',0n,1))[0] : null;
  if(prior) assert.deepEqual([prior.event,prior.stage,prior.kind],[13,2,4]);
  return {a,gov,saved,prior};
}
export async function verify({state:{a,gov,saved,prior},call,baseline,current,canisterId}){
  assert.deepEqual(await call(baseline,'status'),saved);
  const audit=await call(current,'debug_log',0n,2);
  if (prior) assert.deepEqual(audit[0],prior);
  assert.equal(audit.at(-1).event,1);
  assert.equal(audit.at(-1).seq,(prior?.seq??0n)+1n);
  assert.deepEqual([...(await call(current,'init_args')).some.governance],[...gov.toUint8Array()]);
  assert.equal(await call(current,'advance'),true);
  const latest=(await call(baseline,'logs',9n,1))[0];
  assert.equal(latest.wallet_ok,true);
  assert.equal(latest.paid,2n);
  assert.equal(await call(current,'advance'),false);
  assert.equal(await a.balance(canisterId),0n);
  assert.equal(await a.balance(gov),2n);
  const [paid]=await call(current,'debug_log',0n,1);
  assert.deepEqual([paid.event,paid.kind,paid.code],[14,4,0]);
  return 'Recovered one committed transfer after KEEP. Both clients read the matching receipt.';
}
