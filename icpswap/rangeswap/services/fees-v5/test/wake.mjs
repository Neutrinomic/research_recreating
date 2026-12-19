// Only PocketIC time advances the automatic worker. Use an actual pool with
// two empty claim sides so each worker turn has a distinct durable result.
import assert from 'node:assert/strict';
import {bytes} from '../../registry/test/wallet.mjs';
import {openMarket} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const SECOND=1_000_000_000n, MINUTE=60n*SECOND, DAY=86_400n*SECOND;

// Wire decodes records without Object.prototype. Preserve the shape when
// comparing a complete record with only specific fields changed.
export const changed=(record,fields)=>Object.assign(Object.create(Object.getPrototypeOf(record)),record,fields);

export async function elapse(pic,ms) {
  await pic.advanceTime(ms);
  await pic.tick(32);
}

// The receiver reports nanoseconds. PocketIC accepts millisecond timestamps.
// Check both sides of each deadline with a small margin for round boundaries.
export async function around(pic,deadline,before) {
  const ms=Number(deadline/1_000_000n);
  assert.ok(await pic.getTime()<ms-1);
  await pic.setTime(ms-1);
  await pic.tick(32);
  await before();
  await pic.setTime(ms+1);
  await pic.tick(32);
}

export async function receiver(ctx) {
  const {a,b,id:pool,asPoolOwner,gov}=await openMarket(ctx);
  const fees=(...args)=>ctx.call(ctx.baseline,...args);
  // Both assets are base tokens. After the delay there is no conversion
  // or governance transfer enabled, so the cycle returns directly to idle.
  assert.equal(await fees('configure',bytes(b.id),bytes(a.id),bytes(gov)),true);
  assert.equal(await fees('register',bytes(pool),bytes(a.id),bytes(b.id),3000,false,false,true),true);
  assert.equal(await asPoolOwner('set_fee_receiver',bytes(ctx.canisterId)),true);
  return {a,b,pool,asPoolOwner,gov,fees};
}

export async function seed(ctx) {
  const {pic}=ctx;
  const {fees,gov}=await receiver(ctx);
  const status=()=>fees('status');
  const off=await status();
  assert.deepEqual([off.policy.automatic,off.last_check,off.phase],[false,0n,0]);
  await elapse(pic,61_000);
  assert.deepEqual(await status(),off);
  const policy=changed(off.policy,{automatic:true,delay:127n});
  const enable=async automatic=>{
    assert.equal(await fees('set_policy',{...policy,automatic}),true);
    const [row]=await fees('debug_log',0n,1);
    assert.deepEqual([row.event,row.code],[5,0]);
    return row.at;
  };

  // Cancel the first deadline, then re-enable before it would have fired.
  // Further policy edits must neither postpone the new wake nor revive the old one.
  await enable(true);
  await elapse(pic,20_000);
  await enable(false);
  await elapse(pic,20_000);
  const enabled=await enable(true);
  await elapse(pic,30_000);
  assert.equal((await status()).last_check,0n);
  await enable(true);
  await elapse(pic,20_000);
  await enable(true);
  assert.equal(await fees('set_policy',{...policy,automatic:false,slippage:5001}),false);
  const expected=changed(off,{policy});
  await around(pic,enabled+MINUTE,async()=>assert.deepEqual(await status(),expected));
  const first=await status();
  assert.deepEqual([first.phase,first.completed,first.cursor,first.lease],[1,1n,1,0n]);
  assert.ok(first.last_check>=enabled+MINUTE && first.last_check<enabled+MINUTE+SECOND);
  assert.equal(await fees('set_policy',off.policy),false);
  assert.deepEqual(await status(),first);

  // An overdue dispatch must do just the second side. Advancing through
  // several missed minutes in the same round must not drain the cycle.
  const pause=await fees('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  await elapse(pic,310_000);
  assert.equal((await fees('info')).paused,true);
  assert.equal(await fees('advance'),false);
  assert.deepEqual(await status(),first);
  assert.equal((await fees('set_dispatch_paused',false)).paused,false);
  await pic.tick(32);
  const second=await status();
  assert.deepEqual([second.phase,second.completed,second.cursor,second.lease],[1,2n,2,0n]);
  await elapse(pic,59_000);
  assert.deepEqual(await status(),second);
  await elapse(pic,2_000);
  const wait=await status();
  assert.equal(wait.phase,2);
  assert.equal(wait.next_swap,wait.last_icp+policy.delay*SECOND);
  await around(pic,wait.next_swap,async()=>assert.deepEqual(await status(),wait));
  const idle=await status();
  assert.deepEqual([idle.phase,idle.completed,idle.next_swap,idle.last_check],[0,2n,0n,first.last_check]);

  // A daily check precedes the default 30-day claim interval. There should
  // be no new claims until a controller explicitly forces a cycle.
  const due=first.last_check+DAY;
  await around(pic,due,async()=>assert.deepEqual(await status(),idle));
  const daily=await status();
  assert.ok(daily.last_check>=due && daily.last_check<due+SECOND);
  assert.deepEqual(daily,changed(idle,{last_check:daily.last_check}));
  assert.equal(await fees('start',false),false);
  assert.equal(await fees('start',true),true);
  const forced=await status();
  assert.deepEqual([forced.phase,forced.force,forced.completed],[1,true,2n]);
  await elapse(pic,59_000);
  assert.deepEqual(await status(),forced);
  await elapse(pic,2_000);
  assert.equal((await status()).completed,3n);
  await elapse(pic,610_000);
  const late=await status();
  assert.deepEqual([late.phase,late.completed,late.cursor],[1,4n,2]);
  await elapse(pic,61_000);
  assert.equal((await status()).phase,2);
  await elapse(pic,128_000);
  assert.equal((await status()).phase,0);
  const claims=await fees('logs',0n,8);
  assert.deepEqual(claims.map(c=>[c.id,c.kind,c.side,c.forced,c.code]),[
    [1n,1,0,false,1],[2n,1,1,false,1],[3n,1,0,true,1],[4n,1,1,true,1],
  ]);

  await enable(false);
  const disabled=await status();
  await elapse(pic,4*86_400_000);
  assert.deepEqual(await status(),disabled);
  const resumed=await enable(true);
  await around(pic,resumed+MINUTE,async()=>assert.equal((await status()).last_check,daily.last_check));
  const checked=await status();
  assert.ok(checked.last_check>=resumed+MINUTE && checked.last_check<resumed+MINUTE+SECOND);
  assert.deepEqual(checked,changed(disabled,{policy,last_check:checked.last_check}));
  assert.deepEqual(await fees('logs',0n,8),claims);

  // A manually requested transfer must still wait for manual execution,
  // even when an automatic check is overdue.
  assert.equal(await fees('transfer_all',1n,0,0,bytes(gov)),true);
  const manual=await status();
  assert.deepEqual([manual.phase,manual.active.id,manual.active.kind],[0,5n,4]);
  await elapse(pic,86_461_000);
  assert.deepEqual(await status(),manual);
  assert.equal(await fees('advance'),true);
  const [empty]=await fees('logs',4n,1);
  assert.deepEqual([empty.id,empty.code,empty.paid],[5n,1,0n]);
  await elapse(pic,61_000);
  assert.ok((await status()).last_check>=checked.last_check+DAY);
  console.log('J19_WAKE',JSON.stringify({claims:claims.length,firstDelayNs:String(first.last_check-enabled),
    dailyDelayNs:String(daily.last_check-first.last_check),swapDelaySeconds:Number(policy.delay),
    missedSeconds:610,disabledDays:4,manualId:Number(empty.id)}));
}
