// Local J13, J14 and J21. A V5 pool crosses the registered KEEP with both
// sides of its order book full. Only the original owners sign the exits.
import {Assert} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, named, waitFor} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture, pull} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const MINT = 1, REDUCE = 4, PLACE = 7, CANCEL = 8;
const RESTING = 1, CANCELED = 4, PAID = 4, DUST = 6;
const amount = 3000n, principal = 2999n;
const pair = (asset, value) => asset === 0 ? [value, 0n] : [0n, value];
const heights = ledgers => Promise.all(ledgers.map(async t => (await t.admin.icrc3_get_blocks([])).log_length));

function command(fees, id, op, fields) {
  return {...fees, id, op, position:0n, lower:0, upper:0, desired0:0n, desired1:0n,
    minimum0:0n, minimum1:0n, liquidity:[], other:bytes(Principal.anonymous()),
    order:0n, limit:0, subaccount:[], ...fields};
}

async function mint(maker, fees, asset, desired) {
  const [lower,upper] = asset ? [-180,-60] : [60,180];
  const [desired0, desired1] = pair(asset, desired);
  const cmd = command(fees, maker.next++, MINT, {lower, upper, desired0, desired1});
  const read = maker.old;
  assert.equal(await read('liquidity', cmd), 0);
  const {position} = await read('liquidity_receipt', cmd.id);
  const p = await read('position', position);
  assert.deepEqual([p.owner,p.lower,p.upper,p.order,p.principal0,p.principal1,p.income0,p.income1],
    [bytes(maker.owner),lower,upper,0n,...pair(asset, desired-1n),0n,0n]);
  return p;
}

async function populate(pic, t, images, fees, makers) {
  const {id, ledgers} = t;
  const {wire} = images.source;
  const groups = Array.from({length:32}, () => []);
  for (const [i,maker] of makers.entries()) {
    for (const [asset,ledger] of ledgers.entries()) {
      const extra = i === 0 && asset === 1 ? 3n : 0n;
      await pull(pic, wire, id, maker.owner, ledger, fees, asset, maker.next++, amount*16n + extra);
    }
    // Two deposits and 32 mints ensure the first order-history page is
    // empty even when 32 placements follow it.
    for (let n=0; n<32; n++) {
      const asset = n%2;
      const limit = (asset ? -1 : 1) * (n%4 < 2 ? 180 : 120);
      const position = await mint(maker,fees,asset,amount);
      groups[n].push({asset, maker, limit, position});
    }
  }
  // The spare qualifies for a lower order. Its eventual two-atom return
  // must be spendable credit even when the ledger charges exactly two.
  const spare = await mint(makers[0], fees, 1, 3n);
  const method = wire.liquidity, orders = [], equalTimePairs = {upper:0, lower:0};
  for (const group of groups) {
    // One request per owner in a round. Ingress may run in either order.
    // The returned pool order ID must break timestamp and price ties.
    const pending = [];
    for (const {maker,limit,position} of group) {
      const cmd = command(fees, maker.next++, PLACE, {position:position.id, limit});
      const ticket = await pic.client.submitCall({canisterId:id, sender:maker.owner,
        method:method.methodName, payload:method.encodeRequest([cmd])});
      pending.push({cmd, ticket, position, maker});
    }
    const [{asset,limit}] = group;
    for (const {cmd,ticket,position,maker} of pending) {
      const response = await pic.client.awaitCall(ticket);
      assert.equal(method.decodeResponse(new Uint8Array(response.body)), 0);
      const {placed, order} = await maker.old('position', position.id);
      assert.deepEqual(await maker.old('liquidity_receipt',cmd.id),
        {position:position.id,order,state:RESTING,paid0:0n,paid1:0n});
      const [input0,input1] = pair(asset,principal);
      const row = {position:position.id, order, upper_order:!asset,
        lower:position.lower, upper:position.upper, limit, placed, input0, input1};
      orders.push({maker, asset, row, placement:cmd.id});
    }
    assert.equal(orders.at(-2).row.placed, orders.at(-1).row.placed, 'expected one ingress round');
    equalTimePairs[asset ? 'lower' : 'upper']++;
  }
  assert.deepEqual(new Set(orders.map(o => o.row.order)),new Set(groups.flat().map((_,i) => BigInt(i+1))));
  assert.deepEqual(equalTimePairs, {upper:16, lower:16});
  return {spare,orders,equalTimePairs};
}

const byTime = (a,b) => Number(a.placed - b.placed || a.order - b.order);
const byLimit = (a,b) => a.limit - b.limit || byTime(a,b);
function book(rows) {
  return {enabled:true, upper:rows.filter(r => r.upper_order).sort(byLimit),
    lower:rows.filter(r => !r.upper_order).sort((a,b) => byLimit(b,a))};
}

async function checkOrders(as, t, makers, orders, closed = false) {
  const publicView = as(t.trader);
  const capacity = await publicView('liquidity_capacity');
  assert.deepEqual([capacity.positions, capacity.active_orders, capacity.max_active_orders],
    [closed ? 1 : 66, closed ? 0 : 64, 64]);
  const active = closed ? [] : orders.map(o => o.row);
  assert.deepEqual(await publicView('limit_orders',false),book(active));
  assert.deepEqual(await publicView('limit_orders',true),book([]));
  assert.deepEqual(await publicView('limit_order_queue'),{pending:null,stack:[]});
  assert.deepEqual(await publicView('sorted_user_limit_orders'),[]);
  for (const maker of makers) {
    const read = as(maker.owner);
    const mine = orders.filter(o => o.maker === maker);
    const live = closed ? [] : mine.map(o => o.row);
    assert.deepEqual(await read('limit_orders',true),book(live));
    assert.deepEqual(await read('sorted_user_limit_orders'),live.toSorted((a,b) => byTime(b,a)));
    assert.deepEqual(await read('failed_limit_orders'),[]);
    const history = [];
    const high = (await read('balances')).high;
    assert.equal(high,maker.next-1n);
    for (let after=0n; after<high; after+=32n) {
      const page = await read('order_history',after,32);
      if (after === 0n) assert.deepEqual(page.rows,[]);
      assert.deepEqual(page.next, after+32n < high ? {some:after+32n} : null);
      history.push(...page.rows);
    }
    assert.deepEqual(history,mine.map(({placement,row,exit}) => ({
      placement, position:row.position, order:row.order, limit:row.limit,
      state:{some:closed ? CANCELED : RESTING}, exit:closed ? {some:exit.id} : null, settled:closed,
    })));
  }
  return capacity;
}

async function overflow(read, fees, maker, spare) {
  const state = async () => [await read('balances'), await read('metadata'),
    await read('position',spare.id), await read('limit_orders',false)];
  const before = await state();
  const cmd = command(fees,maker.next,PLACE,{position:spare.id,limit:-120});
  const code = await read('liquidity',cmd);
  assert.equal(code,4);
  assert.deepEqual(await state(),before);
  return code;
}

async function upgrade(host, images, f) {
  const directory = mkdtempSync(join(tmpdir(),'rangeswap-capacity-'));
  try {
    const id = 'orders';
    let plan;
    const open = () => coordinator(directory, host, k => k === id ? plan : undefined);
    plan = await open().review(id,selection(f,images.source));
    await open().admit(id);
    const result = await open().run(id);
    const [task] = result.tasks;
    assert.equal(task.stage,'Done',JSON.stringify(result));
    assert.deepEqual([result.confirmed,task.revision],[1,f.revision+1]);
    assert.deepEqual(await host.backups(task.pool),[]);
    assert.equal(await host.mode(task.pool),0);
    assert.equal(await host.dispatchPaused(task.pool,true),false);
    assert.equal((await host.status(task.pool)).digest,images.destination.wasmSha256);
  } finally {
    rmSync(directory,{recursive:true,force:true});
  }
}

async function cancel(pic, fees, orders, visitor) {
  for (const [i,item] of orders.entries()) {
    const {asset, maker, row:{position,order}} = item;
    const read = i%2 ? maker.old : maker.current;
    const [minimum0,minimum1] = pair(asset,principal);
    const exit = command(fees,maker.next++,CANCEL,{position,order,minimum0,minimum1});
    if (i === 0) {
      const before = await read('position',position);
      assert.equal(await visitor('liquidity',{...exit,id:2n}),6);
      assert.equal(await read('liquidity',{...exit,order:order+1n}),10);
      assert.equal(await read('liquidity',{...exit,minimum0:principal+1n}),7);
      assert.deepEqual(await read('position',position),before);
      assert.equal((await read('balances')).high,exit.id-1n);
    }
    assert.equal(await read('liquidity',exit),0);
    const paid = await waitFor(pic,read,exit.id);
    const legs = [paid.output,paid.refund];
    const leg = legs[asset], other = legs[1-asset];
    assert.deepEqual([leg.state,leg.gross,leg.fee,other.state,other.gross,other.block],
      [PAID,principal,asset ? fees.fee1 : fees.fee0,0,0n,null]);
    item.exit = exit;
    item.leg = leg;
  }
}

async function replay(orders) {
  for (const [i,{maker,asset,row:{position,order},exit,leg}] of orders.entries()) {
    const other = i%2 ? maker.current : maker.old;
    assert.equal(await other('liquidity',exit),0);
    assert.equal(await other('verify_receipt',exit.id,asset+1,leg.block.some),true);
    assert.equal(await other('resume',exit.id),false);
    assert.equal((await other('position',position)).id,0n);
    assert.deepEqual(await other('order_result',order),{position,request:exit.id,state:CANCELED});
    assert.deepEqual(await other('liquidity_receipt',exit.id),{position,order,state:CANCELED,
      paid0:exit.minimum0,paid1:exit.minimum1});
  }
}

async function receipts(t, makers, orders, starts) {
  const totals = {paid:[], uniqueBlocks:[], fees:[], gross:[], net:[], wallets:[], vaults:[]};
  for (const [asset,token] of t.ledgers.entries()) {
    const rows = orders.filter(o => o.asset === asset);
    const start = starts[asset];
    const page = await token.admin.icrc3_get_blocks([{start,length:32n}]);
    assert.deepEqual([page.archived_blocks,page.log_length,page.blocks.length],[[],start+32n,32]);
    const unique = new Set(rows.map(o => o.leg.block.some));
    assert.deepEqual(unique,new Set(page.blocks.map(block => block.id)));
    assert.equal(unique.size,32);
    let gross = 0n, fees = 0n, net = 0n, wallets = 0n;
    for (const {leg,maker} of rows) {
      const {id,block} = page.blocks[Number(leg.block.some-start)];
      assert.equal(id,leg.block.some);
      const {btype,tx} = Object.fromEntries(block.Map);
      const {op,from,to,fee,amt} = Object.fromEntries(tx.Map);
      const wallet = who => ({Array:[{Blob:bytes(who)}]});
      assert.deepEqual([btype.Text,op.Text,from,to,fee.Nat,amt.Nat],
        ['1xfer','xfer',wallet(t.id),wallet(maker.owner),token.fee,principal-token.fee]);
      gross += leg.gross;
      fees += fee.Nat;
      net += amt.Nat;
    }
    for (const maker of makers) {
      const paid = await token.balance(maker.owner);
      assert.equal(paid,16n*(principal-token.fee));
      wallets += paid;
    }
    assert.deepEqual([gross,net+fees,wallets],[32n*principal,gross,net]);
    const vaults = await token.balance(t.id);
    assert.equal(vaults,asset ? 3535n : 3032n);
    const summary = {paid:rows.length,uniqueBlocks:unique.size,fees,gross,net,wallets,vaults};
    for (const key of Object.keys(summary)) totals[key].push(Number(summary[key]));
  }
  return totals;
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const {pic} = ctx, images = await releases('direct');
  const f = await fixture(ctx,images,{count:1,hold:false});
  const [t] = f.targets, [left,right] = t.ledgers;
  const as = image => who => client(pic,t.id,image.wire,who);
  const old = as(images.source), current = as(images.destination);
  const makers = [0,1].map(i => {
    const owner = named('capacity/'+i);
    t.owners.push(owner);
    return {owner,old:old(owner),current:current(owner),next:1n};
  });
  const host = local(ctx,images,f);
  const fees = {fee0:left.fee,fee1:right.fee,expires:await deadline(pic)};
  // Each phase measures all calls to these four local canisters. The initial
  // fixture install is excluded. Replays and receipt checks are in audit.
  const ids = {pool:t.id,registry:ctx.canisterId,ledger0:left.id,ledger1:right.id};
  const costs = {}, cycles = {};
  const mark = async phase => {
    const used = {};
    for (const [name,id] of Object.entries(ids)) {
      const balance = await pic.getCyclesBalance(id);
      assert.ok(Number.isSafeInteger(balance));
      if (phase) used[name] = costs[name]-balance;
      costs[name] = balance;
    }
    if (phase) cycles[phase] = used;
  };
  await mark();
  const {orders,spare,equalTimePairs} = await populate(pic,t,images,fees,makers);
  const before = await checkOrders(old,t,makers,orders);
  const refused = [await overflow(makers[0].old,fees,makers[0],spare)];
  const starts = await heights(t.ledgers);
  await mark('setup');
  await upgrade(host,images,f);
  await mark('upgrade');
  const after = await checkOrders(current,t,makers,orders);
  await checkOrders(old,t,makers,orders);
  fees.expires = await deadline(pic);
  refused.push(await overflow(makers[0].current,fees,makers[0],spare));
  assert.deepEqual(await heights(t.ledgers),starts);
  await cancel(pic,fees,orders,current(t.trader));
  await mark('cancel');
  await replay(orders);
  const first = makers[0];
  const close = command(fees,first.next++,REDUCE,{position:spare.id,liquidity:spare.liquidity,minimum1:2n});
  assert.equal(await first.current('liquidity',close),0);
  const {refund} = await waitFor(pic,first.old,close.id);
  assert.deepEqual([refund.state,refund.gross,refund.block],[DUST,2n,null]);
  await pic.tick(12);
  const dust = [0,0];
  for (const [i,maker] of makers.entries()) {
    const b = await maker.current('balances');
    assert.deepEqual([b.available0,b.available1,b.reserved0,b.reserved1],[0n,i ? 0n : 2n,0n,0n]);
    dust[1] += Number(b.available1);
  }
  const final = await checkOrders(current,t,makers,orders,true);
  await checkOrders(old,t,makers,orders,true);
  assert.deepEqual(await current(t.trader)('balances'),t.credit);
  assert.deepEqual(await old(t.lp)('position',1n),t.position);
  const totals = await receipts(t,makers,orders,starts);
  const pool = t.id.toText();
  assert.deepEqual(await host.observe(pool,true),await host.observe(pool,false));
  const end = (await f.govern('metadata')).changes;
  assert.equal(end,f.revision+1);
  await mark('audit');
  console.log('UPGRADE14_CAPACITY',JSON.stringify({
    path:images.path,registry:V5,from:images.source.wasmSha256,to:images.destination.wasmSha256,
    start:f.revision,end,positions:{before:before.positions,after:after.positions,final:final.positions},
    orders:{upper:32,lower:32,final:final.active_orders},equalTimePairs,overflow:refused,
    canceled:orders.length,...totals,dust,cycles,
  }));
  return 'Registered KEEP preserved all 64 resting orders. Both owners canceled and proved every payment.';
}
