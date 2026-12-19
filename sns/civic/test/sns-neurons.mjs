// Fixed issuance, four funded buyers and two local ledgers. Every stake,
// split and exit is backed by a real subaccount balance on PocketIC.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {setup, DAY, UNIT} from './harness.mjs';
import {key, subaccount, submitBatch, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const motion = {tag:'Motion', value:null};
const feeChange = {tag:'ChangeFee', value:{revision:0n, fee:2n*UNIT}};
const some = value => ({some:value});
const destination = (to, sub = null) =>
  some({owner:to, subaccount:sub === null ? null : some(Array.from(sub))});
function childAccount(owner, memo) {
  const nonce = Buffer.alloc(8);
  nonce.writeBigUInt64BE(memo);
  return createHash('sha256').update(Buffer.from([12])).update('neuron-stake')
    .update(owner.toUint8Array()).update(nonce).digest();
}

export async function seed(ctx) {
  const initial = 100n * UNIT, fee = 10_000n;
  const env = await setup(ctx, {count:4, min_bid:3n*UNIT, pool:4n*(initial+fee)});
  const {pic, config:c, buyers, outsider:signer, sender, call, transfer, balance, advance} = env;
  const [owner, leader, proposer, donor] = buyers;
  assert.equal(new Set([...buyers, signer, sender].map(key)).size, 6);
  assert.equal(c.token_fee, fee);
  const swap = (...args) => call('swap', signer, ...args);
  const as = (who,...args) => call('governance',who,...args);
  const read = (...args) => as(signer,...args);
  const act = (...args) => as(owner,...args);
  const member = async who => (await read('member',who)).some;
  const seat = async id => (await read('get_neuron',id)).some;
  const auth = async id => (await read('motion_key',id)).some;
  const poll = async id => (await read('proposal',id)).some;
  const vote = async (proposal,id) => (await read('ballots',proposal,id-1n,1))[0];
  const power = id => read('voting_power',id);
  const exit = async id => (await read('neuron_exit',id))?.some;
  const vault = account => balance(c.token,c.governance,account);
  const wallet = (who,sub) => balance(c.token,who,sub);
  const split = async (who,memo) => (await read('split_status',who,memo)).some;
  const history = async domain => (await read('history_capacity',domain)).some;
  const stop = () => pic.stopCanister({canisterId:c.token,sender});
  const restart = () => pic.startCanister({canisterId:c.token,sender});
  const blocks = new Set();

  async function payment(id, state = 'Confirmed') {
    for (let i=0; i<120; i++) {
      const row = (await read('payment_status',id)).some;
      assert.equal(row.id,id);
      if (row.status === state) {
        const p = (await read('payment',row.operation_id)).some;
        assert.equal(p.id,row.operation_id);
        assert.equal(key(p.ledger),key(c.token));
        assert.equal(key(p.sender),key(c.governance));
        assert.deepEqual(p.block,row.block);
        assert.equal(p.failed,false);
        if (state === 'Blocked') {
          assert.equal(p.block,null);
          assert.equal(p.attempts,1);
        } else {
          assert.equal(typeof p.block.some,'bigint');
          assert.ok(!blocks.has(p.block.some),'ledger block reused');
          blocks.add(p.block.some);
        }
        return p;
      }
      assert.equal(row.status,'Pending');
      await pic.tick(4);
    }
    assert.fail('payment '+id+' did not reach '+state);
  }
  async function receipt(id, from, gross, to, sub = [], prior) {
    const p = await payment(id);
    assert.equal(p.gross,gross);
    assert.equal(p.fee,fee);
    assert.equal(key(p.from),key(from));
    assert.equal(key(p.to),key(to));
    assert.equal(key(p.sub),key(sub));
    if (prior) {
      // Only the attempt counter, its timestamp and the receipt can change.
      assert.deepEqual({...p},{...prior,attempts:2,last_attempt:p.last_attempt,block:p.block});
    }
    return p;
  }
  async function open(id,high) {
    assert.equal((await poll(id)).status,'Building');
    assert.equal(await read('continue_roll',id,0n),high);
    assert.equal((await poll(id)).status,'Open');
    return id;
  }
  async function race(method, actor, inputs) {
    const m = ctx.baseline.wire[method];
    const frames = inputs.map(args => ({
      sender:actor, canisterId:c.governance, method:m.methodName, payload:m.encodeRequest(args),
    }));
    return (await submitBatch(pic,frames)).map(bytes => m.decodeResponse(bytes));
  }

  await swap('open_sale');
  for (const who of buyers) {
    await transfer(c.icp,who,c.swap,subaccount('swap',who),3n*UNIT);
    assert.equal(await call('swap',who,'confirm_bid'),3n*UNIT);
  }
  assert.equal(await swap('close_sale'),'Committed');
  const ids = [];
  for (const who of buyers) ids.push(await swap('settle_buyer',who));
  await waitForSettlements(pic,swap,buyers,ids);
  assert.equal(await swap('launch'),null);
  for (const who of buyers) {
    assert.equal((await member(who)).stake,initial);
    assert.equal(await vault(subaccount('stake',who)),initial);
  }
  // Another member exits normally to fund two later unsolicited deposits.
  await as(donor,'start_dissolving');
  await advance(YEAR+DAY);
  await receipt(await as(donor,'disburse'),subaccount('stake',donor),initial,donor);
  assert.equal(await wallet(donor),initial-fee);

  const parent = (await member(owner)).id, guide = (await member(leader)).id;
  const source = subaccount('stake',owner);
  const memo = 0xff01_2345_6789_abcdn, gross = 20n*UNIT;
  const target = childAccount(owner,memo);
  assert.equal(key((await read('neuron_account',parent)).some),key(source));
  await act('follow',guide);
  assert.equal(await act('set_motion_key',0n,some(signer)),1n);
  const original = await seat(parent);
  const oldPower = await power(parent);
  const first = await as(proposer,'propose','Before the split',motion);
  const before = await history(1);
  await assert.rejects(read('split_neuron',parent,gross,memo),/not neuron owner/);
  await assert.rejects(act('split_neuron',parent,10n*UNIT+fee-1n,memo),/below minimum/);
  await assert.rejects(act('split_neuron',parent,90n*UNIT+1n,memo),/below minimum/);
  assert.deepEqual(await history(1),before);
  assert.equal(await read('split_status',owner,memo),null);
  assert.equal(await vault(target),0n);
  assert.deepEqual(await seat(parent),original);

  const execution = await act('split_neuron',parent,gross,memo);
  const sent = await receipt(execution,source,gross,c.governance,target);
  const made = await split(owner,memo), child = made.child;
  assert.equal(made.status,'Confirmed');
  assert.equal(made.parent,parent);
  assert.equal(made.execution,execution);
  assert.equal(made.operation_id,sent.id);
  assert.deepEqual(made.block,sent.block);
  assert.equal(child,5n);
  assert.equal(key((await read('neuron_account',child)).some),key(target));
  assert.equal(await act('split_neuron',parent,gross,memo),execution);
  await assert.rejects(act('split_neuron',parent,gross+1n,memo),/memo already used/);
  assert.equal((await read('stats')).neurons,5n);
  assert.equal(await vault(source),initial-gross);
  assert.equal(await vault(target),gross-fee);
  const born = await seat(child);
  assert.deepEqual({...await member(owner)},{...original,stake:initial-gross});
  assert.deepEqual({...born},{...original,id:child,stake:gross-fee});
  assert.deepEqual((await seat(guide)).followers,[parent,child]);
  const permission = await auth(child);
  assert.equal(key(permission.principal.some),key(signer));
  assert.deepEqual((await act('my_neurons',0n,1n)).map(n=>n.id),[parent]);
  assert.deepEqual((await act('my_neurons',parent,1n)).map(n=>n.id),[child]);
  assert.deepEqual(await act('my_neurons',child,1n),[]);
  assert.deepEqual(await read('my_neurons',0n,10n),[]);

  // Only the original stake was eligible when the first roll was submitted.
  await open(first,4n);
  assert.equal((await vote(first,parent)).power,oldPower);
  assert.equal(await vote(first,child),undefined);
  await assert.rejects(act('vote_neuron',first,child,true),/ineligible/);
  await act('vote',first,true);
  assert.equal((await poll(first)).status,'Adopted');

  const second = await open(await as(proposer,'propose','Independent choices',motion),5n);
  const frozen = await vote(second,child);
  assert.equal(frozen.power,await power(child));
  await transfer(c.token,donor,c.governance,target,UNIT);
  await assert.rejects(read('top_up_neuron',child,born.stake,UNIT),/top_up_neuron refused/);
  assert.equal(await act('top_up_neuron',child,born.stake,UNIT),born.stake+UNIT);
  await assert.rejects(act('top_up_neuron',child,born.stake,UNIT),/top_up_neuron refused/);
  assert.ok((await seat(child)).since>born.since);
  assert.equal((await seat(child)).stake,await vault(target));
  assert.ok(await power(child)>frozen.power);
  assert.deepEqual(await vote(second,child),frozen);
  assert.deepEqual({...await seat(parent)},{...original,stake:initial-gross});

  // Revoke and unfollow on just the primary. The child's signer can still
  // vote No while the primary casts Yes on the same proposal.
  await act('follow_neuron',parent,0n);
  assert.equal(await act('set_neuron_motion_key',parent,1n,null),2n);
  assert.deepEqual((await seat(guide)).followers,[child]);
  assert.deepEqual(await auth(child),permission);
  await assert.rejects(read('vote_motion',second,parent,1n,true),/not authorized/);
  await read('vote_motion',second,child,permission.revision,false);
  await assert.rejects(act('vote_neuron',second,child,true),/already voted/);
  await act('vote_neuron',second,parent,true);
  assert.equal((await vote(second,parent)).vote,1);
  assert.equal((await vote(second,child)).vote,2);
  assert.equal((await poll(second)).status,'Adopted');

  // The first two decisions closed early. A third filing must wait
  // until the original voting deadline even on a fixed-supply DAO.
  const beforeThird=await history(1);
  await assert.rejects(as(proposer,'propose','Too soon',motion),/recent early decisions/);
  assert.deepEqual(await history(1),beforeThird);
  await pic.setTime(Number((await poll(first)).deadline)*1000);
  await pic.tick(2);

  // Three simultaneous polls. Neither an inherited signer nor a second
  // Yes from the same owner supplies a second critical supporter.
  const copied = await open(await as(proposer,'propose','Copy one vote',motion),5n);
  const alone = await open(await act('propose_neuron',child,'Single owner',feeChange),5n);
  const passed = await open(await act('propose_neuron',parent,'Two owners',feeChange),5n);
  assert.equal((await read('stats')).open,3n);
  assert.equal((await poll(alone)).proposer,child);
  assert.equal((await poll(passed)).proposer,parent);
  await assert.rejects(read('vote_motion',passed,child,permission.revision,true),/critical/);
  await assert.rejects(as(leader,'vote_neuron',passed,child,true),/owner/);
  const replies = await race('vote_neuron',owner,[[alone,parent,true],[passed,child,true]]);
  for (const reply of replies) assert.equal(reply.ok,null,reply.err);
  for (const id of [alone,passed]) {
    const p = await poll(id);
    assert.equal(p.supporters,1n);
    assert.ok(100n*p.yes >= 20n*p.total,'power floor must pass on its own');
    for (const voter of [parent,child]) {
      const b = await vote(id,voter);
      assert.equal(b.vote,1);
      assert.equal(b.copied,false);
    }
  }
  await as(leader,'vote',passed,true);
  assert.equal((await poll(passed)).supporters,2n);
  await as(leader,'vote',copied,false);
  assert.equal((await vote(copied,child)).copied,true);
  assert.equal((await vote(copied,child)).vote,2);
  assert.equal((await vote(copied,parent)).vote,0);
  await act('vote',copied,true);
  assert.equal((await poll(copied)).status,'Adopted');
  await advance(6n*DAY);
  assert.equal(await read('finalize',alone),'Rejected');
  assert.equal(await read('finalize',passed),'Adopted');
  assert.equal((await seat(child)).fees,UNIT);
  assert.equal((await seat(parent)).fees,0n);
  await advance(DAY);
  await read('execute_fee',passed);
  await assert.rejects(read('execute_fee',passed),/already executed/);
  assert.equal((await read('stats')).fee,2n*UNIT);

  // The same memo is independent for another owner. A stopped ledger
  // leaves an inactive child. Revocation must survive a helper resuming it.
  await as(leader,'set_motion_key',0n,some(signer));
  await stop();
  const blockedId = await as(leader,'split_neuron',guide,gross,memo);
  const priorSplit = await payment(blockedId,'Blocked');
  const embryo = await split(leader,memo);
  assert.equal(embryo.status,'Pending');
  assert.equal(await power(embryo.child),0n);
  assert.equal((await seat(embryo.child)).stake,0n);
  assert.equal(await as(leader,'split_neuron',guide,gross,memo),blockedId);
  await assert.rejects(as(leader,'start_dissolving_neuron',embryo.child),/refused/);
  await as(leader,'set_motion_key',1n,null);
  await restart();
  await advance(301n);
  await act('resume_payment',blockedId);
  const otherAccount = childAccount(leader,memo);
  await receipt(blockedId,subaccount('stake',leader),gross,c.governance,otherAccount,priorSplit);
  assert.equal((await split(leader,memo)).status,'Confirmed');
  assert.equal((await auth(embryo.child)).principal,null);
  assert.equal(await vault(otherAccount),gross-fee);
  assert.equal(await vault(subaccount('stake',leader)),initial-gross);
  assert.equal((await seat(embryo.child)).followers.length,0);

  const leave = (id,amount,expected,to=null) =>
    act('disburse_neuron',id,amount===null?null:some(amount),expected,to);
  const parentBefore = await seat(parent);
  await assert.rejects(leave(child,null,0n),/locked/);
  await assert.rejects(read('start_dissolving_neuron',child),/refused/);
  await act('start_dissolving_neuron',child);
  await advance(DAY);
  await act('stop_dissolving_neuron',child);
  assert.equal((await seat(child)).delay,YEAR-DAY);
  await act('extend_neuron_delay',child,2n*YEAR);
  await act('start_dissolving_neuron',child);
  const unlocking = await seat(child);
  await pic.setTime(Number(unlocking.unlock-1n)*1000);
  await pic.tick(4);
  await assert.rejects(leave(child,5n*UNIT,0n),/locked/);
  await advance(1n);

  const chosen = Buffer.alloc(32,0x71), other = Buffer.alloc(32,0x73);
  const to = destination(leader,chosen);
  const held = await history(1);
  await assert.rejects(read('disburse_neuron',child,null,0n,to),/refused/);
  for (const invalid of [fee, born.stake+1n, born.stake-fee]) {
    await assert.rejects(leave(child,invalid,0n,to),/disburse_neuron refused/);
  }
  const unusedMint = Principal.selfAuthenticating(new TextEncoder().encode('civic-local-unused-mint'));
  for (const invalid of [destination(unusedMint),destination(unusedMint,Buffer.alloc(32)),
                         destination(c.governance),destination(c.governance,source),
                         destination(c.root),destination(c.swap,source),
                         destination(c.governance,Buffer.alloc(32,0x52)), destination(leader,[1])]) {
    await assert.rejects(leave(child,5n*UNIT,0n,invalid),/disburse_neuron refused/);
  }
  assert.equal(await exit(child),undefined);
  assert.deepEqual(await history(1),held);
  assert.deepEqual(await seat(child),unlocking);
  assert.equal(await vault(target),born.stake+UNIT);

  const sweep = await leave(child,5n*UNIT,0n,to);
  await receipt(sweep,target,UNIT,c.governance);
  assert.equal((await exit(child)).stage,'Fees');
  assert.equal((await exit(child)).generation,1n);
  assert.equal(await vault(target),born.stake);
  assert.equal(await wallet(c.governance),c.reserve+UNIT-fee);
  assert.equal(await wallet(leader,chosen),0n);

  // Both authorized calls expect generation one. Submit before ticking so
  // the ledger outage can expose the winning intent prior to any payment.
  await stop();
  const competing = [chosen,other].map(sub => [child,some(5n*UNIT),1n,destination(leader.toUint8Array(),sub)]);
  const exits = await race('disburse_neuron',owner,competing);
  const winner = exits.findIndex(r=>'ok' in r);
  assert.ok(winner>=0);
  assert.match(exits[1-winner].err,/stale|progress|pending/);
  const accepted = exits[winner].ok, winningSub = [chosen,other][winner];
  const prior = await payment(accepted,'Blocked');
  assert.equal(key(prior.sub),key(winningSub));
  assert.equal((await exit(child)).generation,2n);
  assert.equal((await seat(child)).stake,born.stake);
  await restart();
  await advance(301n);
  await as(proposer,'resume_payment',accepted);
  const partial = await receipt(accepted,target,5n*UNIT,leader,winningSub,prior);
  const rem = born.stake-5n*UNIT;
  assert.deepEqual((await exit(child)).block,partial.block);
  assert.equal((await exit(child)).execution,accepted);
  assert.equal((await seat(child)).stake,rem);
  assert.equal((await seat(child)).unlock,unlocking.unlock);
  assert.equal((await seat(child)).withdrawing,false);
  assert.deepEqual(await auth(child),permission);
  assert.equal((await seat(child)).follow,guide);
  assert.equal(await vault(target),rem);
  assert.equal(await wallet(leader,winningSub),5n*UNIT-fee);
  assert.equal(await wallet(leader,[other,chosen][winner]),0n);
  assert.equal(await wallet(leader),0n);
  await assert.rejects(leave(child,5n*UNIT,1n,destination(owner)),/stale/);
  assert.equal((await exit(child)).execution,accepted);
  assert.deepEqual(await seat(parent),parentBefore);

  await transfer(c.token,donor,c.governance,target,UNIT);
  const full = await leave(child,null,2n,destination(proposer));
  await receipt(full,target,rem,proposer);
  assert.equal(await wallet(proposer),rem-fee);
  assert.equal((await exit(child)).generation,3n);
  assert.equal((await seat(child)).stake,0n);
  assert.equal((await auth(child)).principal,null);
  assert.deepEqual((await seat(guide)).followers,[]);
  assert.equal(await vault(target),UNIT);
  await assert.rejects(read('refund_child_unstaked',child,3n),/refused/);
  const refund = await act('refund_child_unstaked',child,3n);
  await receipt(refund,target,UNIT,owner);
  assert.equal(await vault(target),0n);
  assert.equal(await wallet(owner),UNIT-fee);
  assert.deepEqual(await seat(parent),parentBefore);
  assert.equal(await read('stake_exit',owner),null);

  // The primary can also pay a chosen subaccount, then exit in full
  // through the original client with the original default destination.
  await act('start_dissolving');
  await advance(YEAR+DAY);
  const amount = 5n*UNIT;
  await receipt(await leave(parent,amount,0n,destination(donor,chosen)),source,amount,donor,chosen);
  assert.equal(await wallet(donor,chosen),amount-fee);
  assert.equal(await vault(source),initial-gross-amount);
  assert.equal((await member(owner)).stake,initial-gross-amount);
  const last = await act('disburse');
  await receipt(last,source,initial-gross-amount,owner);
  assert.equal(await act('disburse'),last);
  assert.equal(await vault(source),0n);
  assert.equal(await wallet(owner),UNIT+initial-gross-amount-2n*fee);
  assert.equal(await act('split_neuron',parent,gross,memo),execution);
  assert.equal((await read('stats')).neurons,6n);
  assert.equal(blocks.size,9);

  // All CIV fees (four sale transfers, nine governance transfers, two
  // direct deposits) are independently visible in total supply.
  const reply = await pic.queryCall({canisterId:c.token,method:'icrc1_total_supply',arg:IDL.encode([],[])});
  const [supply] = IDL.decode([IDL.Nat],new Uint8Array(reply));
  assert.equal(supply,c.pool+c.reserve-15n*fee);
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('SNS neuron journeys verified',JSON.stringify({
    splits:2, simultaneousPolls:3, support:[1,2], distinctPayments:blocks.size,
    recovered:2, partialChild:String(5n*UNIT-fee), remaining:String(rem), supply:String(supply),
  }));
  return {splits:2, polls:5, recovered:2, receipts:blocks.size};
}
