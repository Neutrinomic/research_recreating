import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {fixture,nextBlock} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';
const bytes=p=>p.toUint8Array();
const account=(owner,subaccount=[])=>({owner,subaccount});

export async function seed(ctx) {
  const {pic,canisterId:self,call,callAs,baseline,sender}=ctx;
  const {a:icp,b:ics,pool}=await fixture(ctx);
  const fees=(name,...args)=>call(baseline,name,...args);
  const status=()=>fees('status');
  const next=()=>fees('advance');
  const events=(group,after=0n,limit=32)=>fees('events',group,after,limit);
  const gov=Principal.selfAuthenticating(Uint8Array.of(42));
  const guest=Principal.selfAuthenticating(Uint8Array.of(13));
  const destination=bytes(gov);
  const request=(nonce,kind,amount=0n,choice=0,value=0n)=>
    fees('request',nonce,kind,0,0,amount,choice,value,destination);
  const finish=async id=>{
    for(let i=0;i<32;i++) {
      if((await status()).completed>=id) return (await fees('logs',id-1n,1))[0];
      await next();
      await pic.tick(4);
    }
    assert.fail('receiver did not finish command '+id);
  };

  assert.equal(await fees('configure',bytes(icp.id),bytes(ics.id),destination),true);
  assert.equal(await fees('register',bytes(pool),bytes(icp.id),bytes(ics.id),3000,false,false,true),true);
  const info=await fees('info');
  assert.equal(info.controller,true);
  assert.deepEqual([...info.receiver],[...bytes(self)]);
  assert.ok(info.cycles_low>0n || info.cycles_high>0n);
  assert.equal(info.burn_enabled,false);
  assert.equal(info.earliest_log,0n);
  assert.equal((await callAs(guest,baseline,'info')).controller,false);
  assert.deepEqual((await fees('tokens')).map(t=>[...t]),[[...bytes(icp.id)],[...bytes(ics.id)]]);
  assert.deepEqual(await fees('routes'),[await fees('route',0)]);
  assert.deepEqual((await fees('base_balances')).some,[0n,0n,2n,3n]);
  await ics.actor.set_fee(4n);
  assert.deepEqual((await fees('base_balances')).some,[0n,0n,2n,4n]);
  await ics.actor.set_fee(3n);
  for(const [method,args] of [
    ['base_balances',[]],['recover_worker',[0n,0,0n,false]],['confirm_pool',[1n,1n,0n]],
    ['transfer_all',[1n,0,0,destination]],['retry_skipped',[1n,1n,1,100n]],
  ]) await assert.rejects(callAs(guest,baseline,method,...args),/controller required/);
  const policy=(await status()).policy;
  assert.equal(policy.to_ics,false);
  assert.equal(policy.to_governance,false);
  assert.equal(await fees('set_policy',{...policy,icp_seconds:3599n}),false);
  assert.equal(await fees('set_policy',{...policy,other_seconds:3599n}),false);
  // A stale reset cannot cancel a later run, and abandoning a cycle
  // clears its reference without clearing any paid records.
  assert.equal(await fees('start',true),true);
  const abandoned=await status();
  assert.equal((await fees('info')).can_cancel,true);
  assert.equal(await fees('recover_worker',abandoned.generation,1,0n,true),true);
  assert.equal(await fees('start',true),true);
  assert.equal(await fees('recover_worker',abandoned.generation,1,0n,true),false);
  await finish(2n);
  await next();
  assert.equal((await status()).phase,2);
  assert.equal((await events(1)).length,2);
  await pic.advanceTime(1801000);
  await next();
  assert.equal((await status()).phase,0);
  assert.equal((await events(3)).length,0);

  // The receiver itself owns this staging account. Even a controller
  // cannot substitute a receipt or clear an unresolved pool command.
  const sub=new Uint8Array(32);
  sub[0]=bytes(self).length; sub.set(bytes(self),1);
  await icp.actor.mint(account(pool,[sub]),96n);
  const sweepBlock=await nextBlock(icp);
  assert.ok(sweepBlock>0n);
  await icp.actor.set_fault(2);
  assert.equal(await request(1n,5),true);
  await next();
  await pic.tick(48);
  const pending=await status();
  assert.equal(pending.active.stage,3);
  assert.equal(await fees('recover_worker',pending.generation,0,3n,true),false);
  assert.equal(await fees('confirm_pool',3n,2n,sweepBlock),false);
  assert.equal(await fees('confirm_pool',3n,1n,sweepBlock-1n),false);
  assert.equal((await status()).completed,2n);
  assert.equal(await fees('confirm_pool',3n,1n,sweepBlock),true);
  assert.equal(await fees('confirm_pool',3n,1n,sweepBlock),false);
  const sweep=await finish(3n);
  assert.equal(sweep.deposited,94n);
  assert.deepEqual((await fees('balances',0,0)).some,[0n,0n,94n,2n]);
  assert.equal((await events(5))[0].id,3n);

  // Credit, including staged recovery, can be exchanged without a wallet debit.
  assert.equal(await request(2n,3),true);
  const swap=await finish(4n);
  assert.equal(swap.code,0);
  assert.equal(swap.deposited,94n);
  assert.ok(swap.reference>0n && swap.minimum>0n && swap.output>=swap.minimum);
  assert.equal(swap.sent_at,0n);
  assert.equal(await icp.balance(self),0n);
  assert.equal(await ics.balance(self),swap.paid);
  assert.equal(await ics.balance(gov),0n);
  assert.equal(await fees('transfer_all',3n,0,1,bytes(self)),false);
  assert.equal(await fees('transfer_all',3n,0,1,bytes(guest)),true);
  const transfer=await finish(5n);
  assert.equal(transfer.paid,swap.paid-3n);
  assert.equal(await ics.balance(guest),transfer.paid);
  assert.equal(await ics.balance(self),0n);
  assert.equal((await events(3)).length,0);
  assert.equal(await fees('transfer_all',3n,0,1,destination),false);

  // An expired reference fails before a debit. Only an explicit override
  // can retry this skipped conversion. No other work may race the retry.
  await icp.actor.mint(account(self),100n);
  assert.equal(await fees('set_policy',{...policy,max_age:1840n}),true);
  await pic.advanceTime(60000);
  assert.equal(await request(4n,2),true);
  const refused=await finish(6n);
  assert.equal(refused.code,3);
  assert.equal(refused.sent_at,0n);
  assert.equal(await icp.balance(self),100n);
  assert.equal(await fees('retry_skipped',6n,5n,1,5001n),false);
  assert.equal(await fees('retry_skipped',6n,5n,1,500n),true);
  assert.equal(await fees('retry_skipped',6n,6n,2,0n),false);
  assert.equal(await fees('start',true),false);
  const retry=await finish(7n);
  assert.equal(retry.code,0);
  assert.equal(retry.forced,true);
  assert.deepEqual([...retry.actor],[...bytes(sender)]);
  assert.equal(retry.choice,1);
  assert.equal(retry.value,500n);
  assert.ok(retry.minimum>0n);
  assert.equal(await fees('retry_skipped',6n,6n,2,0n),false);
  assert.equal((await events(6)).at(-1).id,6n);
  assert.equal((await events(2,4n,1))[0].id,6n);
  assert.deepEqual((await events(2,6n)).map(x=>x.id),[7n]);

  // Actual ICP to ICS settlement then governance transfer. Debit proof
  // arrives after the transfer callback is lost. No supply burn is inferred.
  await icp.actor.mint(account(self),100n);
  assert.equal(await fees('set_policy',{...policy,to_ics:true,to_governance:true}),true);
  assert.equal(await fees('start',true),true);
  await finish(9n);
  await next();
  await pic.advanceTime(1801000);
  await next();
  assert.equal((await status()).phase,4);
  const converted=await finish(10n);
  assert.equal(converted.kind,2);
  assert.equal(converted.choice,0);
  assert.equal(converted.code,0);
  assert.ok(converted.reference>0n && converted.minimum>0n && converted.paid>0n);
  assert.equal(retry.staged_residual,2n);
  assert.equal(converted.staged_residual,4n);
  assert.deepEqual((await fees('balances',0,0)).some,[0n,4n,0n,2n]);
  await next();
  assert.equal((await status()).phase,5);
  const gross=await ics.balance(self);
  assert.equal(gross,retry.paid+converted.paid);
  const index=await nextBlock(ics);
  await ics.actor.set_fault(2);
  await next();
  const waiting=await status();
  assert.equal(waiting.active.stage,2);
  assert.equal((await events(3)).length,0);
  assert.equal(await fees('recover_worker',waiting.generation,5,11n,true),false);
  assert.equal(await fees('confirm_transfer',11n,index-1n),false);
  assert.equal(await fees('confirm_transfer',11n,index),true);
  const [paid]=await events(3);
  assert.equal(paid.id,11n);
  assert.equal(paid.paid,gross-3n);
  assert.equal(paid.wallet_block,index);
  assert.deepEqual([...paid.recipient],[...destination]);
  assert.equal(await ics.balance(self),0n);
  assert.equal(await ics.balance(gov),gross-3n);
  assert.equal((await events(4)).length,2);
  assert.equal((await events(3,11n)).length,0);
  assert.equal((await fees('info')).burn_enabled,false);
  await next();
  assert.equal((await status()).phase,0);
  assert.equal((await fees('info')).earliest_log,1n);
  // Fill the registry and log page. Route keys remain immutable even
  // when a route is disabled. Fake labels are never contacted here.
  const label=i=>bytes(Principal.selfAuthenticating(Uint8Array.of(81,i>>>8,i&255)));
  for(let i=1;i<128;i++) {
    assert.equal(await fees('register',label(3*i),label(3*i+1),label(3*i+2),3000,false,false,true),true);
  }
  assert.equal(await fees('register',label(384),label(385),label(386),3000,false,false,true),false);
  assert.equal((await fees('routes')).length,128);
  assert.equal((await fees('tokens')).length,256);
  assert.equal(await fees('transfer_all',(1n<<64n)-1n,0,1,destination),false);
  for(let i=6n;i<38n;i++){
    assert.equal(await fees('transfer_all',i,0,1,destination),true);
    await next();
  }
  assert.equal((await events(4,0n,255)).length,32);
  assert.deepEqual((await events(4,41n)).map(x=>x.id),[42n,43n]);
  assert.deepEqual(await events(3),[paid]);
  assert.equal(await ics.balance(gov),gross-3n);
  console.log('Protected swaps, sweep recovery, retry and governance receipt verified',paid.paid);
}
