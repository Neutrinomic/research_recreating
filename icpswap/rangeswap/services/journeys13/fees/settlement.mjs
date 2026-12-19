// One continuous local transaction chain. Only the LP and creators receive
// fixture mints. The receiver gets funds solely from the registry and pool.
import assert from 'node:assert/strict';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {openMarket,fundMarket,nextBlock} from '../../fees/test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {pic,sender,canisterId:self,call,baseline}=ctx;
  const {a,b,id:pool,asPoolOwner:invoke,registry,registryWire,gov,govern,bank}=await openMarket(ctx);
  const fees=(name,...args)=>call(baseline,name,...args);
  const status=()=>fees('status');
  const creator=client(pic,registry,registryWire,sender);
  const revenue=async()=>{
    const r=(await govern('revenue')).some;
    return [r.free,r.refundable,r.earned,r.paid,r.pending];
  };
  assert.equal(bank.id.toText(),a.id.toText());
  assert.deepEqual([a.fee,b.fee],[2n,3n]);
  assert.equal(await fees('configure',bytes(a.id),bytes(b.id),bytes(gov)),true);
  assert.equal(await fees('bind_registry',bytes(registry)),true);
  assert.equal(await invoke('set_fee_receiver',bytes(self)),true);
  assert.deepEqual((await fees('base_balances')).some,[0n,0n,2n,3n]);
  assert.equal(await b.balance(gov),0n);

  // The competing creators have 13 atoms left, with 3 earned by governance.
  // Reserve another right at a different tier and keep it through settlement.
  assert.deepEqual(await revenue(),[13n,0n,3n,0n,false]);
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  await bank.mint(sender,12n);
  await bank.approve(sender,10n);
  assert.equal((await creator('move_funds',1n,2,8n,2n,expires)).state,2);
  const right=await creator('issue',2n,bytes(a.id),bytes(b.id),500,3n,expires);
  assert.equal(right.state,4);
  assert.deepEqual(await revenue(),[18n,3n,3n,0n,false]);
  assert.equal(await bank.balance(registry),24n);
  const transfer=[1n,bytes(self),3n,2n];
  assert.equal(await creator('transfer_surplus',...transfer),3);
  assert.equal(await govern('transfer_validate',1n,bytes(self),4n,2n),5);
  assert.equal(await govern('transfer_validate',...transfer),0);
  const debit=await nextBlock(a);
  await a.actor.set_fault(2);
  assert.equal(await govern('transfer_surplus',...transfer),10);
  assert.deepEqual(await revenue(),[18n,3n,3n,0n,true]);
  assert.equal(await govern('transfer_surplus',...transfer),9);
  assert.equal(await govern('transfer_surplus',2n,bytes(self),3n,2n),6);
  assert.equal(await bank.balance(registry),21n);
  assert.equal(await a.balance(self),1n);
  assert.equal(await creator('reconcile_surplus',1n,{some:debit}),false);
  assert.equal(await govern('reconcile_surplus',1n,{some:debit-1n}),false);
  assert.equal(await govern('reconcile_surplus',1n,{some:debit}),true);
  assert.equal(await govern('reconcile_surplus',1n,{some:debit}),false);
  const receipt=(await govern('treasury_status',1n)).some;
  assert.deepEqual([receipt.state,receipt.balance,receipt.block.some],[2,24n,debit]);
  assert.deepEqual(await revenue(),[18n,3n,3n,3n,false]);
  assert.equal(await govern('transfer_surplus',2n,bytes(self),3n,2n),5);

  // Earn protocol fees on real liquidity. Claim LP earnings separately.
  const {terms,position,settled}=await fundMarket(ctx,{a,b,pool,asPoolOwner:invoke},
    5_000_000n,3_000_000n,1_000_000_000n);
  const amount=2_000_000n;
  const quote=await invoke('quote',true,amount);
  assert.equal(quote.used,amount);
  assert.equal(await invoke('submit',{...terms,id:4n,amount,route:0,zero_for_one:true,
    minimum:quote.gross,partial:false}),0);
  assert.equal((await settled(4n)).decision,2);
  assert.equal(await invoke('liquidity',{...position,id:5n,position:1n,op:3,lower:0,upper:0,
    desired0:0n,desired1:0n,liquidity:[]}),0);
  await settled(5n);
  const accrued=(await invoke('pool_terms')).protocol0;
  assert.ok(accrued>10n*a.fee);
  const before=await a.balance(pool);
  assert.equal(await a.balance(self),1n);
  const policy=(await status()).policy;
  assert.equal(await fees('set_policy',{...policy,to_ics:true,to_governance:true}),true);
  const until=async phase=>{
    for (let i=0;i<48;i++) {
      const current=await status();
      assert.equal(current.sync_failed,false);
      if (current.phase===phase) return;
      await fees('advance');
      await pic.tick(4);
    }
    assert.fail('receiver did not reach phase '+phase);
  };
  assert.equal(await fees('start',false),true);
  await until(2);
  const [claim,empty]=await fees('events',1,0n,32);
  assert.deepEqual([claim.code,claim.amount,claim.paid,empty.paid],[0,accrued,accrued-a.fee,0n]);
  assert.equal(await a.balance(pool),before-accrued);
  assert.equal((await invoke('pool_terms')).protocol0,0n);
  const input=1n+claim.paid;
  assert.equal(await a.balance(self),input);
  assert.equal((await fees('events',2,0n,32)).length,0);
  await pic.advanceTime(1801000);
  await until(5);
  const converted=await fees('events',2,0n,32);
  assert.equal(converted.length,1);
  const [trade]=converted;
  assert.deepEqual([trade.kind,trade.code,trade.amount,trade.forced,trade.allowance],[2,0,input,false,false]);
  assert.deepEqual([trade.staged_residual,trade.deposited],[a.fee,input-3n*a.fee]);
  assert.ok(trade.minimum>0n && trade.reference>0n && trade.output>=trade.minimum);
  assert.equal(trade.paid,trade.output-b.fee);
  assert.deepEqual((await fees('balances',0,0)).some,[0n,a.fee,0n,a.fee]);
  assert.equal(await a.balance(pool),before-accrued+trade.deposited);
  assert.equal(await b.balance(self),trade.paid);

  // Require exact ICRC-3 evidence on the final governance payment as well.
  const block=await nextBlock(b);
  await b.actor.set_fault(2);
  await fees('advance');
  const pending=await status();
  assert.equal(pending.active.stage,2);
  const id=pending.active.id;
  assert.equal((await fees('events',3,0n,32)).length,0);
  assert.equal(await fees('recover_worker',pending.generation,5,id,true),false);
  assert.equal(await fees('confirm_transfer',id,block-1n),false);
  assert.equal(await fees('confirm_transfer',id,block),true);
  assert.equal(await fees('confirm_transfer',id,block),false);
  await until(0);
  const payments=await fees('events',3,0n,32);
  assert.equal(payments.length,1);
  const [payment]=payments;
  assert.deepEqual([payment.id,payment.code,payment.wallet_block,payment.paid],[id,0,block,trade.paid-b.fee]);
  assert.deepEqual([...payment.recipient],[...bytes(gov)]);
  assert.equal(await b.balance(gov),payment.paid);
  assert.equal((await fees('info')).burn_enabled,false);
  assert.deepEqual((await fees('base_balances')).some,[0n,0n,2n,3n]);

  // A reserved right still returns at its purchase price after both lost replies.
  assert.deepEqual(await revenue(),[18n,3n,3n,3n,false]);
  const returned=await creator('return_code',3n,right.ticket,
    (BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n);
  assert.deepEqual([returned.state,returned.amount,(await creator('wallet')).available],[2,3n,8n]);
  assert.deepEqual(await revenue(),[21n,0n,3n,3n,false]);
  assert.equal(await bank.balance(registry),21n);
  console.log('J19_SETTLEMENT',JSON.stringify({treasuryGross:3n,treasuryNet:1n,protocolGross:accrued,
    protocolNet:claim.paid,input,deposit:trade.deposited,staged:trade.staged_residual,
    minimum:trade.minimum,output:trade.output,governanceNet:payment.paid,refunded:returned.amount,
    backedWallets:await bank.balance(registry)},(_,v)=>typeof v==='bigint'?String(v):v));
}
