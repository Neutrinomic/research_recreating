// The enabled demonstration uses the same command parser as the interactive
// session. Assertions read the governance state and independent CIV ledger.
import assert from 'node:assert/strict';
import {UNIT} from '../test/harness.mjs';
import {key} from '../test/launch.mjs';

export async function rewardJourney({env,run,command,gov,tools,member,merge}) {
  const {config:c,pic,buyers,outsider,balance}=env;
  const wallet=(owner,sub)=>balance(c.token,owner,sub);
  const poll=async id=>(await gov('proposal',id)).some;
  const sub='ac'.repeat(32);
  const other=buyers[1];
  const savings=()=>wallet(other,Buffer.from(sub,'hex'));
  // Grant enough to lock 100 CIV after the grant and stake transfer fees.
  await run('rewards','grant 5 100.0002','use 2','vote 1 yes','days 6','close 1',
    'days 1','execute 1','use 5','stake 100','key 4','split 20 123','split_status 123','mine');
  const split=(await gov('split_status',outsider,123n)).some;
  const child=split.child;
  const on='on '+child+' ';
  const row=async ()=>(await gov('get_neuron',child)).some;
  const maturity=()=>tools.maturity(child);
  const vault=async ()=>balance(c.token,c.governance,(await gov('neuron_account',child)).some);
  const initial=20n*UNIT-c.token_fee;
  const parent=await member(outsider);
  assert.equal(parent.stake,80n*UNIT);
  assert.equal(await vault(),initial);
  assert.equal((await row()).stake,initial);
  assert.equal(await wallet(outsider),0n);
  assert.deepEqual((await gov('my_neurons',0n,32n)).map(n=>n.id),[parent.id,child]);
  await run('split 20 123','payment '+split.execution,'revoke');
  assert.equal((await vault()),initial);
  assert.equal((await gov('motion_key',parent.id)).some.principal,null);
  assert.equal(key((await gov('motion_key',child)).some.principal.some),key(buyers[3]));

  // The inherited signer can still vote for the child after the owner's
  // primary key has been revoked. Its No cannot reverse the adopted motion.
  await run('motion Publish the minutes','use 1','vote 2 yes','use 2','vote 2 yes',
    'use 3','vote 2 yes','use 4');
  assert.equal((await poll(2n)).status,'Adopted');
  await assert.rejects(command(on+'withdraw 5'),/Select one of your neurons/);
  await run('vote_as 2 '+child+' no','use 5',on+'revoke','days 6','close 2');
  assert.equal((await poll(2n)).status,'Adopted');
  assert.equal((await gov('ballots',2n,child-1n,1))[0].vote,2);
  // One wake can finish an older batch. Help the scheduler reach this one.
  await pic.tick(40);
  for(let turn=0;turn<16 && !(await maturity()).free;turn++) await run('settle');
  const earned=(await maturity()).free;
  assert.ok(earned>10n*c.token_fee,'the last voter must earn spendable maturity');
  await run('rewards',on+'maturity',on+'stake_maturity 50',on+'auto_stake on',
    on+'cash 50 2 '+sub,on+'cash 50',on+'cash 100 2 '+sub);
  const reserved=await maturity();
  const free=earned-earned/2n;
  const first=free/2n, second=(free-first)/2n, third=free-first-second;
  assert.equal(reserved.staked,earned/2n);
  assert.equal(reserved.free,0n);
  assert.deepEqual(reserved.pending.map(p=>p.amount),[first,second,third]);
  await run('days 6');
  await assert.rejects(command(on+'collect'),/not due/);
  assert.equal(await savings(),0n);
  assert.equal(await wallet(outsider),0n);
  await run('days 1');
  await pic.tick(40);
  for(let i=0;i<3 && (await maturity()).pending.length;i++) await run(on+'collect');
  const after=await maturity();
  assert.equal(after.pending.length,0);
  assert.equal(await savings(),first+third);
  assert.equal(await wallet(outsider),second);
  await run(on+'maturity','wallet 2 '+sub,'reconcile '+after.latest.some.execution+' '+after.latest.some.block);

  // The parent stays locked throughout the child's independent exit.
  await run(on+'dissolve','days 366',on+'withdraw 5 2','mine','wallet 2');
  assert.equal(await wallet(other),5n*UNIT-c.token_fee);
  assert.equal(await vault(),initial-5n*UNIT);
  assert.equal((await row()).stake,initial-5n*UNIT);
  await run(on+'exit',on+'maturity','mine');
  assert.equal(await vault(),0n);
  assert.equal((await row()).stake,0n);
  assert.equal((await member(outsider)).stake,parent.stake);
  assert.equal((await member(outsider)).unlock,0n);
  assert.equal((await maturity()).free,reserved.staked);
  assert.equal((await maturity()).staked,0n);
  assert.equal(await wallet(outsider),second+initial-5n*UNIT-c.token_fee);
  if(merge) {
    const before=await wallet(outsider);
    await assert.rejects(command(on+'merge 50 2'),/Expected 1/);
    await run(on+'merge 100',on+'maturity','mine');
    const receipt=(await gov('maturity_merge',child)).some;
    assert.ok(receipt.block);
    assert.equal(receipt.new_stake_e8s.some,reserved.staked);
    assert.equal((await maturity()).free,0n);
    assert.equal(await vault(),reserved.staked);
    await run(on+'exit','mine');
    assert.equal((await row()).stake,0n);
    assert.equal(await wallet(outsider),before+reserved.staked-c.token_fee);
  }
  return {local:true,automaticLaunch:true,splitCiv:20,partialWithdrawalCiv:5,
    lateDelegateVote:true,maturityPayouts:3,parentStakeCiv:80,childStakeCiv:0};
}
