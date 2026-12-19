// R-10. Replay the six IC commit orders for two proposals sharing a key
// and a pool return. Only the exchange is rewound. Five ledgers stay live.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bo, cy, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const USD=0, BTC=1, ICP=3, lot=100_000_000n, unit=1_000_000n;
const pool=15n*unit, lock=501_000n, deposit=2n*pool+lock, initialHold=10_010_000n;
const big=['replace_order',20n,21n,2n*lot,10n*lot,0n];
const small=['replace_order',20n,21n,lot,11n*lot,0n];
const outcome=(code,cancelled=true)=>({code,cancelled,placed:cancelled && code===0});
const empty=(key,code=0)=>({...outcome(code,false),key,rule:0,old_key:0n,asset:0,side:0,
  amount:0n,price:0n,deadline_ns:0n,revision:0n,when_ns:0n});

async function snapshot({pic, sender}, canisterId, restore) {
  await pic.stopCanister({canisterId, sender});
  try {
    const blob = IDL.Vec(IDL.Nat8);
    const input = IDL.Record({canister_id: IDL.Principal, ...(restore
      ? {snapshot_id: blob} : {replace_snapshot: IDL.Opt(blob)})});
    const request = {canister_id: canisterId, ...(restore
      ? {snapshot_id: restore} : {replace_snapshot: []})};
    const reply = await pic.updateCall({canisterId: Principal.managementCanister(), sender,
      targetSubnetId: await pic.getCanisterSubnetId(canisterId),
      method: restore ? 'load_canister_snapshot' : 'take_canister_snapshot',
      arg: IDL.encode([input], [request])});
    if (!restore) {
      const [{id}] = IDL.decode([IDL.Record({id: blob})], reply);
      assert.ok(id.length);
      return id;
    }
  } finally {
    await pic.startCanister({canisterId, sender});
  }
}

// Submit without advancing time or consuming a reply. This lets two signed
// updates contend in one round, and lets the test lose a reply altogether.
async function submit({pic, canisterId, baseline}, sender, [method, ...terms]) {
  const wire = baseline.wire[method];
  const ticket = await pic.client.submitCall({canisterId, sender, method: wire.methodName,
    payload: wire.encodeRequest(terms)});
  const messageId = {effective_principal: {CanisterId: Buffer.from(canisterId.toUint8Array()).toString('base64')},
    message_id: ticket.messageId};
  return async () => {
    const result = await pic.client.ingressStatus({messageId});
    assert.ok(result?.body, 'expected a completed local update');
    return wire.decodeResponse(new Uint8Array(result.body));
  };
}

export async function seed(ctx) {
  const {baseline, canisterId, pic, sender} = ctx;
  const reporters = Array.from({length:9},(_,i)=>identity(40+i));
  const roles = [alice,bo,cy,sender,canisterId,...reporters];
  assert.equal(new Set(roles.map(p=>p.toText())).size,roles.length);
  const admin = (...cmd) => ctx.call(baseline,...cmd);
  const call = (who,...cmd) => ctx.callAs(who,baseline,...cmd);
  const a = (...cmd) => call(alice,...cmd);
  const receipt = async (who=alice,key=21n) => ({...await call(who,'replacement_receipt',key)});
  const orders = async who => (await call(who,'order_status',[20n,21n])).map(t=>t ? {...t.some.order} : null);
  const account = async () => {
    const r = await a('account_snapshot');
    // The local IC time can advance between the two readbacks.
    return {...r,wallet:{...r.wallet,wallet:{...r.wallet.wallet,now:0n}}};
  };
  const peers = await installLedgers(ctx), [usd] = peers;
  for (const p of peers) assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  assert.equal(await admin('configure_prices',1n,reporters.map(p=>p.toUint8Array())),0);
  const until = await nowNs(pic)+600_000_000_000n;
  const locked = new Map(), parents = new Map();
  for (const [who,id] of [[alice,1n],[bo,2n]]) {
    const block = await usd.push(who,deposit,900n);
    await checkReceipt(usd,block,{from:who,to:canisterId,key:900n,amount:deposit});
    assert.equal(await call(who,'claim_push',USD,deposit,900n,block),0);
    assert.equal(await call(who,'prepare_withdraw',USD,lock-usd.fee,901n,until),0);
    const pending = await call(who,'transfer_status',901n);
    assert.deepEqual([pending.status,pending.amount+pending.fee,pending.attempts],[1,lock,0]);
    locked.set(who,pending);
    assert.equal((await call(who,'create_pool',902n,'Markets',false)).pool_id,id);
    assert.equal((await call(who,'fund_pool',903n,id,pool)).code,0);
    assert.equal(await call(who,'order',BTC,20n,0,lot,10n*lot,0,0n),0);
    const [parent,none] = await orders(who);
    assert.deepEqual([parent.id,parent.status,parent.held,none],[id,1,initialHold,null]);
    parents.set(who,parent);
  }
  const base = (await a('account_snapshot')).revision;
  const heads = () => Promise.all(peers.map(p=>p.blocks()));
  const initial = await heads();
  async function auditAccounts(revision,head,held,cash,boHold=initialHold) {
    for (const [who,reserved,poolCash] of [[alice,held,cash],[bo,boHold,pool]]) {
      const row = await call(who,'pool_account');
      const free = 2n*pool-reserved-poolCash;
      assert.deepEqual([row.code,row.revision,row.cash,row.free,row.held,row.locked],
        [0,revision,poolCash,free,reserved,lock]);
      assert.deepEqual(row.pools.map(p=>[p.pool_id,p.cash]),[[who===alice?1n:2n,poolCash]]);
      const snap = await call(who,'account_snapshot');
      assert.equal(snap.revision,revision);
      assert.deepEqual(snap.wallet.wallet.assets.map(v=>[v.free,v.held,v.locked]),
        [[free,reserved,lock],...Array(4).fill([0n,0n,0n])]);
      assert.equal((await call(who,'maker_state')).through,head);
      assert.deepEqual(await call(who,'transfer_status',901n),locked.get(who));
      assert.deepEqual(await call(who,'my_fills',0n,10),[]);
    }
  }
  async function audit(revision,...book) {
    await auditAccounts(revision,...book);
    for (const p of peers) {
      const total = p===usd?2n*deposit:0n;
      const r = await admin('reserve_status',p.asset);
      assert.deepEqual([r.revision,r.valid,r.exact,r.actual,r.liabilities,r.floor,r.fees,r.locked,r.unresolved],
        [revision,true,true,total,total,total,0n,p===usd?2n*lock:0n,0]);
      assert.equal(await p.reserve(),total);
      assert.equal(await p.actor.icrc1_total_supply(),total+await p.balance(alice)+await p.balance(bo));
    }
    assert.deepEqual(await heads(),initial);
  }
  async function decided(request,code,revision,id=3n,who=alice) {
    const [,old_key,key,amount,price,deadline_ns] = request;
    const row = await receipt(who,key), {when_ns} = row;
    assert.ok(when_ns>=parents.get(who).created_ns && when_ns<=await nowNs(pic)+1_000_000n);
    assert.deepEqual(row,{...outcome(code),key,old_key,rule:1,asset:BTC,side:0,
      amount,price,deadline_ns,revision,when_ns});
    const [parent,next] = await orders(who);
    assert.deepEqual(parent,{...parents.get(who),status:3,held:0n});
    if (code) assert.equal(next,null);
    else assert.deepEqual([next.id,next.status,next.key,next.amount,next.price,next.held,next.created_ns],
      [id,1,key,amount,price,request===big?20_020_000n:11_011_000n,when_ns]);
    assert.deepEqual({...await call(who,...request)},outcome(code));
    assert.deepEqual(await receipt(who,key),row);
    return row;
  }
  const back = async revision => {
    const r = await a('return_pool_cash',904n,1n,pool);
    assert.deepEqual([r.code,r.revision,r.cash_after],[0,revision,0n]);
  };
  await audit(base,2n,initialHold,pool);
  assert.deepEqual(await receipt(alice,0n),empty(0n,5));
  for (const who of [sender,Principal.anonymous()]) {
    assert.deepEqual(await receipt(who),empty(21n,1));
    assert.deepEqual({...await call(who,...small)},outcome(1,false));
  }
  for (const key of [20n,901n,902n,903n]) {
    assert.deepEqual({...await a('replace_order',20n,key,...small.slice(3))},outcome(10,false));
    assert.deepEqual(await receipt(alice,key),empty(key));
  }
  assert.deepEqual(await orders(alice),[parents.get(alice),null]);
  const point = await snapshot(ctx,canisterId);
  const restore = () => snapshot(ctx,canisterId,point);
  const schedules = ['BSR','BRS','SBR','SRB','RBS','RSB'];
  let placed=0, refused=0;
  for (const schedule of schedules) {
    await restore();
    let rev=base, cash=pool, held=initialHold, head=2n, winner=null;
    for (const event of schedule) {
      if (event==='R') {
        await back(++rev);
        cash=0n;
      } else {
        const cmd = event==='B'?big:small;
        const code = winner?10:(event==='B' && cash?6:0);
        assert.deepEqual({...await a(...cmd)},outcome(code,!winner));
        if (!winner) {
          winner = {cmd,code,revision:++rev};
          held = code?0n:event==='B'?20_020_000n:11_011_000n;
          if (!code) { ++head; placed++; } else refused++;
        }
      }
      if (winner) await decided(winner.cmd,winner.code,winner.revision);
      else assert.deepEqual(await receipt(),empty(21n));
      assert.deepEqual(await receipt(bo),empty(21n));
      assert.deepEqual(await orders(bo),[parents.get(bo),null]);
      await audit(rev,head,held,cash);
    }
    // Once either decision has committed, the same parent cannot create a
    // second successor under a different, otherwise-unused key.
    assert.deepEqual({...await a('replace_order',20n,22n,...small.slice(3))},outcome(13,false));
    assert.deepEqual(await receipt(alice,22n),empty(22n));
    assert.deepEqual(await a('order_status',[22n]),[null]);
    assert.equal((await a('account_snapshot')).revision,rev);
  }
  assert.deepEqual([placed,refused],[4,2]);

  // Submit both updates in one round in each order. The committed winner
  // owns the key even when cancellation is followed by insufficient funds.
  let contending=0;
  for (const pair of [[big,small],[small,big]]) {
    await restore();
    const first = await submit(ctx,alice,pair[0]), second = await submit(ctx,alice,pair[1]);
    await pic.tick(2);
    const replies = [{...await first()},{...await second()}];
    const index = replies.findIndex(r=>r.cancelled);
    assert.ok(index>=0);
    const cmd = pair[index], code = cmd===big?6:0;
    assert.deepEqual(replies[index],outcome(code));
    assert.deepEqual(replies[1-index],outcome(10,false));
    await back(base+2n);
    await decided(cmd,code,base+1n);
    await audit(base+2n,code?2n:3n,code?0n:11_011_000n,0n);
    contending++;
  }

  const max = (1n<<128n)-1n, maxTime = (1n<<64n)-1n;
  const business = [];
  for (const [request,code] of [[small,3],[[...small.slice(0,-1),1n],12],
    [['replace_order',20n,21n,max,max,maxTime],5],[big,6]]) {
    await restore();
    if (code===3) assert.equal(await admin('pause',true),0);
    const before = (await a('account_snapshot')).revision;
    assert.deepEqual({...await a(...request)},outcome(code));
    const row = await decided(request,code,before+1n);
    if (code===3) assert.equal(await admin('pause',false),0);
    const rev = (await a('account_snapshot')).revision+1n;
    await back(rev);
    assert.deepEqual(await decided(request,code,before+1n),row);
    for (const [i,value] of [[1,19n],[3,1n],[4,1n],[5,2n]]) {
      const changed = [...request];
      changed[i] = value;
      assert.deepEqual({...await a(...changed)},outcome(10,false));
    }
    assert.deepEqual(await receipt(cy),empty(21n));
    await audit(rev,2n,0n,0n);
    business.push(code);
  }

  // A failed successor consumes no ID, but reserves the owner's key across
  // payment, maker, staging, swap and pool methods.
  const key = 21n, short = await nowNs(pic)+10_000_000_000n;
  const bid = [BTC,key,0,lot,4n*lot,0,0n];
  assert.equal(await a('order',...bid),10);
  for (const method of ['close_unused_order','order_recovery']) {
    const r = await a(method,...bid);
    assert.deepEqual([r.code,r.state,r.order],[10,0,null]);
  }
  for (const method of ['prepare_push','prepare_pull','prepare_withdraw'])
    assert.equal(await a(method,USD,unit,key,until),10);
  assert.equal(await a('claim_push',USD,unit,key,2n),10);
  assert.equal((await a('create_pool',key,'New',false)).code,10);
  assert.equal((await a('fund_pool',key,1n,unit)).code,10);
  assert.equal((await a('return_pool_cash',key,1n,unit)).code,10);
  assert.equal((await a('close_unused_pool_key',key)).code,10);
  assert.deepEqual([...await a('maker_batch',[{key,asset:BTC,side:0,amount:lot,price:4n*lot,
    post_only:true,deadline_ns:0n}])],[10]);
  assert.equal(await a('stage_limit',BTC,key,0,lot,4n*lot,1n,short),10);
  assert.equal(await a('direct_swap',BTC,0,true,key,lot,4n*lot,1n,short),10);
  for (const [x,y] of [[key,930n],[930n,key]]) {
    assert.equal(await a('cross_swap',BTC,ICP,x,y,lot,4n*lot,lot/2n,4n*lot,short),10);
    assert.equal(await a('partial_swap',BTC,ICP,x,y,lot,4n*lot,4n*lot,1n,1n,short),10);
  }
  assert.deepEqual({...await call(bo,...small)},outcome(0));
  await decided(small,0,base+3n,3n,bo);
  await decided(big,6,base+1n);
  await audit(base+3n,3n,0n,0n,11_011_000n);

  async function stopTimers() {
    let paused = await admin('set_dispatch_paused',true);
    for (let i=0;i<10 && paused.pending_timer_callbacks;i++) {
      await pic.tick(2);
      paused = await admin('set_dispatch_paused',true);
    }
    assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  }

  // Prove the replay lookup precedes the sweep. After the deadline a
  // successor cannot trade, but its original reservation is still visible
  // until a separate cancellation or timer update releases the collateral.
  await restore();
  await stopTimers();
  const expiring = [...small.slice(0,-1),await nowNs(pic)+3_000_000_000n];
  assert.deepEqual({...await a(...expiring)},outcome(0));
  const timed = await decided(expiring,0,base+1n);
  await pic.advanceTime(4_000);
  await pic.tick(2);
  const expired = await account();
  const [,successor] = await orders(alice);
  assert.deepEqual([successor.status,successor.held],[4,11_011_000n]);
  assert.deepEqual({...await a(...expiring)},outcome(0));
  assert.deepEqual(await receipt(),timed);
  assert.deepEqual(await account(),expired);
  assert.equal(await a('cancel',21n),0);
  assert.deepEqual({...await a(...expiring)},outcome(0));
  assert.deepEqual(await receipt(),timed);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  await audit(base+2n,3n,0n,pool);

  // With a published staged order, genuine busy admission must leave the
  // parent and the proposed key intact. Drain exactly that stage and retry.
  await restore();
  await stopTimers();
  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  await pic.setTime(start);
  const deadline = BigInt(start+12_000)*1_000_000n;
  assert.equal(await call(bo,'stage_fok',BTC,30n,0,lot,4n*lot,1n,deadline),0);
  await pic.setTime(start+1_000);
  assert.equal(await admin('begin_prices',BTC,1n,1n),0);
  for (let i=0;i<5;i++) assert.equal(await call(reporters[i],'report_price',BTC,1n,1n,i,4n*lot),0);
  assert.equal((await a('market_mark',BTC)).published,1n);
  const pre = await account();
  const waiting = await call(bo,'stage_status',30n);
  assert.deepEqual([waiting.status,waiting.order_id,waiting.reserved],[1,0n,4_004_000n]);
  const busy = await a(...big);
  assert.deepEqual({...busy},outcome(7,false));
  assert.deepEqual(await account(),pre);
  assert.deepEqual(await orders(alice),[parents.get(alice),null]);
  assert.deepEqual(await receipt(),empty(21n));
  assert.deepEqual(await call(bo,'stage_status',30n),waiting);
  // Dispatch remains paused so Reactor cannot race this explicit turn.
  // Check ledger histories directly, then run reserve_status after resume.
  await auditAccounts(pre.revision,2n,initialHold,pool,initialHold+waiting.reserved);
  assert.deepEqual(await heads(),initial);
  assert.equal(await a('settle_stages'),0);
  const stage = await call(bo,'stage_status',30n);
  assert.deepEqual([stage.status,stage.order_id],[3,3n]);
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  const rev = pre.revision+3n;
  await back(rev-1n);
  assert.deepEqual({...await a(...big)},outcome(0));
  const committed = await decided(big,0,rev,4n);
  const retryId = (await orders(alice))[1].id;
  await audit(rev,4n,20_020_000n,0n);
  assert.equal(await a('cancel',21n),0);
  assert.equal(await admin('pause',true),0);
  const last = await account();
  assert.equal(last.revision,rev+2n);
  assert.deepEqual({...await a(...big)},outcome(0));
  assert.deepEqual(await receipt(),committed);
  assert.equal((await orders(alice))[1].status,3);
  assert.deepEqual(await account(),last);
  await audit(last.revision,4n,0n,0n);
  const summary = {journey:'R-10',schedules,placed,refused,contending,preflight:busy.code,retryId:String(retryId),
    business,pools:String(2n*pool),locks:String(2n*lock),restored:String(last.wallet.wallet.assets[0].free),
    ledgers:peers.length};
  console.log(JSON.stringify(summary));
  return summary;
}
