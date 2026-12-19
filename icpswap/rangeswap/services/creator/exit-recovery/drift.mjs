// With the first creator's 3-atom payment still pending, raise the fee on
// the actual ledger. The second creator must authorize their own new terms.
import assert from 'node:assert/strict';
import {alice,bob} from '../../../test/rehearse.mjs';
import {readTransfer,checkTransfer} from '../../receipts/registered12v3/official.mjs';
import {exitJournal} from './journal.mjs';
import {exitRecovery} from './recovery.mjs';
import {preview} from './fixture.mjs';

export async function changeFee(f,checkpoint) {
  const {registry,options:{manager,now},rootKey,wire,bank,reader,creator,stranger,govern,pic} = f;
  const scope = {registry,manager,rootKey,registryWire:wire,owner:bob};
  const db = checkpoint+'-peer.db';
  const open = create=>exitJournal({...scope,file:db,create});
  const config = journal=>({...scope,sequence:2,file:checkpoint+'-peer',now,journal,reader,
    connected:()=>bob,ledger:()=>bank.actor,registryCall:()=>stranger});
  const pending = await creator('exit_receipt',17);
  const old = await stranger('exit_receipt',1);
  assert.deepEqual([old.state,old.fee,pending.state,pending.fee],[3,3n,1,3n]);
  const expires = await now()+200_000_000_000n;
  const journal = open(true);
  let dispatches = 0;
  const signer = {rootKey,getPrincipal:async()=>bob,async update(canisterId,{methodName,arg}){
    assert.equal(++dispatches,1);
    assert.equal(canisterId.toText(),registry.toText());
    assert.equal(methodName,'withdraw_exit');
    const reply = await pic.updateCall({canisterId,sender:bob,method:methodName,arg});
    return {reply:new Uint8Array(reply)};
  }};
  try {
    const wallet = exitRecovery(config(journal));
    const earlier = await wallet.reviewWithdrawal(expires);
    assert.deepEqual([earlier.gross,earlier.fee,earlier.net],[12n,3n,9n]);
    await f.increaseFee();
    await assert.rejects(wallet.confirm(earlier,signer,async()=>true), /Ledger fee changed/);
    await assert.rejects(wallet.reviewWithdrawal(expires), /Ledger fee changed/);
    assert.equal(await stranger('refresh_manager_fee'),3);
    assert.equal(await govern('refresh_manager_fee'),0);
    assert.equal(journal.intent(2),null);
    assert.equal(dispatches,0);
    assert.deepEqual(await creator('exit_receipt',17),pending);
    assert.deepEqual(await stranger('exit_receipt',1),old);
    const changed = await wallet.reviewWithdrawal(expires);
    assert.deepEqual([changed.revision,changed.fee,changed.net],[earlier.revision+1,4n,8n]);
    wallet.invalidate();
  } finally { journal.close(); }

  // Verify Alice first. Her proof and the private receipt must still show
  // a fee of three. Then reopen Bob's session and pay exactly eight.
  return async()=>{
    const paid = await creator('exit_receipt',17);
    assert.deepEqual([paid.state,paid.fee,paid.block.some],[2,3n,5n]);
    const peer = open(false);
    try {
      const wallet = exitRecovery(config(peer));
      const plan = await wallet.reviewWithdrawal(expires);
      const result = await wallet.confirm(plan,signer,async copy=>{
        assert.deepEqual([copy.gross,copy.fee,copy.net],[12n,4n,8n]);
        await preview({...f,sequence:2},copy,bob,4n);
        return true;
      });
      assert.deepEqual([result.status,result.block,dispatches],['paid',11n,1]);
      assert.equal(peer.intent(2).fee,4n);
      const sender = {owner:registry,subaccount:[]}, recipient = {owner:bob,subaccount:[]};
      const tx = await readTransfer({pic,sender:f.sender},bank,11n,false);
      checkTransfer(tx,sender,recipient,12n,4n);
      const memo = Buffer.from(tx.memo.Blob);
      assert.deepEqual([memo.toString('ascii',0,8),memo.readBigUInt64BE(8),memo.readBigUInt64BE(16),
        tx.ts.Nat],['rsxext01',19n,2n,result.created]);
      const amount = account=>bank.actor.icrc1_balance_of(account);
      const net = await amount(recipient), vault = await amount(sender);
      assert.deepEqual([net,vault,await amount({owner:alice,subaccount:[]})],[8n,0n,12960n]);
      assert.equal(await bank.actor.icrc1_total_supply(),12968n);
      assert.deepEqual(await stranger('exit_receipt',1),old);
      assert.deepEqual(await creator('exit_receipt',17),paid);
      assert.equal((await stranger('wallet')).available,0n);
      const totals = (await govern('revenue')).some;
      assert.deepEqual([totals.free,totals.pending,totals.refundable,totals.earned],[0n,false,0n,0n]);
      const height = (await bank.actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
      assert.equal(height,12n);
      return {net,vault,height,fee:result.fee,sequence:2,block:result.block,ordinal:19n,dispatches};
    } finally { peer.close(); }
  };
}
