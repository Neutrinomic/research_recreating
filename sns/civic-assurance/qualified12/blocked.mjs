// Exercise the *installed* pre-upgrade hook, including the case where the
// proposed upgrade itself contains the missing recovery method.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {args as constructorArgs,DAY,UNIT} from '../../civic/test/harness.mjs';
import {launch} from '../../civic/test/sns-rewards.mjs';
import {paid} from '../../civic/test/merge.mjs';
import {keepImage} from '../../civic/test/chunks.mjs';
import {key} from '../../civic/test/launch.mjs';
import {checkClosedHistories} from '../../civic/test/cert/history.mjs';

const original='66978ce73e19764a7ad6e660e25a4f064c12012002a765bfa7520a1e2bcd5219';
const expected='unfinished workflows or calls';
let upgrade;
export async function args(ctx) {
  const tuple=await constructorArgs(ctx);
  if(ctx.step===0) {
    assert.equal(ctx.expectedRejection,expected);
    assert.ok(!ctx.image.wire.seed_neurons);
    assert.equal(Boolean(ctx.image.wire.recover_withdrawal),ctx.image.wasmSha256!==original);
    return tuple;
  }
  assert.equal(ctx.step,1);
  const {image,pic,sender,canisterId}=ctx;
  assert.ok(image.wire.recover_withdrawal && !image.wire.seed_neurons);
  const arg=image.constructor.encode(tuple);
  upgrade=()=>keepImage(pic,sender,canisterId,image,arg);
  pic.upgradeCanister=async request=>{
    assert.equal(key(request.canisterId),key(canisterId));
    assert.equal(key(request.sender),key(sender));
    assert.deepEqual(request.upgradeModeOptions,{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]});
    assert.equal(createHash('sha256').update(request.wasm).digest('hex'),image.wasmSha256);
    assert.deepEqual(request.arg,arg);
    return upgrade();
  };
  return tuple;
}

export async function seed(ctx) {
  const env=await launch(ctx,{count:4});
  const {as,buyers:[a],config:c,pic,sender,advance,read,balance,supply,id,call}=env;
  assert.equal(key(c.governance),key(ctx.canisterId));
  const owner=(...args)=>as(a,...args);
  const seat=id(a),sub=(await read('neuron_account',seat)).some;
  const principal=(await read('member',a)).some.stake;
  await owner('start_dissolving');
  await advance(366n*DAY);
  await pic.stopCanister({canisterId:c.token,sender});
  const job=await owner('disburse_neuron',seat,{some:5n*UNIT},0n,null);
  const {operation_id:op}=await paid(env,job,'Blocked');
  await pic.startCanister({canisterId:c.token,sender});
  await advance(DAY);
  await assert.rejects(read('resume_payment',job),/retry expired/);
  const capture=async()=>({
    member:await read('member',a),exit:await read('neuron_exit',seat),
    workflow:await read('payment_status',job),payment:await read('payment',op),
    ledger:await balance(c.token,c.governance,sub),received:await balance(c.token,a),
    issued:await supply(),funds:await read('history_capacity',3),council:await read('history_capacity',1)
  });
  const pause=async paused=>{
    // RSX may start a Reactor timer when dispatch resumes. Require quiescence
    // before each KEEP and verify the timer drains before the next user action.
    for(let i=0;i<40;i++){
      const gate=await call('governance',sender,'set_dispatch_paused',paused);
      assert.equal(gate.paused,paused);
      assert.equal(gate.pending_call_callbacks,0n);
      if(!gate.pending_timer_callbacks)return;
      console.log('Waiting for timer callbacks',paused,gate.pending_timer_callbacks);
      await pic.tick();
    }
    assert.fail('Timer callbacks did not drain within 40 ticks');
  };
  await advance(2n);
  await pic.tick(6);
  await pause(true);
  const before=await capture();
  assert.equal(before.ledger,principal);
  assert.equal(before.received,0n);
  assert.equal(before.member.some.withdrawing,true);
  assert.equal(before.funds.some.reserved,1n);
  assert.equal(before.council.some.reserved,1n);
  return {env,op,owner,capture,pause,before,job,seat};
}

export async function rollback(ctx) {
  const {env,op,owner,capture,pause,before,job,seat}=ctx.state;
  const {read,advance,pic,config:c}=env;
  assert.deepEqual(await capture(),before);
  await pause(false);
  await assert.rejects(read('resume_payment',job),/retry expired/);
  if(ctx.baseline.wasmSha256===original) {
    assert.ok(!ctx.baseline.wire.recover_withdrawal);
    await assert.rejects(owner('disburse_neuron',seat,null,1n,null),/in progress|withdrawal/);
    await advance(7n*DAY);
    await pic.tick(8);
    await pause(true);
    await assert.rejects(upgrade(),/unfinished workflows or calls/);
    assert.deepEqual(await capture(),before);
    return 'V5 refused V11 with an unpaid expired withdrawal. Intact principal stayed held after seven more days.';
  }
  const outcome=await owner('recover_withdrawal',op,before.payment.some.created_at_time);
  assert.equal(outcome.status,'Released');
  await paid(env,job,'Declined');
  const settled=await capture();
  assert.equal(settled.ledger,before.ledger);
  assert.equal(settled.issued,before.issued);
  assert.equal(settled.funds.some.reserved,0n);
  assert.equal(settled.council.some.reserved,0n);
  await advance(2n);
  await pic.tick(6);
  await pause(true);
  await upgrade();
  assert.deepEqual(await capture(),settled);
  await pause(false);
  assert.deepEqual(await capture(),settled);
  await paid(env,await owner('disburse_neuron',seat,null,1n,null));
  const final=await capture();
  assert.equal(final.received,before.ledger-c.token_fee);
  assert.equal(final.ledger,0n);
  assert.equal(final.issued,before.issued-c.token_fee);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return 'Installed release refused KEEP while held. Owner released the unpaid withdrawal, completed KEEP and exited once.';
}
