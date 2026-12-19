// One launch buyer creates 16 child positions. Follow a minimum-sized
// child and a new claimant through independent ballots and fee collection.
import assert from 'node:assert/strict';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const year=365n*DAY+DAY/4n;
const minimum=10n*UNIT;
const change={tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}};
const motion={tag:'Motion',value:null};

export async function seed(ctx) {
  const env=await setup(ctx,{count:4,min_bid:3n*UNIT,pool:4n*(250n*UNIT+10_000n)});
  const {config:c,pic,buyers,outsider,call,transfer,balance,advance}=env;
  const [owner,peer,other,donor]=buyers;
  const swap=(...a)=>call('swap',outsider,...a);
  const as=(who,...a)=>call('governance',who,...a);
  const read=(...a)=>as(outsider,...a);
  const act=(...a)=>as(owner,...a);
  const neuron=async id=>(await read('get_neuron',id)).some;
  const poll=async id=>(await read('proposal',id)).some;
  const cell=async (id,n)=>(await read('ballots',id,n-1n,1))[0];
  const power=id=>read('voting_power',id);
  const history=async()=>Promise.all([read('stats'),read('ballot_capacity'),
    read('history_capacity',1),read('history_capacity',3)]);
  const receipts=new Set();
  async function paid(id) {
    for(let i=0;i<120;i++) {
      const row=(await read('payment_status',id)).some;
      if(row.status==='Confirmed') {
        const p=(await read('payment',row.operation_id)).some;
        assert.equal(key(p.ledger),key(c.token));
        assert.equal(p.block.some,row.block.some);
        assert.ok(!receipts.has(p.block.some));
        receipts.add(p.block.some);
        return p;
      }
      assert.equal(row.status,'Pending');
      await pic.tick(3);
    }
    assert.fail('unresolved payment '+id);
  }
  async function open(id) {
    assert.equal(await read('continue_roll',id,0n),21n);
    assert.equal((await poll(id)).status,'Open');
    return id;
  }
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),c.max_bid);
    assert.equal(await call('swap',buyer,'confirm_bid'),c.max_bid);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const runs=[];
  for(const buyer of buyers) runs.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers,runs);
  await swap('launch');
  await as(donor,'start_dissolving');
  await advance(year+DAY);
  await paid(await as(donor,'disburse'));
  const parent=(await read('member',owner)).some.id;
  const split=memo=>act('split_neuron',parent,minimum+c.token_fee,memo);
  const children=[];
  let last;
  for(let memo=1n;memo<=16n;memo++) {
    last=await split(memo);
    const p=await paid(last);
    const {child}=(await read('split_status',owner,memo)).some;
    children.push(child);
    assert.equal((await neuron(child)).stake,minimum);
    assert.equal(await balance(c.token,c.governance,p.sub),minimum);
  }
  assert.equal(new Set(children).size,16);
  const [child,second]=children;
  const full=await history();
  assert.equal(await split(16n),last);
  await assert.rejects(split(17n),/16 child neuron seats/);
  assert.deepEqual(await history(),full);
  assert.equal(await read('split_status',owner,17n),null);
  await transfer(c.token,donor,c.governance,await read('staking_account',outsider),minimum);
  const newcomer=await read('claim',year);
  assert.equal(newcomer,21n);
  assert.ok(await power(newcomer)>0n);

  const first=await open(await act('propose_neuron',child,'Minimum motion',motion));
  const heldPower=await power(child);
  assert.ok(heldPower>0n && heldPower<(await cell(first,child)).power);
  await assert.rejects(act('top_up_neuron',child,minimum,UNIT),/fee held/);
  const next=await open(await act('propose','Parent proposal',change));
  const before=await history();
  await assert.rejects(act('propose_neuron',second,'Third proposal',change),/two open proposals/);
  assert.deepEqual(await history(),before);
  assert.equal((await neuron(second)).held,0n);
  const critical=await open(await as(peer,'propose','Independent proposal',change));
  const original=await cell(critical,child);
  assert.equal(original.power,heldPower);
  const vote=await poll(critical);
  assert.equal(vote.supporters,1n);
  assert.ok(vote.yes*5n>=vote.total && vote.no===0n);
  await advance(4n*DAY+1n);
  assert.equal(await read('finalize',first),'Rejected');
  assert.equal((await neuron(child)).fees,UNIT);
  const reduced=await power(child);
  assert.ok(reduced>0n);
  const account=(await read('neuron_account',child)).some;
  await transfer(c.token,donor,c.governance,account,UNIT);
  assert.equal(await act('top_up_neuron',child,minimum,UNIT),minimum+UNIT);
  assert.ok(await power(child)>reduced);
  assert.equal((await neuron(child)).fees,UNIT);
  assert.deepEqual(await cell(critical,child),original);
  const later=await open(await act('propose_neuron',second,'Released slot',motion));
  assert.equal((await cell(later,child)).power,await power(child));

  await pic.setTime(Number(vote.deadline-1n)*1000);
  await pic.tick(2);
  await read('vote',critical,true);
  const extended=await poll(critical);
  assert.equal(extended.supporters,2n);
  assert.equal(extended.deadline,vote.opened+15n*DAY/2n);
  await advance(2n);
  await assert.rejects(read('finalize',critical),/deadline not reached/);
  await as(other,'vote',critical,false);
  assert.ok((await poll(critical)).no>0n);
  await advance(6n*DAY);
  for(const id of [next,critical,later]) assert.equal(await read('finalize',id),'Rejected');
  assert.equal((await read('stats')).open,0n);

  await act('start_dissolving_neuron',child);
  await advance(year+DAY);
  const leave=g=>act('disburse_neuron_with_receipt',child,null,g,null);
  const fee=await leave(0n);
  assert.equal(fee.stage,'Fees');
  assert.equal(fee.generation,1n);
  const payment=await paid(fee.execution);
  assert.equal(payment.id,fee.operation_id);
  assert.equal(key(payment.to),key(c.governance));
  assert.equal(payment.gross,UNIT);
  assert.equal(await balance(c.token,owner),0n);
  await assert.rejects(leave(0n),/stale/);
  const payout=await leave(fee.generation);
  assert.equal(payout.stage,'Disburse');
  assert.equal(payout.generation,2n);
  assert.notEqual(fee.execution,payout.execution);
  const cash=await paid(payout.execution);
  assert.equal(cash.id,payout.operation_id);
  assert.equal(key(cash.to),key(owner));
  assert.equal(cash.gross,minimum);
  assert.equal(await balance(c.token,owner),minimum-c.token_fee);
  assert.equal(await balance(c.token,c.governance,account),0n);
  assert.equal((await neuron(child)).stake,0n);
  await assert.rejects(split(18n),/16 child neuron seats/);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  return {children:children.length,receipts:receipts.size,member:newcomer,extension:extended.deadline-vote.deadline};
}
