// The disposable image injects faults in the remote handler only.
// Root's evidence reads, repair calls and all installed apps are real.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DAY, setup} from './harness.mjs';
import {waitForSettlements} from './launch.mjs';
import {fixture} from './fixture/load.mjs';
export {args} from './harness.mjs';

const digest = data => new Uint8Array(createHash('sha256').update(data).digest());
export async function seed(ctx) {
  const {pic,sender} = ctx;
  const {config:c,buyers,outsider,call,transfer,advance,app,wasm,candidate} = await setup(ctx,{count:4});
  const {query} = await fixture();
  const flag=()=>query(pic,app,outsider,'dispatch_paused');
  const swap=(...a)=>call('swap',outsider,...a);
  const gov=(...a)=>call('governance',outsider,...a);
  const root=(...a)=>call('root',outsider,...a);
  const run=id=>gov('execute_upgrade',id,candidate,new Uint8Array());
  const resume=id=>gov('resume_upgrade',id);
  const reserved=async()=>(await gov('history_capacity',1)).some.reserved;
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),c.max_bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const settlements=[];
  for(const buyer of buyers) settlements.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,settlements);
  await swap('launch');
  const value={app,old_hash:digest(wasm),new_hash:digest(candidate),args_hash:digest(new Uint8Array())};
  for(let i=0;i<3;i++) {
    const id=await call('governance',buyers[i],'propose','Update counter '+i,{tag:'Upgrade',value});
    await gov('continue_roll',id,0n);
    for(const voter of buyers) if(voter!==buyers[i]) await call('governance',voter,'vote',id,true);
  }
  await advance(5n*DAY+1n);
  for(const id of [1n,2n,3n]) assert.equal(await gov('finalize',id),'Adopted');
  await advance(DAY+1n);
  async function wait(id,status,blocked) {
    for(let i=0;i<100;i++) {
      const job=(await root('upgrade_job',id)).some;
      if(job.status===status && await root('upgrade_blocked',id)===blocked) return;
      await pic.tick(2);
    }
    assert.fail('Expected '+status+' for '+id);
  }
  for(const id of [1n,2n]) {
    const execution=await run(id);
    await wait(id,'Pausing',true);
    assert.equal(await flag(),id===2n);
    assert.equal(await run(id),execution);
    await assert.rejects(resume(id),/pending confirmation/);
    if(id===2n) {
      await wait(id,'Resuming',true);
      assert.equal(await flag(),true);
      await assert.rejects(resume(id),/pending confirmation/);
    }
    await wait(id,'Rejected',false);
    assert.equal(await flag(),false);
    assert.equal(await query(pic,app,sender,'count'),7);
    await assert.rejects(resume(id),/upgrade rejected/);
    assert.equal((await gov('proposal',id)).some.status,'Failed');
    assert.equal(await reserved(),2n*(3n-id));
    console.log('Recovered dispatch and released app lock for proposal '+id);
  }
  await run(3n);
  await wait(3n,'Done',false);
  await resume(3n);
  assert.equal((await gov('proposal',3n)).some.status,'Executed');
  assert.equal(await reserved(),0n);
  assert.equal(await flag(),false);
  assert.equal(await query(pic,app,outsider,'release_marker'),2);
  assert.equal(await query(pic,app,outsider,'count'),7);
  return {recovered:2,installed:1};
}
