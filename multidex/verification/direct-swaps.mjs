// Installed D-21. The quantity and order of each expected slice come from
// the reference fixtures and Direct.tla, independently of the quote endpoint.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, PAID = 2, KILLED = 5, DEPTH = 1, MINIMUM = 2, SELF = 3, DUST = 4;
const P = 100_000_000n, SECOND = 1_000_000_000n;
const sum = xs => xs.reduce((a,b) => a+b, 0n);
const ceil = (n,d) => (n+d-1n)/d;
const terms = t => [t.asset,t.side,t.exact,t.input,t.limit,t.minimum,t.deadline_ns];
const owners = [alice, bo];

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const call = (who,...args) => ctx.callAs(who,baseline,...args);
  const admin = (...args) => ctx.call(baseline,...args);
  const peers = await installLedgers(ctx), [usd, btc, , icp] = peers;
  assert.deepEqual(peers.map(p => [p.symbol,p.decimals]),
    [['ckUSDC',6],['ckBTC',8],['ckETH',18],['ICP',8],['ckSOL',9]]);
  const claims = owners.map(() => peers.map(() => 0n));
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) {
    const k = p.asset;
    assert.equal(await admin('configure',k,p.canisterId.toUint8Array()),0);
    for (const [i,who] of owners.entries()) {
      const key = 501n + BigInt(k);
      const amount = k === 0 ? 5000n*p.unit : i === 0 ? p.unit/2n : 29n*p.unit/10n;
      const block = await p.push(who,amount,key);
      await checkReceipt(p,block,{from:who,to:canisterId,amount,key,pull:false});
      assert.equal(await call(who,'claim_push',k,amount,key,block),0);
      assert.equal(await p.balance(who),p.initial-amount-p.fee);
      claims[i][k] = amount;
    }
  }
  const custody = peers.map(p => sum(claims.map(a => a[p.asset])));
  const blocks = await histories(), until = await nowNs(pic) + 60n*SECOND;
  const active = new Map(), journal = [], prints = [[],[]];
  const reasons = [0,0,0,0,0];
  let next = 1000n, vault = 0n, treasury = 0n, lock = 0n, rejected = 0;
  const status = (who,key) => call(who,'direct_status',key);
  const head = async () => (await call(alice,'maker_state')).through;
  const submit = (key,t) => {
    const [asset,side,exact,...rest] = terms(t);
    return call(alice,'direct_swap',asset,side,exact,key,...rest);
  };
  const quote = t => call(alice,'direct_quote',...terms(t));
  const request = (p,side,exact,input,limit,minimum) =>
    ({asset:p.asset,side,exact,input,limit,minimum,deadline_ns:until});
  const order = async m => (await call(owners[m.i],'order_status',[m.key]))[0].some.order;
  async function post(p,side,n,price,i=1,deadline=0n) {
    const key = next++;
    assert.equal(await call(owners[i],'order',p.asset,key,side,n,price,0,deadline),0);
    const m = {key,i,p,side,n,price};
    active.set(key,m);
    return m;
  }
  async function remove(...rows) {
    for (const m of rows) if (active.has(m.key)) {
      assert.equal(await call(owners[m.i],'cancel',m.key),0);
      active.delete(m.key);
    }
  }
  function hold(m) {
    if (m.side === SELL) return m.n;
    const gross = ceil(m.n*m.price*usd.unit,m.p.unit*P);
    return gross + ceil(gross,1000n);
  }
  async function balances() {
    for (const [i,who] of owners.entries()) {
      const held = peers.map(() => 0n);
      for (const m of active.values()) if (m.i === i) held[m.side === BUY ? 0 : m.p.asset] += hold(m);
      const w = await call(who,'wallet');
      assert.deepEqual(w.assets.map(a => [a.free,a.held,a.locked]),claims[i].map((c,k) => {
        const locked = !i && !k ? lock : 0n;
        return [c-held[k]-locked,held[k],locked];
      }));
    }
    assert.deepEqual(peers.map(p => sum(claims.map(a => a[p.asset])) +
      (p.asset === 0 ? vault+treasury : 0n)),custody);
  }
  async function refused(t,code) {
    const key = next++, before = await head();
    assert.equal(await submit(key,t),code);
    assert.equal((await status(alice,key)).code,8);
    assert.equal(await head(),before);
    await balances();
    ++rejected;
  }

  // Every positive expectation specifies the exact maker keys in execution
  // order. A killed request must leave each of those same makers unchanged.
  async function check(t,reason,parts=[]) {
    const key = next++, p = peers[t.asset], buy = t.side === BUY, before = await head();
    const untouched = async () => Promise.all([...active.values()].map(order));
    const prior = reason ? await untouched() : [];
    const target = !buy ? t.input : !t.exact ? 0n : t.input*1000n/1001n*(p.unit*100n)/t.limit;
    const slices = parts.map(([m,n]) => {
      assert.ok(m.p === p && m.i === 1 && m.side !== t.side && n <= m.n);
      assert.ok(buy ? m.price <= t.limit : m.price >= t.limit);
      const g = n*m.price*usd.unit/(P*p.unit);
      assert.ok(g > 0n);
      return {m,n,g,maker:g/2000n,taker:g/1000n};
    });
    const base = sum(slices.map(s => s.n)), gross = sum(slices.map(s => s.g));
    const fee = sum(slices.map(s => s.taker)), spent = buy ? gross+fee : base;
    const received = buy ? base : gross-fee, remaining = t.input-spent;
    assert.ok(remaining >= 0n && (reason ? !parts.length : received >= t.minimum));
    if (t.exact && !reason) assert.equal(base,target);
    const expected = [0,reason ? KILLED : PAID,reason,target,base,gross,fee,spent,received,remaining];
    const outcome = r => [r.code,r.status,r.reason,r.target,r.base,r.gross,r.fee,r.spent,r.received,r.remaining];
    const balancesBefore = (await call(alice,'wallet')).assets;
    const q = await quote(t);
    assert.deepEqual([q.free_input,q.free_output],
      [balancesBefore[buy ? 0 : t.asset].free,balancesBefore[buy ? t.asset : 0].free]);
    assert.deepEqual(terms(q),terms(t));
    assert.deepEqual(outcome(q),expected,'preview '+key);
    assert.deepEqual(q.plan.map(fill => ({...fill})),slices.map(({m,n,g,taker}) => ({amount:n,price:m.price,gross:g,fee:taker})));
    assert.deepEqual([q.key,q.first_fill,q.last_fill],[0n,0n,0n]);
    assert.equal(await head(),before);
    // Drop the reply. A client must recover the decision by its private key.
    await submit(key,t);
    const row = await status(alice,key);
    assert.deepEqual(terms(row),terms(t));
    assert.deepEqual(outcome(row),expected,'receipt '+key);
    assert.deepEqual([row.plan,row.free_input,row.free_output],[[],0n,0n]);
    assert.equal(row.key,key);
    assert.ok(q.created_ns <= row.created_ns && row.created_ns < t.deadline_ns);
    assert.equal(await head(),before+1n);
    assert.equal((await status(bo,key)).code,8);
    if (reason) assert.deepEqual(await untouched(),prior);
    const first = BigInt(prints[0].length+1);
    for (const {m,n,g,maker,taker} of slices) {
      const id = BigInt(prints[0].length+1);
      for (const i of [0,1]) {
        const side = i ? m.side : t.side, charge = i ? maker : taker;
        const sign = side === BUY ? 1n : -1n;
        claims[i][0] -= sign*g+charge;
        claims[i][p.asset] += sign*n;
        prints[i].push([p.asset,id,i ? m.key : key,side,!!i,n,m.price,g,charge,row.created_ns]);
      }
      const v = (maker+taker)/2n;
      vault += v;
      treasury += maker+taker-v;
      m.n -= n;
      const makerRow = await order(m);
      assert.deepEqual([makerRow.status,makerRow.remaining,makerRow.held,makerRow.gross,makerRow.fee],
        [m.n ? 1 : 2,m.n,hold(m),g,maker]);
      if (!m.n) active.delete(m.key);
    }
    assert.deepEqual([row.first_fill,row.last_fill],reason ? [0n,0n] : [first,BigInt(prints[0].length)]);
    await balances();
    journal.push(row);
    ++reasons[reason];
    return row;
  }

  // Neither unrelated holds nor an unfinished payment can finance a swap.
  const start = (Math.floor(await pic.getTime()/1000)+2)*1000;
  await pic.setTime(start);
  const heldBid = await post(btc,BUY,600n*btc.unit,P,0);
  const anchor = (await order(heldBid)).created_ns;
  assert.equal(hold(heldBid),600_600_000n);
  const sample = request(btc,BUY,false,1_000_000_000n,625n*P,1n);
  const available = claims[0][0]-hold(heldBid);
  await refused({...sample,input:available+1n},6);
  lock = usd.unit;
  assert.equal(await call(alice,'prepare_withdraw',0,lock-usd.fee,9n,until+300n*SECOND),0);
  await refused({...sample,input:available-lock+1n},6);
  await refused({...sample,minimum:0n},5);
  await pic.setTime(start+1000);
  await refused({...sample,deadline_ns:anchor+SECOND},12);
  assert.equal(await admin('pause',true),0);
  await refused(sample,3);
  assert.equal(await admin('pause',false),0);
  assert.equal(await submit(9n,sample),10);
  assert.equal(await submit(heldBid.key,sample),10);

  // Scale price by 100 and quantity down by 100 to fit the three-ICP test
  // wallets. The two budgets are identical. Only FOK fixes a base target.
  const cash = 1000n*usd.unit, max = 625n*P;
  const exact = request(icp,BUY,true,cash,max,159_840_159n);
  const walk = request(icp,BUY,false,cash,max,197_441_141n);
  await pic.setTime(start+2000);
  const high = await post(icp,SELL,150_000_000n,600n*P);
  assert.equal((await order(high)).created_ns,anchor+2n*SECOND);
  const best = await post(icp,SELL,50_000_000n,500n*P);
  await pic.setTime(start+3000);
  const full = await check({...exact,deadline_ns:anchor+3n*SECOND+1n},0,
    [[best,best.n],[high,109_840_159n]]);
  assert.equal(full.created_ns,full.deadline_ns-1n);
  assert.deepEqual([full.gross,full.fee,full.spent,full.remaining],
    [909_040_954n,909_040n,909_949_994n,90_050_006n]);
  await remove(high);
  const bid = await post(icp,BUY,full.base,max);
  await check(request(icp,SELL,true,full.base,max,998_001_993n),0,[[bid,full.base]]);
  const deep = await post(icp,SELL,200_000_000n,508n*P);
  const cheap = await post(icp,SELL,50_000_000n,500n*P);
  const budget = await check(walk,0,[[cheap,cheap.n],[deep,147_441_141n]]);
  assert.deepEqual([budget.gross,budget.fee,budget.spent,budget.remaining],
    [999_000_996n,999_000n,999_999_996n,4n]);
  await remove(deep);

  for (const p of peers.slice(1)) {
    // Direct.tla's 50 quote atoms per hundred base atoms. Gross and fee
    // floors must be applied to 2,500 and 7,500 independently even at the
    // same price. In particular 1 + 3 taker atoms differs from 5 in bulk.
    const price = n => n*p.unit;
    for (const side of [BUY,SELL]) for (const all of [false,true]) {
      const buy = side === BUY;
      const limit = price(buy ? all ? 62n : 51n : all ? 49n : 50n);
      const input = buy ? 6903n : 12003n;
      const minimum = buy ? all ? 11122n : 13719n : all ? 5977n : 4996n;
      const t = request(p,side,all,input,limit,minimum);
      const offer = (n,at) => post(p,1-side,n,at);
      const outside = await offer(30000n,limit+(buy ? 1n : -1n));
      const first = await offer(2500n,price(50n)), second = await offer(7500n,price(50n));
      if (all) await check({...t,minimum:1n},DEPTH);
      const parts = [[first,2500n],[second,7500n]];
      let third;
      if (buy || all) {
        third = await offer(30000n,price(buy ? 51n : 49n));
        parts.push([third,buy ? all ? 1122n : 3719n : 2003n]);
      }
      if (buy && all) await check({...t,input:6208n,minimum:1n},DUST);
      await check({...t,minimum:minimum+1n},MINIMUM);
      const done = await check(t,0,parts);
      assert.equal(done.received,minimum);
      assert.equal(done.remaining,buy ? all ? 1327n : 2n : all ? 0n : 2003n);
      assert.deepEqual([(await order(outside)).filled,(await order(outside)).remaining],[0n,30000n]);
      await remove(outside,...(third ? [third] : []));
    }
    // A whole slice actually costing 1,250 + 1 fits, even though its
    // unrounded gross was 1,250.5. A ceiling-based precheck would trim it.
    const whole = await post(p,SELL,2501n,price(50n));
    await check(request(p,BUY,false,1251n,price(50n),2501n),0,[[whole,2501n]]);
    // The matching plan can reach a self-order after an affordable outside
    // maker. It must leave the entire prefix and the owner's quote intact.
    const other = await post(p,SELL,2500n,price(50n));
    const own = await post(p,SELL,7500n,price(51n),0);
    const t = request(p,BUY,false,6903n,price(51n),1n);
    const killed = await check(t,SELF);
    await remove(own);
    assert.equal((await quote(t)).status,PAID);
    assert.equal(await submit(killed.key,t),0);
    assert.deepEqual(await status(alice,killed.key),killed);
    await remove(other);

    // At or past the maker's expiry its old quote no longer participates,
    // even if the global timer has yet to release its reservation.
    const tick = 4+p.asset;
    const expiring = await post(p,SELL,2500n,price(50n),1,anchor+BigInt(tick)*SECOND);
    assert.equal((await quote(t)).status,PAID);
    await pic.setTime(start+tick*1000);
    await pic.tick(1);
    active.delete(expiring.key);
    await check(t,DEPTH);
    const expired = await order(expiring);
    assert.deepEqual([expired.status,expired.held,expired.filled],[4,0n,0n]);
  }

  // Losing the maker between preview and commit must invalidate the plan.
  const gone = await post(icp,SELL,50_000_000n,500n*P);
  const changed = {...walk,minimum:1n};
  assert.equal((await quote(changed)).status,PAID);
  await remove(gone);
  await check(changed,DEPTH);
  assert.deepEqual([...active.keys()],[heldBid.key]);
  assert.ok(await head() > 128n,'exercise receipts on both sides of book rollover');

  // Every receipt is private, key-ordered and unchanged after the reviewed
  // deadline. Replaying a paid or killed key cannot consult today's depth.
  const pages = [], pinned = (await call(alice,'account_snapshot')).revision;
  const first = await call(alice,'direct_page',0n,0);
  assert.deepEqual(first.items,[journal[0]]);
  assert.equal(first.more,true);
  const end = await call(alice,'direct_page',(1n<<64n)-1n,0);
  assert.deepEqual(end.items,[]);
  assert.equal(end.more,false);
  let cursor = 0n;
  while (true) {
    const page = await call(alice,'direct_page',cursor,7);
    assert.deepEqual([...page.owner],[...alice.toUint8Array()]);
    assert.equal(page.revision,pinned);
    assert.ok(page.items.length <= 7 && page.items.length > 0);
    pages.push(...page.items);
    assert.ok(pages.length <= journal.length && page.items.at(-1).key > cursor);
    cursor = page.items.at(-1).key;
    if (!page.more) break;
  }
  assert.deepEqual(pages,journal);
  const tickets = await call(alice,'order_status',journal.map(t => t.key));
  for (const [j,r] of journal.entries()) {
    const {asset,order:t} = tickets[j].some;
    const amount = r.side === SELL ? r.input : r.status === KILLED ? r.target : r.base;
    assert.deepEqual([asset,t.key,t.status,t.side,t.amount,t.price,t.filled,t.remaining,
      t.held,t.gross,t.fee,t.deadline_ns,t.created_ns],
      [r.asset,r.key,r.status,r.side,amount,r.limit,r.base,amount-r.base,
        0n,r.gross,r.fee,r.deadline_ns,r.created_ns]);
  }
  for (const who of [bo,cy]) assert.deepEqual((await call(who,'direct_page',0n,64)).items,[]);
  await pic.setTime(Number(until/1_000_000n)+1000);
  const before = (await call(alice,'account_snapshot')).revision;
  for (const row of journal) {
    assert.equal(await submit(row.key,row),0);
    assert.equal(await submit(row.key,{...row,minimum:row.minimum+1n}),10);
    assert.deepEqual(await status(alice,row.key),row);
  }
  for (const edit of [{asset:btc.asset},{side:SELL},{exact:false},{limit:max+1n},
                      {input:cash-1n},{deadline_ns:until+SECOND}])
    assert.equal(await submit(full.key,{...full,...edit}),10);
  assert.equal((await call(alice,'account_snapshot')).revision,before);
  await balances();
  for (const [i,who] of owners.entries()) {
    const rows = await call(who,'my_fills',0n,200);
    assert.deepEqual(rows.map(({asset,fill:f}) =>
      [asset,f.id,f.key,f.side,f.maker,f.amount,f.price,f.gross,f.fee,f.at_ns]),prints[i]);
  }
  assert.deepEqual(await call(cy,'my_fills',0n,200),[]);
  for (const p of peers) {
    const k = p.asset, a = await admin('reserves',k);
    assert.deepEqual([a.valid,a.exact,a.actual,a.liabilities,a.locked,a.fees,a.unresolved],
      [true,true,custody[k],custody[k],k ? 0n : lock,k ? 0n : vault+treasury,0]);
    assert.equal(await p.reserve(),custody[k]);
    const external = await Promise.all(owners.map(who => p.balance(who)));
    assert.equal(await p.actor.icrc1_total_supply(),sum(external)+custody[k]);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {directions:8,settled:reasons[0],depth:reasons[1],minimum:reasons[2],
    self:reasons[3],dust:reasons[4],rejected,replayed:journal.length,fills:prints[0].length,
    exactChange:String(full.remaining),budgetChange:String(budget.remaining),
    feeAtoms:String(vault+treasury),held:String(hold(heldBid)),locked:String(lock),unchangedLedgers:5};
  console.log(JSON.stringify(result));
  return result;
}
