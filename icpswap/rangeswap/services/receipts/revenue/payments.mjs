// Two independent sends on the same ledger. Observe the actual debit before
// advancing the local clock, then require an unchanged pending receipt.
import assert from 'node:assert/strict';
import {readTransfer,checkTransfer} from '../registered12v3/official.mjs';

const account = owner=>({owner,subaccount:[]});
const bytes = id=>id.toUint8Array();
const fee = 3n, first = 5n, second = 15n, end = 21n;

export function payments(ctx,f) {
  const {pic,sender} = ctx;
  const {alice,registry,receiver,gov,registryWire,wire,fees,creator,govern,revenue,
    b:bank,side,height,balance} = f;
  const {actor} = bank;
  const recipient = bytes(receiver), transfer = [1n,recipient,60n,fee];
  const request = [1n,0,side,bytes(gov)];
  const spend = async ()=>(await govern('treasury_status',1n))?.some;
  const command = async ()=>(await fees('status')).active;
  let debit, payout;

  async function balances(size,wallet,vault,held,governance) {
    const supply = await actor.icrc1_total_supply();
    assert.deepEqual([await height(),await balance(alice),await balance(registry),
      await balance(receiver),await balance(gov)],[size,wallet,vault,held,governance]);
    // Genesis was one mint. Each subsequent approval or transfer costs 3.
    // The governance receipt stays in circulating supply.
    assert.equal(supply,13_002n-(size-1n)*fee);
    assert.equal(supply,wallet+vault+held+governance);
    const grant = await actor.icrc2_allowance({account:account(alice),spender:account(registry)});
    assert.equal(grant.allowance,0n);
    return {wallet,vault,receiver:held,governance,height:size,supply,archive:bank.archiveHash};
  }

  async function liabilities(paid,pending) {
    const r = await revenue();
    assert.deepEqual([r.earned,r.paid,r.pending],[60n,paid,pending]);
    assert.deepEqual([r.free,r.refundable],[16n,12n]);
    assert.equal((await creator('wallet')).available,r.free);
    assert.equal((await creator('operation',4n)).state,4);
  }

  async function timeout(canisterId,who,codec,args,block,observe,expected) {
    assert.equal(await height(),block);
    const ticket = await pic.client.submitCall({canisterId,sender:who,
      method:codec.methodName,payload:codec.encodeRequest(args)});
    for (let i=0; i<32 && await height()===block; ++i) await pic.tick();
    assert.equal(await height(),block+1n);
    const pending = await observe();
    await pic.advanceTime(65_000);
    await pic.tick(20);
    const body = (await pic.client.awaitCall(ticket)).body;
    assert.equal(codec.decodeResponse(new Uint8Array(body)),expected);
    assert.deepEqual(await observe(),pending);
    return pending;
  }

  // Fill the intervening blocks without moving another token between
  // principals. Revoke the grant on the last block of each interval.
  async function pad(start,stop) {
    for (let i=start; i<stop; ++i) {
      const prior = i-start;
      const result = await actor.icrc2_approve({spender:account(registry),
        amount:i+1n===stop ? 0n : prior+1n,expected_allowance:[prior],
        fee:[fee],from_subaccount:[],expires_at:[],memo:[],created_at_time:[]});
      assert.deepEqual(result,{Ok:i});
    }
    await pic.tick(20);
  }

  async function archived(block,from,to,gross,time) {
    const tx = await readTransfer(ctx,bank,block,true);
    checkTransfer(tx,account(from),account(to),gross,fee);
    assert.equal(tx.ts.Nat,time);
    const memo = Buffer.alloc(24);
    if (block===first) {
      memo.write('rsxtre01');
      memo.writeBigUInt64BE(1n,8);
      memo.writeBigUInt64BE(time,16);
    } else {
      memo.write('rsx-fee-action-1');
      memo.writeBigUInt64BE(1n,16);
    }
    assert.deepEqual(Buffer.from(tx.memo.Blob),memo);
  }

  async function treasury() {
    await balances(first,12_902n,88n,0n,0n);
    await liabilities(0n,false);
    assert.equal(await creator('transfer_surplus',...transfer),3);
    assert.equal(await govern('transfer_validate',1n,recipient,61n,fee),5);
    assert.equal(await govern('transfer_validate',...transfer),0);
    assert.equal(await spend(),undefined);
    debit = await timeout(registry,gov,registryWire.transfer_surplus,transfer,first,spend,10);
    assert.deepEqual([debit.id,debit.recipient,debit.gross,debit.fee,debit.balance,
      debit.state,debit.block],[1n,recipient,60n,fee,88n,1,null]);
    assert.ok(debit.time>0n);
    await balances(first+1n,12_902n,28n,57n,0n);
    await liabilities(0n,true);
    assert.equal(await creator('treasury_status',1n),null);
    assert.equal(await govern('transfer_surplus',...transfer),9);
    assert.equal(await govern('transfer_surplus',2n,recipient,60n,fee),6);
    await pad(first+1n,second);
    await balances(second,12_875n,28n,57n,0n);
    await archived(first,registry,receiver,60n,debit.time);
    assert.deepEqual(await spend(),debit);
    return debit;
  }

  async function governance() {
    assert.deepEqual({...await spend()},{...debit,state:2,block:{some:first}});
    await liabilities(60n,false);
    assert.equal(await govern('transfer_validate',2n,recipient,4n,fee),5);
    await balances(second,12_875n,28n,57n,0n);
    await assert.rejects(f.foreign('transfer_all',...request),/controller required/);
    assert.equal(await fees('transfer_all',...request),true);
    assert.equal(await fees('transfer_all',...request),false);
    payout = await timeout(receiver,sender,wire.advance,[],second,command,true);
    assert.deepEqual([payout.id,payout.actor,payout.nonce,payout.kind,payout.route,
      payout.side,payout.recipient,payout.amount,payout.sent_amount,payout.stage],
      [1n,bytes(sender),1n,4,0,side,bytes(gov),57n,54n,2]);
    assert.deepEqual([payout.allowance,payout.wallet_ok,payout.paid,payout.completed,
      side===0?payout.fee0:payout.fee1],[false,false,0n,0n,fee]);
    assert.ok(payout.sent_at>=payout.started && payout.sent_at>debit.time);
    await balances(second+1n,12_875n,28n,0n,54n);
    assert.deepEqual(await fees('events',3,0n,32),[]);
    assert.equal(await fees('transfer_all',2n,0,side,bytes(gov)),false);
    await pad(second+1n,end);
    await balances(end,12_860n,28n,0n,54n);
    await archived(second,receiver,gov,57n,payout.sent_at);
    assert.deepEqual(await command(),payout);
    return payout;
  }

  async function audit() {
    assert.deepEqual({...await spend()},{...debit,state:2,block:{some:first}});
    const s = await fees('status');
    assert.deepEqual([s.completed,s.active.id,s.lease],[1n,0n,0n]);
    const rows = await fees('events',3,0n,32);
    assert.equal(rows.length,1);
    assert.ok(rows[0].completed>=payout.sent_at);
    assert.deepEqual({...rows[0]},{...payout,stage:6,code:0,paid:54n,wallet_block:second,
      wallet_ok:true,completed:rows[0].completed});
    assert.deepEqual(await fees('logs',0n,32),rows);
    assert.equal((await fees('info')).burn_enabled,false);
    await archived(first,registry,receiver,60n,debit.time);
    await archived(second,receiver,gov,57n,payout.sent_at);
    const r = await revenue();
    assert.deepEqual([r.earned,r.paid,r.pending,r.free+r.refundable],[60n,60n,false,28n]);
    assert.equal((await creator('wallet')).available,r.free);
    assert.equal(await govern('transfer_validate',2n,recipient,4n,fee),5);
    return balances(end,12_860n,28n,0n,54n);
  }
  return {treasury,governance,audit};
}
