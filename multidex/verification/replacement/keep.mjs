// R-10 characterization, including the missing typed negative receipt.
// The second attempted replacement has no ingress consumer at all.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD=0, BTC=1, unit=1_000_000n, lot=100_000_000n;
const hold=4_004_000n, lower=1_001_000n, lock=501_000n, payout=910n;
const initial=15n*unit+lock, increase=25n*unit, second=200n*unit;
const client = (ctx,image) => (owner,...args) => ctx.callAs(owner,image,...args);
const heads = ledgers => Promise.all(ledgers.map(l=>l.blocks()));
const price = key => (key===14n ? 1n : key>=21n ? 20n : 4n)*lot;
const bid = key => [BTC,key,0,lot,price(key),0,0n];
const change = (old,key=old+10n) => ['replace_order',old,key,lot,20n*lot,0n];
const denied = code => ({code,cancelled:false,placed:false});
const keys = [11n,12n,13n,14n,21n,22n];

async function drain(ctx,image) {
  await ctx.pic.tick(10);
  const p = await ctx.call(image,'set_dispatch_paused',true);
  assert.deepEqual([p.paused,p.pending_call_callbacks,p.pending_timer_callbacks],[true,0n,0]);
}

async function deposit(ctx,who,usd,key,amount) {
  const block = await usd.push(who,amount,key);
  await checkReceipt(usd,block,{from:who,to:ctx.canisterId,key,amount});
  assert.equal(await ctx.callAs(who,ctx.baseline,'claim_push',USD,amount,key,block),0);
}

// Derive wallet balances, ticket states, venue revision and ledger liabilities
// independently of the values claimed by either Wire client.
async function audit(ctx,image,s) {
  const {funded,admitted,paid,pool} = s;
  const held = hold + (admitted ? lower : 0n);
  const free = initial - lock + (funded ? increase : 0n) - held;
  const locked = paid ? 0n : lock;
  const deposit = initial + second + (funded ? increase : 0n) - (paid ? lock : 0n);
  for (const codec of new Set([image,ctx.baseline])) {
    const as = client(ctx,codec);
    const snap = await as(alice,'account_snapshot');
    const other = await as(bo,'account_snapshot');
    assert.deepEqual([snap.revision,other.revision],[s.rev,s.rev]);
    for (const [view,cash] of [[snap,[free,held,locked]],[other,[second - 125n*lower,125n*lower,0n]]]) {
      assert.deepEqual(view.wallet.wallet.assets.map(a=>[a.free,a.held,a.locked]),
        [cash,...Array.from({length:4},()=>[0n,0n,0n])]);
    }
    const tickets = await as(alice,'order_status',keys);
    for (let i=0;i<keys.length;i++) {
      const k = keys[i], row = tickets[i]?.some?.order ?? null;
      const expected = k===14n ? (admitted ? s.active : null) :
        k>=21n ? null : k===13n ? s.old[i] : {...s.old[i],status:3,held:0n};
      assert.deepEqual(row ? {...row} : null,expected);
      const r = await as(alice,'order_recovery',...bid(k));
      assert.deepEqual([r.key,r.code,r.state,r.revision,r.order?.some ?? null],
        [k,pool && k===22n ? 10 : 0,row ? 2 : 0,s.rev,row]);
    }
    assert.deepEqual((await as(bo,'order_status',[22n]))[0].some.order,s.other);
    assert.deepEqual(await as(cy,'order_status',keys),keys.map(()=>null));
    assert.deepEqual(await as(alice,'transfer_status',payout),paid ?? s.pending);
    assert.equal((await as(bo,'transfer_status',payout)).status,0);
    for (const who of [alice,bo]) assert.deepEqual(await as(who,'my_fills',0n,10),[]);
    if (admitted) {
      const archived = await as(alice,'account_archive',s.rev,0n,0n);
      assert.deepEqual(archived.orders.map(r=>[r.order.id,r.order.key,r.order.status,r.order.held]),
        [[1n,11n,3,0n],[2n,12n,3,0n]]);
    }
  }
  if (pool) {
    const as = client(ctx,image);
    assert.deepEqual(await as(alice,'pool_receipt',22n),pool);
    const account = await as(alice,'pool_account');
    assert.deepEqual([account.code,account.revision,account.free,account.held,account.locked,account.cash],
      [0,s.rev,free,held,locked,0n]);
    assert.deepEqual(account.pools.map(p=>[p.pool_id,p.name,p.isolated,p.cash,p.revision]),
      [[1n,'Separate review',false,0n,pool.revision]]);
  }
  for (const l of s.ledgers) {
    const asset=l.asset,total=asset===USD ? deposit : 0n;
    const r = await ctx.call(image,'reserve_status',asset);
    assert.deepEqual([r.revision,r.valid,r.exact,r.actual,r.liabilities,r.floor,r.fees,r.locked,r.unresolved],
      [s.rev,true,true,total,total,total,0n,asset===USD ? locked : 0n,0]);
    assert.equal(await l.reserve(),total);
    assert.equal(await l.actor.icrc1_total_supply(),total + await l.balance(alice) + await l.balance(bo));
  }
  assert.deepEqual(await heads(s.ledgers),s.blocks);
}

async function replay(ctx,image,s) {
  for (const codec of new Set([image,ctx.baseline])) {
    const as = client(ctx,codec);
    for (const key of [11n,12n]) {
      // Replaying the original placement acknowledges it but cannot reopen it.
      assert.equal(await as(alice,'order',...bid(key)),0);
      assert.equal(await as(alice,'order',BTC,key,0,lot,5n*lot,0,0n),10);
      // This pins the *gap*. A closed parent reports 13, not the original
      // {code:6, cancelled:true, placed:false}. A later pool can take key 22.
      assert.deepEqual({...await as(alice,...change(key))},denied(s.pool && key===12n ? 10 : 13));
    }
    if (s.pool) {
      assert.deepEqual({...await as(alice,...change(13n,22n))},denied(10));
      assert.equal(await as(alice,'prepare_withdraw',USD,unit,22n,s.pending.expires),10);
    }
    assert.deepEqual({...await as(alice,...change(13n,payout))},denied(10));
    assert.equal((await as(alice,'account_snapshot')).revision,s.rev);
  }
  await audit(ctx,image,s);
}

export async function seed(ctx) {
  const {baseline,pic,canisterId}=ctx, as=client(ctx,baseline);
  assert.ok(baseline.wire.order_recovery && !baseline.wire.create_pool);
  const ledgers=await installLedgers(ctx), usd=ledgers[USD];
  for (const l of ledgers) assert.equal(await ctx.call(baseline,'configure',l.asset,l.canisterId.toUint8Array()),0);
  await deposit(ctx,alice,usd,900n,initial);
  await deposit(ctx,bo,usd,900n,second);
  assert.equal(await as(alice,'prepare_withdraw',USD,lock-usd.fee,payout,await nowNs(pic)+600_000_000_000n),0);
  const pending=await as(alice,'transfer_status',payout);
  assert.deepEqual([pending.status,pending.attempts,pending.amount+pending.fee],[1,0,lock]);
  for (const k of keys.slice(0,3)) assert.equal(await as(alice,'order',...bid(k)),0);
  for (let start=1;start<=125;start+=32) {
    const items = Array.from({length:Math.min(32,126-start)},(_,i)=>({
      key:BigInt(start+i),asset:BTC,side:0,amount:lot,price:lot,post_only:false,deadline_ns:0n,
    }));
    assert.deepEqual([...await as(bo,'maker_batch',items)],items.map(()=>0));
  }
  const old=(await as(alice,'order_status',keys.slice(0,3))).map(t=>({...t.some.order}));
  assert.deepEqual(old.map(t=>[t.id,t.key,t.status,t.held,t.filled]),[1n,2n,3n].map(n=>[n,n+10n,1,hold,0n]));
  const other=(await as(bo,'order_status',[22n]))[0].some.order;
  assert.deepEqual([other.key,other.id,other.status,other.held],[22n,25n,1,lower]);
  const before=await as(alice,'account_snapshot');
  assert.equal(before.wallet.wallet.assets[0].free,initial-lock-3n*hold);
  assert.equal(await as(alice,'order',...bid(14n)),7);
  assert.equal((await as(alice,'account_snapshot')).revision,before.revision);
  assert.deepEqual(await as(alice,'order_status',[14n]),[null]);

  const blocks=await heads(ledgers);
  assert.deepEqual({...await as(alice,...change(11n))},{code:6,cancelled:true,placed:false});
  assert.equal((await as(alice,'account_snapshot')).revision,before.revision+1n);
  const wire=baseline.wire.replace_order;
  await pic.client.submitCall({canisterId,sender:alice,method:wire.methodName,
    payload:wire.encodeRequest(change(12n).slice(1))});
  await pic.tick(10); // do not fetch or pass on this ingress reply
  const s={ledgers,pending,old,other,blocks,rev:before.revision+2n};
  await audit(ctx,baseline,s);
  await drain(ctx,baseline);
  return s;
}

export async function verify(ctx) {
  const {current,previous,step,state:s,baseline}=ctx;
  const now=client(ctx,current), old=client(ctx,baseline), usd=s.ledgers[USD];
  assert.ok(current.wire.create_pool);
  await audit(ctx,current,s);
  if (step===1) {
    assert.notEqual(current.wasmSha256,previous.wasmSha256);
    await replay(ctx,current,s);
    await deposit(ctx,alice,usd,901n,increase);
    s.funded=true;
    s.rev++;
    const rows=await usd.blocks();
    assert.equal(rows.length,s.blocks[USD].length+1);
    assert.deepEqual(rows.slice(0,-1),s.blocks[USD]);
    s.blocks[USD]=rows;
    assert.ok((await old(alice,'wallet')).assets[USD].free>20_020_000n);
    await replay(ctx,current,s);
    // Only the unadmitted instruction is resubmitted as an ordinary bid.
    assert.equal(await old(alice,'order',...bid(14n)),0);
    s.admitted=true;
    s.rev++;
    s.active={...(await now(alice,'order_status',[14n]))[0].some.order};
    assert.deepEqual([s.active.id,s.active.key,s.active.status,s.active.held],[129n,14n,1,lower]);
    await replay(ctx,current,s);
    // Deliberately show the unbound failed successor key. Creating an
    // unrelated empty pool requires its own separate, explicit instruction.
    s.pool=await now(alice,'create_pool',22n,'Separate review',false);
    assert.deepEqual([s.pool.code,s.pool.op,s.pool.revision,s.pool.key],[0,1,++s.rev,22n]);
    await replay(ctx,current,s);
    await drain(ctx,current);
    return 'Changed KEEP retained two cancellations. A 25 ckUSDC credit did not revive either bid. Unadmitted key 14 became order 129. Failed successor key 22 remained available to a new pool.';
  }
  assert.equal(step,2);
  assert.equal(current.wasmSha256,previous.wasmSha256);
  await replay(ctx,current,s);
  const before=await usd.balance(alice);
  assert.equal(await old(alice,'execute_transfer',payout),0);
  for (let n=0;n<50;n++) {
    await ctx.pic.tick(2);
    s.paid=await now(alice,'transfer_status',payout);
    if (s.paid.status===4) break;
    assert.equal(s.paid.status,2);
  }
  const block=BigInt(s.blocks[USD].length);
  assert.deepEqual({...s.paid},{...s.pending,status:4,attempts:1,block});
  assert.equal(await usd.balance(alice),before+lock-usd.fee);
  await checkReceipt(usd,block,{from:ctx.canisterId,to:alice,key:payout,amount:lock-usd.fee,created:s.pending.created});
  assert.equal(await old(alice,'execute_transfer',payout),0);
  assert.equal(await now(alice,'execute_transfer',payout),0);
  await ctx.pic.tick(10);
  const rows=await usd.blocks();
  assert.equal(rows.length,s.blocks[USD].length+1);
  assert.deepEqual(rows.slice(0,-1),s.blocks[USD]);
  s.blocks[USD]=rows;
  s.rev+=2n;
  await replay(ctx,current,s);
  return 'Repeated KEEP retained the archived parents, successor gap and live bid. Both clients agreed. Alice received 0.5 ckUSDC once. Five ledger histories reconciled.';
}
