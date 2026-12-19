// T-08 and T-09 on five local ICRC ledgers. Find prefix sizes by searching
// forward cash amounts with BigInt, independently of the canister's inverses.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, DEPTH = 1, ABSOLUTE = 2, RATE = 3, OWN = 4;
const P = 100_000_000n, SECOND = 1_000_000_000n, owners = [alice,bo];
const sum = list => list.reduce((a,b) => a+b,0n);
const ceil = (n,d) => (n+d-1n)/d;
const units = p => p.unit/P;
const terms = r => [r.source,r.target,r.requested,r.floor,r.cap,r.absolute,r.full,r.deadline_ns];
const amount = rows => sum(rows.map(r => r.amount));
const value = (rows,sign) => sum(rows.map(r => r.gross+sign*r.fee));
function slice(m,n) {
  const gross = n*m.price*1_000_000n/(P*m.p.unit);
  return {m,amount:n,price:m.price,gross,fee:gross/1000n};
}

// Each list names makers explicitly in expected price and acceptance order,
// stopping before any own order or price violation. No splitting a maker.
function prefix(rows,n) {
  const out = [];
  for (const m of rows) {
    if (!n) break;
    const take = n < m.remaining ? n : m.remaining;
    out.push(slice(m,take));
    n -= take;
  }
  assert.equal(n,0n);
  return out;
}
function plan(bids,asks,requested) {
  const total = rows => sum(rows.map(m => m.remaining));
  const available = total(bids) < requested ? total(bids) : requested;
  const net = n => value(prefix(bids,n),-1n);
  const cost = n => value(prefix(asks,n),1n);
  const budget = net(available);
  let lo = 0n, hi = total(asks);
  while (lo < hi) {
    const q = (lo+hi+1n)/2n;
    if (cost(q) <= budget) lo = q;
    else hi = q-1n;
  }
  const received = lo, spent = cost(received);
  assert.ok(spent > 0n && spent <= budget);
  if (received < total(asks)) assert.ok(cost(received+1n) > budget);
  lo = 1n;
  hi = available;
  while (lo < hi) {
    const s = (lo+hi)/2n;
    if (net(s) >= spent) hi = s;
    else lo = s+1n;
  }
  const sold = lo;
  assert.ok(net(sold-1n) < spent && net(sold) >= spent);
  const sales = prefix(bids,sold), buys = prefix(asks,received);
  assert.ok([...sales,...buys].every(r => r.gross > 0n));
  return {sales,buys,sold,received,residual:net(sold)-spent};
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const call = (who,...cmd) => ctx.callAs(who,baseline,...cmd);
  const admin = (...cmd) => ctx.call(baseline,...cmd);
  const peers = await installLedgers(ctx), [usd,btc,eth,icp,sol] = peers;
  assert.deepEqual(peers.map(p => [p.symbol,p.decimals]),
    [['ckUSDC',6],['ckBTC',8],['ckETH',18],['ICP',8],['ckSOL',9]]);
  const claims = owners.map(() => peers.map(() => 0n));
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) {
    const k = p.asset;
    assert.equal(await admin('configure',k,p.canisterId.toUint8Array()),0);
    for (const [i,who] of owners.entries()) {
      const key = 501n+BigInt(k), n = k ? 26n*p.unit/10n : (i ? 1000n : 25n)*usd.unit;
      const block = await p.push(who,n,key);
      await checkReceipt(p,block,{from:who,to:canisterId,amount:n,key,pull:false});
      assert.equal(await call(who,'claim_push',k,n,key,block),0);
      assert.equal(await p.balance(who),p.initial-n-p.fee);
      claims[i][k] = n;
    }
  }
  const blocks = await histories(), custody = peers.map(p => sum(claims.map(a => a[p.asset])));
  const active = new Map(), journal = [], prints = [[],[]], counts = [0,0,0,0,0];
  const lock = usd.unit, held = 20_020_000n;
  let id = 1000n, vault = 0n, treasury = 0n, residual = 0n, directions = 0;
  const head = async () => (await call(alice,'maker_state')).through;
  const status = (who,key) => call(who,'partial_status',key);
  const quote = t => call(alice,'partial_quote',...terms(t));
  const swap = (t,sell,buy) => {
    const [source,target,...tail] = terms(t);
    return call(alice,'partial_swap',source,target,sell,buy,...tail);
  };
  const lookup = (who,keys) => call(who,'order_status',keys);
  async function post(p,side,n,price,i=1,deadline=0n) {
    const key = id++;
    assert.equal(await call(owners[i],'order',p.asset,key,side,n,price,0,deadline),0);
    const m = {key,p,side,i,price,remaining:n};
    active.set(key,m);
    return m;
  }
  async function cancel(m) {
    assert.equal(await call(owners[m.i],'cancel',m.key),0);
    active.delete(m.key);
  }
  async function clear() {
    const result = await call(bo,'cancel_orders',0,await head());
    const rows = [...active.values()].filter(m => m.i === 1);
    assert.deepEqual([result.code,result.count],[0,rows.length]);
    for (const m of rows) active.delete(m.key);
  }
  function hold(m) {
    if (m.side === SELL) return m.remaining;
    const cost = ceil(m.remaining*m.price*usd.unit,P*m.p.unit);
    return cost+ceil(cost,1000n);
  }
  function position(i,k) {
    const reserved = sum([...active.values()].filter(m =>
      m.i === i && (m.side === BUY ? 0 : m.p.asset) === k).map(hold));
    const locked = !i && !k ? lock : 0n;
    return [claims[i][k]-reserved-locked,reserved,locked];
  }
  async function verifyPositions() {
    for (const [i,who] of owners.entries()) {
      const wallet = await call(who,'wallet');
      assert.deepEqual(wallet.assets.map(a => [a.free,a.held,a.locked]),peers.map(p => position(i,p.asset)));
    }
    assert.deepEqual(peers.map(p => sum(claims.map(a => a[p.asset])) +
      (p.asset === 0 ? vault+treasury : 0n)),custody);
    assert.equal(active.get(standby.key),standby);
    assert.equal(hold(standby),held);
    assert.equal(claims[0][0],25n*usd.unit+residual);
  }
  const makers = async () => Promise.all(owners.map((who,i) =>
    lookup(who,[...active.values()].filter(m => m.i === i).map(m => m.key))));
  async function refuse(t,code,sell=id++,buy=id++) {
    const before = await head();
    assert.equal(await swap(t,sell,buy),code);
    assert.equal(await head(),before);
    assert.deepEqual(await lookup(alice,[sell,buy]),[null,null]);
    await verifyPositions();
  }
  async function decide(t,reason,reference,keys,admitAt) {
    const [sell,buy] = keys ?? [id++,id++];
    const before = await head(), old = reason ? await makers() : [];
    const {sales,buys,sold,received} = reference ?? {sales:[],buys:[],sold:0n,received:0n};
    if (reference) {
      assert.ok(sold <= t.requested && sales.every(x => x.price >= t.floor)
        && buys.every(x => x.price <= t.cap));
      const expected = received < t.absolute ? ABSOLUTE :
        received*t.requested < t.full*sold ? RATE : 0;
      assert.equal(reason,expected);
    } else assert.ok(reason === DEPTH || reason === OWN);
    const amounts = reason ? Array(7).fill(0n) : [sold,received,sum(sales.map(x => x.gross)),
      sum(sales.map(x => x.fee)),sum(buys.map(x => x.gross)),sum(buys.map(x => x.fee)),reference.residual];
    function check(r,isQuote) {
      assert.deepEqual(terms(r),terms(t));
      assert.deepEqual([r.code,r.status,r.reason,r.sell_key,r.buy_key],
        [0,reason ? 5 : 2,reason,isQuote ? 0n : sell,isQuote ? 0n : buy]);
      assert.deepEqual([r.sold,r.received,r.sale_gross,r.sale_fee,r.buy_gross,r.buy_fee,r.residual],amounts);
      const publicPlan = rows => isQuote && !reason ? rows.map(({m,...x}) => x) : [];
      assert.deepEqual(r.sale_plan.map(x => ({...x})),publicPlan(sales));
      assert.deepEqual(r.buy_plan.map(x => ({...x})),publicPlan(buys));
      assert.deepEqual([r.free_source,r.free_target,r.free_quote],isQuote ?
        [t.source,t.target,0].map(k => position(0,k)[0]) : [0n,0n,0n]);
      const first = BigInt(prints[0].length+1), lastSale = first+BigInt(sales.length)-1n;
      assert.deepEqual([r.first_fill,r.last_sale,r.last_fill],
        isQuote || reason ? [0n,0n,0n] : [first,lastSale,lastSale+BigInt(buys.length)]);
    }
    const q = await quote(t);
    if (admitAt === undefined) check(q,true);
    else assert.deepEqual([q.code,q.status,q.reason],[0,2,0]);
    assert.equal(await head(),before);
    if (admitAt !== undefined) await pic.setTime(admitAt);
    await swap(t,sell,buy); // Submission response lost. Use only the original sale key.
    const row = await status(alice,sell);
    check(row,false);
    assert.ok(q.created_ns <= row.created_ns && row.created_ns < t.deadline_ns);
    assert.equal(await head(),before+2n);
    assert.equal((await status(alice,buy)).code,8);
    assert.equal((await status(bo,sell)).code,8);
    if (reason) assert.deepEqual(await makers(),old,'killed plan changed a maker');
    else {
      const slices = [...sales,...buys];
      const rows = await lookup(bo,slices.map(x => x.m.key));
      for (const [j,x] of slices.entries()) {
        const {m,gross,fee,amount:n} = x, maker = gross/2000n, takerSide = 1-m.side;
        const v = (maker+fee)/2n;
        vault += v;
        treasury += maker+fee-v;
        const print = BigInt(prints[0].length+1);
        for (const i of [0,1]) {
          const side = i ? m.side : takerSide, sign = side === BUY ? 1n : -1n;
          const key = i ? m.key : side === SELL ? sell : buy;
          const charge = i ? maker : fee;
          claims[i][0] -= sign*gross+charge;
          claims[i][m.p.asset] += sign*n;
          prints[i].push([m.p.asset,print,key,side,!!i,n,m.price,gross,charge,row.created_ns]);
        }
        m.remaining -= n;
        const {asset,order:r} = rows[j].some;
        // The 100.10 bid leaves nine SOL atoms. That tail has zero
        // executable gross and is cancelled without another execution.
        const dust = m.remaining > 0n && slice(m,m.remaining).gross === 0n;
        assert.deepEqual([asset,r.key,r.price,r.status,r.filled,r.remaining,r.held,r.gross,r.fee],
          [m.p.asset,m.key,m.price,dust ? 3 : m.remaining ? 1 : 2,n,m.remaining,dust ? 0n : hold(m),gross,maker]);
        if (!m.remaining || dust) active.delete(m.key);
      }
      residual += row.residual;
    }
    await verifyPositions();
    journal.push(row);
    ++counts[reason];
    return row;
  }

  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  await pic.setTime(start);
  const standby = await post(btc,BUY,2n*btc.unit,10n*P,0);
  const anchor = (await lookup(alice,[standby.key]))[0].some.order.created_ns;
  const until = anchor+120n*SECOND;
  assert.equal(await call(alice,'prepare_withdraw',0,lock-usd.fee,9n,until+300n*SECOND),0);
  const request = (s,t,n,floor,cap,absolute=1n,full=1n) =>
    ({source:s.asset,target:t.asset,requested:n,floor,cap,absolute,full,deadline_ns:until});
  const original = request(sol,icp,2n*sol.unit,10_010_000_000n,100n*P);
  const source = await post(sol,BUY,original.requested,original.floor);
  const stale = await post(icp,SELL,2n*icp.unit,original.cap,1,anchor+3n*SECOND);
  await refuse({...original,absolute:0n},5);
  await refuse({...original,full:0n},5);
  await refuse({...original,requested:claims[0][sol.asset]+1n},6);
  assert.equal((await quote(original)).status,2);
  await pic.setTime(start+1000);
  await refuse({...original,deadline_ns:anchor+SECOND},12);
  // The maker has a separate expiry. A stale successful preview cannot
  // authorize spending if admission finds the destination gone.
  active.delete(stale.key);
  const dry = await decide(original,DEPTH,null,null,start+3000);
  assert.equal(dry.created_ns,anchor+3n*SECOND);
  const expired = (await lookup(bo,[stale.key]))[0].some.order;
  assert.deepEqual([expired.status,expired.held,expired.filled],[4,0n,0n]);
  const target = await post(icp,SELL,2n*icp.unit,original.cap);
  const reference = plan([source],[target],original.requested);
  assert.deepEqual([reference.sold,reference.received,reference.residual],[1_999_999_991n,199_800_000n,0n]);
  assert.equal((await quote(original)).status,2);
  assert.equal(await swap(original,dry.sell_key,dry.buy_key),0);
  assert.deepEqual(await status(alice,dry.sell_key),dry);
  await decide({...original,absolute:2n*icp.unit},ABSOLUTE,reference);
  await decide({...original,full:reference.received+1n},RATE,reference);
  await decide({...original,absolute:reference.received,full:reference.received},0,reference);
  await clear();

  for (const s of peers.slice(1)) for (const t of peers.slice(1)) {
    if (s === t) continue;
    const a = units(s), b = units(t);
    const input = 5998n*a, output = 8994n*b-1n;
    const terms = request(s,t,input,100n*P,100n*P,output,2n*output);
    // Worse prices enter first. Although both a price boundary and a
    // one-tick violation can floor to the same gross, only one qualifies.
    await post(s,BUY,5000n*a,terms.floor-1n);
    const tail = await post(s,BUY,1000n*a,terms.floor);
    const bids = [await post(s,BUY,999n*a,200n*P),await post(s,BUY,1001n*a,200n*P),tail];
    await post(t,SELL,5000n*b,terms.cap+1n);
    const missed = await decide(terms,DEPTH);
    const last = await post(t,SELL,5000n*b,terms.cap);
    const asks = [await post(t,SELL,3998n*b,50n*P),await post(t,SELL,4002n*b,50n*P),last];
    const ref = plan(bids,asks,input);
    assert.deepEqual([ref.sold,ref.received,ref.residual],[2999n*a,output,0n]);
    assert.equal(ref.received*input,terms.full*ref.sold);
    assert.equal(ref.sales.at(-1).amount,999n*a);
    assert.equal(value([slice(tail,1000n*a)],-1n),value([slice(tail,999n*a)],-1n));
    assert.equal(value(ref.sales,-1n),4996n);
    assert.equal(value(ref.buys,1n),4996n);
    assert.equal(await swap(terms,missed.sell_key,missed.buy_key),0);
    assert.deepEqual(await status(alice,missed.sell_key),missed);
    await decide({...terms,absolute:output+1n,full:terms.full+1n},ABSOLUTE,ref);
    await decide({...terms,full:terms.full+1n},RATE,ref);
    await decide(terms,0,ref);
    await clear();
    ++directions;
  }

  // No trading around a self-order. When an earlier external prefix is
  // enough it is usable, but orders behind the owner's ask are unreachable.
  const boundary = request(btc,eth,670n,300n*P,102n*P);
  const bid = await post(btc,BUY,1000n,300n*P);
  const ask = await post(eth,SELL,1001n*units(eth),100n*P);
  const ownBid = await post(btc,BUY,1000n,310n*P,0);
  await decide(boundary,OWN);
  await cancel(ownBid);
  const ownAsk = await post(eth,SELL,1001n*units(eth),99n*P,0);
  await decide(boundary,OWN);
  await cancel(ownAsk);
  const wall = await post(eth,SELL,1001n*units(eth),101n*P,0);
  await post(eth,SELL,1001n*units(eth),102n*P);
  const small = plan([bid],[ask],boundary.requested);
  assert.deepEqual([small.sold,small.received,small.residual],[335n,1001n*units(eth),2n]);
  await decide(boundary,0,small);
  assert.equal((await lookup(alice,[wall.key]))[0].some.order.held,wall.remaining);
  await cancel(wall);
  await clear();

  // One live ticket leaves 127 more slots. At 128 and 127 live, neither
  // leg may be admitted alone. Reuse those same two keys once two slots fit.
  const limited = {...boundary,absolute:small.received+1n};
  const b = await post(btc,BUY,1000n,300n*P);
  const a = await post(eth,SELL,1001n*units(eth),100n*P);
  const padding = Array.from({length:125},() => ({key:id++,asset:btc.asset,side:BUY,
    amount:10_000n,price:5n*P,deadline_ns:0n,post_only:true}));
  for (let i=0;i<padding.length;i+=32) {
    const batch = padding.slice(i,i+32);
    assert.deepEqual([...await call(bo,'maker_batch',batch)],batch.map(() => 0));
    for (const item of batch) active.set(item.key,{...item,i:1,p:btc,remaining:item.amount});
  }
  const keys = [id++,id++], overload = [];
  for (const item of padding.slice(0,2)) {
    overload.push(active.size);
    // Both keys are now archived. Their decisions still precede capacity.
    assert.equal(await swap(original,dry.sell_key,dry.buy_key),0);
    assert.equal(await swap({...original,absolute:2n},dry.sell_key,dry.buy_key),10);
    assert.deepEqual(await status(alice,dry.sell_key),dry);
    await refuse(limited,7,...keys);
    await cancel(active.get(item.key));
  }
  assert.deepEqual(overload,[128,127]);
  await decide(limited,ABSOLUTE,plan([b],[a],limited.requested),keys);
  await clear();
  assert.deepEqual([...active.keys()],[standby.key]);
  await verifyPositions();

  // Old receipts span several book rollovers. The buy key is a peer link,
  // never a second authority to replay or modify either side of the swap.
  const pinned = (await call(alice,'account_snapshot')).revision;
  const rows = [];
  for (;;) {
    const page = await call(alice,'partial_page',rows.at(-1)?.sell_key ?? 0n,7);
    assert.deepEqual([...page.owner],[...alice.toUint8Array()]);
    assert.equal(page.revision,pinned);
    assert.ok(page.items.length > 0 && page.items.length <= 7);
    rows.push(...page.items);
    assert.ok(rows.length <= journal.length);
    if (!page.more) break;
  }
  assert.deepEqual(rows,journal);
  for (const who of [bo,cy]) assert.deepEqual((await call(who,'partial_page',0n,64)).items,[]);
  const tickets = await lookup(alice,journal.flatMap(r => [r.sell_key,r.buy_key]));
  for (const [i,r] of journal.entries()) {
    for (const [leg,side] of [SELL,BUY].entries()) {
      const {asset,order:t} = tickets[2*i+leg].some;
      const amount = leg ? r.received : r.requested, filled = leg ? r.received : r.sold;
      assert.deepEqual([asset,t.key,t.route_peer,t.status,t.side,t.kind,t.amount,t.price,t.filled,
        t.remaining,t.held,t.gross,t.fee,t.created_ns,t.deadline_ns],
        [leg?r.target:r.source,leg?r.buy_key:r.sell_key,leg?r.sell_key:r.buy_key,r.status,side,6,
          amount,leg?r.cap:r.floor,filled,amount-filled,0n,leg?r.buy_gross:r.sale_gross,
          leg?r.buy_fee:r.sale_fee,r.created_ns,r.deadline_ns]);
    }
  }
  await pic.setTime(start+121_000);
  assert.equal(await admin('pause',true),0);
  const frozen = (await call(alice,'account_snapshot')).revision;
  for (const row of journal) {
    assert.equal(await swap(row,row.sell_key,row.buy_key),0);
    assert.equal(await swap({...row,full:row.full+1n},row.sell_key,row.buy_key),10);
    assert.deepEqual(await status(alice,row.sell_key),row);
  }
  const paid = journal.find(r => r.status === 2);
  for (const edit of [{source:btc.asset},{target:eth.asset},{requested:paid.requested-1n},
    {floor:paid.floor+1n},{cap:paid.cap+1n},{absolute:paid.absolute-1n},{deadline_ns:until+SECOND}])
    assert.equal(await swap({...paid,...edit},paid.sell_key,paid.buy_key),10);
  for (const [s,t] of [[id++,paid.sell_key],[paid.buy_key,id++],[paid.sell_key,id++],
    [id++,paid.buy_key],[paid.buy_key,paid.sell_key],[dry.sell_key,paid.buy_key]])
    assert.equal(await swap(paid,s,t),10);
  assert.equal((await call(alice,'account_snapshot')).revision,frozen);
  await verifyPositions();
  for (const [i,who] of owners.entries()) {
    const actual = await call(who,'my_fills',0n,200);
    assert.deepEqual(actual.map(({asset,fill:f}) =>
      [asset,f.id,f.key,f.side,f.maker,f.amount,f.price,f.gross,f.fee,f.at_ns]),prints[i]);
  }
  assert.deepEqual(await call(cy,'my_fills',0n,200),[]);
  for (const p of peers) {
    const k = p.asset, r = await admin('reserves',k);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.locked,r.fees,r.unresolved],
      [true,true,custody[k],custody[k],k?0n:lock,k?0n:vault+treasury,0]);
    assert.equal(await p.reserve(),custody[k]);
    const external = await Promise.all(owners.map(who => p.balance(who)));
    assert.equal(await p.actor.icrc1_total_supply(),sum(external)+custody[k]);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {directions,plateaus:directions,settled:counts[0],missing:counts[DEPTH],
    absolute:counts[ABSOLUTE],proportional:counts[RATE],self:counts[OWN],replayed:journal.length,
    fills:prints[0].length,overload,feeAtoms:String(vault+treasury),residual:String(residual),
    held:String(held),locked:String(lock),unchangedLedgers:5};
  console.log(JSON.stringify(result));
  return result;
}
