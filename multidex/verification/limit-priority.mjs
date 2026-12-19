// T-01. Competition at private acceptance and public matching use different
// clocks. Keep timer dispatch paused so no keeper can intervene between steps.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, identity, installLedgers} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const BUY = 0, SELL = 1, LIMIT = 0, IOC = 1, FOK = 2;
const OPEN = 1, FILLED = 2, CANCELLED = 3, KILLED = 5;
const P = 100_000_000n, PAR = 100n * P, MARK = 98n * P, EPOCH = 1n;
const ceil = (n,d) => (n+d-1n)/d;
const conflict = {code:10,cancelled:false,placed:false};
const success = {code:0,cancelled:true,placed:true};

// Two different methods, one PocketIC tick. Use the actual committed sequence,
// never submission order, to predict who should receive the only available lot.
async function compete({pic,baseline,canisterId}, requests) {
  const effective = {CanisterId:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const pending = [];
  for (const [sender,method,args] of requests) {
    const wire = baseline.wire[method];
    const ticket = await pic.client.submitCall({canisterId,sender,
      method:wire.methodName,payload:wire.encodeRequest(args)});
    pending.push([wire,{effective_principal:effective,message_id:ticket.messageId}]);
  }
  await pic.tick();
  for (const [wire,messageId] of pending) {
    const response = await pic.client.ingressStatus({messageId});
    assert.ok(response?.body,'both policies admitted in the same tick');
    assert.equal(wire.decodeResponse(new Uint8Array(response.body)),0);
  }
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const call = (who,...args) => ctx.callAs(who,baseline,...args);
  const admin = (...args) => ctx.call(baseline,...args);
  const peers = await installLedgers(ctx,[cy]), [usd,...bases] = peers;
  const owners = [alice,bo,cy];
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const claims = new Map(owners.map(w => [w,peers.map(() => 0n)]));
  const prints = new Map(owners.map(w => [w,[]]));
  const head = async () => (await call(cy,'maker_state')).through;
  const revision = async () => (await call(cy,'account_snapshot')).revision;
  const stage = (who,key) => call(who,'stage_status',key);
  const ticket = async (who,key) => (await call(who,'order_status',[key]))[0].some.order;
  const turn = async () => assert.equal(await call(cy,'settle_stages'),0);
  const resultRows = [], saved = [];
  let fills = 0n, fees = 0n, sequence = 0n;

  assert.deepEqual(peers.map(p => p.decimals),[6,8,18,8,9]);
  for (const p of peers) {
    assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
    for (const who of p===usd ? owners : [alice,bo]) {
      const amount = (p===usd ? 2_000n : 2n)*p.unit, key = BigInt(p.asset+1);
      const block = await p.push(who,amount,key);
      await checkReceipt(p,block,{from:who,to:canisterId,amount,key,pull:false});
      assert.equal(await call(who,'claim_push',p.asset,amount,key,block),0);
      claims.get(who)[p.asset] = amount;
    }
  }
  const funded = await histories();
  async function balances(who,slot=-1,held=0n) {
    const w = await call(who,'wallet');
    assert.deepEqual(w.assets.map(a => [a.free,a.held,a.locked]),
      claims.get(who).map((n,k) => k===slot ? [n-held,held,0n] : [n,0n,0n]));
  }
  const reporters = Array.from({length:9},(_,i) => identity(40+i));
  assert.equal(await admin('configure_prices',EPOCH,reporters.map(p => p.toUint8Array())),0);
  let paused = await admin('set_dispatch_paused',true);
  for (let i=0;i<10 && paused.pending_timer_callbacks;i++) {
    await pic.tick(2);
    paused = await admin('set_dispatch_paused',true);
  }
  assert.deepEqual([paused.paused,paused.pending_timer_callbacks,paused.pending_call_callbacks],[true,0,0n]);
  let clock = (Math.floor(await pic.getTime()/1000)+2)*1000;
  const advance = () => pic.setTime(clock+=1000);
  const deadline = () => BigInt(clock+12_000)*1_000_000n;

  for (const {asset,unit,symbol} of bases) {
    // Cy buys on the first pass, then sells exactly that inventory. The
    // extra atom tests the ceiling on bids at every installed base scale.
    const lot = unit/10n+1n;
    const gross = (n,price) => n*price*usd.unit/(unit*P);
    const reserve = (side,n) => {
      const cost = ceil(n*PAR*usd.unit,unit*P);
      return side===BUY ? cost+ceil(cost,1000n) : n;
    };
    let round = 0n;
    async function publish() {
      await advance();
      assert.equal(await admin('begin_prices',asset,EPOCH,++round),0);
      for (let i=0;i<5;i++)
        assert.equal(await call(reporters[i],'report_price',asset,EPOCH,round,i,MARK),0);
      const m = await call(cy,'market_mark',asset);
      assert.deepEqual([m.epoch,m.published,m.source,m.price],[EPOCH,round,1,MARK]);
    }
    async function order(who,key,side,n=lot,price=PAR,kind=LIMIT) {
      assert.equal(await call(who,'order',asset,key,side,n,price,kind,0n),0);
      return ticket(who,key);
    }
    function record(maker,mkey,taker,tkey,side,price,at) {
      const cost = gross(lot,price), id = ++fills;
      for (const [who,key,s,m] of [[maker,mkey,1-side,true],[taker,tkey,side,false]]) {
        const fee = cost/(m ? 2000n : 1000n), sign = s===BUY ? 1n : -1n;
        claims.get(who)[asset] += sign*lot;
        claims.get(who)[0] -= sign*cost+fee;
        fees += fee;
        prints.get(who).push([asset,id,key,s,m,lot,price,cost,fee,at]);
      }
    }
    for (const side of [SELL,BUY]) {
      const k = BigInt(10_000*asset+1_000*side), slot = side===BUY ? 0 : asset;
      const better = PAR+(side===BUY ? P : -P);
      const replace = async (old,key) => ({...await call(alice,'replace_order',old,key,lot,PAR,0n)});
      const cancel = async (through,count) =>
        assert.deepEqual({...await call(alice,'cancel_orders',asset,through)},{code:0,count});
      const live = async (receipt,filled,status,fee) => {
        const detail = await call(alice,'stage_detail',receipt.key);
        assert.deepEqual(detail.receipt,receipt);
        const o = await ticket(alice,receipt.key);
        assert.deepEqual(detail.order.some,o);
        assert.deepEqual([o.key,o.id,o.kind,o.side,o.price,o.status,o.amount,o.filled,o.remaining,
          o.held,o.gross,o.fee,o.created_ns,o.deadline_ns],
          [receipt.key,receipt.order_id,LIMIT,side,PAR,status,2n*lot,filled,2n*lot-filled,
            status===OPEN ? reserve(side,2n*lot-filled) : 0n,gross(filled,PAR),fee,
            receipt.final_ns,receipt.deadline_ns]);
        return detail;
      };

      // A single public offer cannot fill both policies. Reusing the staged
      // key as a replacement must preserve the prior order and its escrow.
      await advance();
      const old = await order(alice,k,side,lot,2n*PAR-better);
      const limit = [asset,k+1n,side,2n*lot,PAR,EPOCH,deadline()];
      const fok = [asset,k+1n,side,lot,PAR,EPOCH,deadline()];
      const requests = [[alice,'stage_limit',limit],[bo,'stage_fok',fok]];
      await compete(ctx,side===BUY ? requests.reverse() : requests);
      const a = await stage(alice,k+1n), b = await stage(bo,k+1n);
      assert.deepEqual([a.status,b.status,a.created_ns,a.reserved,b.reserved],
        [17,1,b.created_ns,reserve(side,2n*lot),reserve(side,lot)]);
      const first = a.sequence<b.sequence ? alice : bo, second = first===alice ? bo : alice;
      const blocked = await revision();
      assert.equal(await call(alice,'stage_fok',...limit),10);
      assert.equal(await call(bo,'stage_limit',...fok),10);
      assert.deepEqual(await replace(k,k+1n),conflict);
      assert.deepEqual(await ticket(alice,k),old);
      assert.equal(await revision(),blocked);
      await balances(alice,slot,old.held+a.reserved);
      await balances(bo,slot,b.reserved);
      assert.equal(await call(alice,'cancel',k),0);
      const offer = await order(cy,k+2n,1-side);
      await publish();
      assert.equal(await call(bo,'order',asset,k+3n,side,lot,PAR,IOC,0n),7);
      await turn();
      const winner = await stage(first,k+1n);
      assert.deepEqual([winner.sequence,winner.order_id,winner.gross,winner.fee],
        [++sequence,offer.id+1n,gross(lot,PAR),gross(lot,PAR)/1000n]);
      assert.deepEqual(await stage(second,k+1n),second===alice ? a : b);
      assert.equal((await ticket(cy,offer.key)).status,FILLED);
      record(cy,offer.key,first,k+1n,side,PAR,winner.final_ns);
      await turn();
      const loser = await stage(second,k+1n);
      assert.deepEqual([loser.sequence,loser.order_id,loser.gross,loser.fee],
        [++sequence,offer.id+2n,0n,0n]);
      const released = first===alice ? winner : loser, terminal = first===bo ? winner : loser;
      assert.deepEqual([released.status,terminal.status],[18,first===bo ? 2 : 3]);
      const f = await ticket(bo,k+1n), taken = first===alice ? lot : 0n;
      assert.deepEqual([f.kind,f.status,f.filled,f.held,f.id],
        [FOK,first===bo ? FILLED : KILLED,lot-taken,0n,terminal.order_id]);
      await live(released,taken,OPEN,released.fee);
      await balances(alice,slot,reserve(side,2n*lot-taken));
      assert.equal(await call(alice,'cancel_stage',k+1n),0);
      saved.push(await live(released,taken,CANCELLED,released.fee));
      for (const who of owners) await balances(who);

      // The private request arrived first, but has no public time priority.
      // A later-priced better maker precedes the earlier equal-price maker.
      await advance();
      const key = k+10n;
      assert.equal(await call(alice,'stage_limit',asset,key,side,2n*lot,PAR,EPOCH,deadline()),0);
      const pending = await stage(alice,key);
      await advance();
      const equal = await order(bo,key+1n,side);
      const improved = await order(bo,key+2n,side,lot,better);
      await publish();
      await turn();
      const posted = await stage(alice,key);
      assert.deepEqual([posted.sequence,posted.status,posted.order_id,posted.gross,posted.fee],
        [++sequence,18,improved.id+1n,0n,0n]);
      assert.ok(pending.created_ns<equal.created_ns && equal.created_ns<=improved.created_ns &&
        improved.created_ns<posted.final_ns);
      const taker = await order(cy,key+3n,1-side,3n*lot,PAR,IOC);
      assert.equal(taker.status,FILLED);
      for (const [who,mkey,price] of [[bo,improved.key,better],[bo,equal.key,PAR],[alice,key,PAR]])
        record(who,mkey,cy,taker.key,1-side,price,taker.created_ns);
      const makerFee = gross(lot,PAR)/2000n;
      const partial = await live(posted,lot,OPEN,makerFee);
      await balances(alice,slot,reserve(side,lot));

      // Retain one newer order, then force compaction while the staged
      // remainder still rests. Neither cutoff may be treated as a slot.
      const newer = await order(alice,key+4n,side);
      const pad = Array.from({length:126},(_,i) => ({
        key:k+100n+BigInt(i),asset,side,amount:unit/10_000n,price:PAR,deadline_ns:0n,post_only:true}));
      for (let i=0;i<pad.length;i+=32) {
        const batch = pad.slice(i,i+32);
        assert.deepEqual([...await call(bo,'maker_batch',batch)],batch.map(() => 0));
      }
      const through = await head();
      assert.equal(through,newer.id+126n);
      await cancel(improved.id,0);
      assert.deepEqual(await call(alice,'stage_detail',key),partial);
      assert.deepEqual(await replace(newer.key,key),conflict);
      assert.deepEqual(await ticket(alice,newer.key),newer);
      await cancel(posted.order_id,1);
      await cancel(posted.order_id,0);
      saved.push(await live(posted,lot,CANCELLED,makerFee));
      assert.deepEqual(await ticket(alice,newer.key),newer);
      await balances(alice,slot,newer.held);
      assert.equal(await call(alice,'cancel',newer.key),0);
      assert.deepEqual({...await call(bo,'cancel_orders',asset,through)},{code:0,count:126});
      for (const who of owners) await balances(who);

      // A superior own quote closes without a fill. Only the external maker
      // gets the trade. A fresh replacement can close the staged remainder.
      await advance();
      const self = await order(alice,k+20n,1-side,lot,2n*PAR-better);
      const peer = await order(bo,k+21n,1-side);
      const source = k+22n, dest = k+23n;
      const terms = [asset,source,side,2n*lot,PAR,EPOCH,deadline()];
      assert.equal(await call(alice,'stage_limit',...terms),0);
      await publish();
      await turn();
      const matched = await stage(alice,source);
      assert.deepEqual([matched.status,matched.sequence,matched.gross,matched.fee],
        [18,++sequence,gross(lot,PAR),gross(lot,PAR)/1000n]);
      const removed = await ticket(alice,self.key);
      assert.deepEqual([removed.status,removed.filled,removed.fee,removed.held],[CANCELLED,0n,0n,0n]);
      assert.equal((await ticket(bo,peer.key)).status,FILLED);
      record(bo,peer.key,alice,source,side,PAR,matched.final_ns);
      const before = await live(matched,lot,OPEN,matched.fee);
      await balances(alice,slot,reserve(side,lot));
      assert.deepEqual(await replace(source,key),conflict);
      assert.deepEqual(await call(alice,'stage_detail',source),before);
      assert.deepEqual(await replace(source,dest),success);
      saved.push(await live(matched,lot,CANCELLED,matched.fee));
      const replacement = await ticket(alice,dest), rev = await revision();
      assert.equal(replacement.status,OPEN);
      assert.deepEqual(await replace(source,dest),success);
      assert.equal(await call(alice,'stage_limit',...terms),0);
      assert.equal(await call(alice,'stage_fok',...terms),10);
      assert.equal(await revision(),rev);
      assert.deepEqual(await ticket(alice,dest),replacement);
      assert.equal(await call(alice,'cancel',dest),0);
      for (const who of owners) await balances(who);
      const book = await call(cy,'book',asset);
      assert.deepEqual([book.bids,book.asks],[[],[]]);
      resultRows.push({symbol,side:side===BUY ? 'buy' : 'sell',first:first===alice ? 'limit' : 'fok',
        makerPriority:[improved.id,equal.id,posted.order_id].map(String),through:String(through)});
    }
    assert.equal(claims.get(cy)[asset],0n);
  }
  assert.equal((await admin('set_dispatch_paused',false)).paused,false);
  await pic.tick(8);
  const history = await call(alice,'stage_list',0n,32);
  assert.deepEqual([history.code,history.revision,history.next,history.rows],
    [0,await revision(),0n,saved.reverse()]);
  for (const who of owners) {
    const trades = await call(who,'my_fills',0n,200);
    assert.deepEqual(trades.map(({asset,fill:f}) =>
      [asset,f.id,f.key,f.side,f.maker,f.amount,f.price,f.gross,f.fee,f.at_ns]),prints.get(who));
    await balances(who);
  }
  for (const p of peers) {
    const protocol = p===usd ? fees : 0n;
    const total = owners.reduce((n,w) => n+claims.get(w)[p.asset],protocol);
    const r = await admin('reserves',p.asset);
    assert.deepEqual([r.valid,r.exact,r.actual,r.liabilities,r.fees,r.locked,r.unresolved],
      [true,true,total,total,protocol,0n,0]);
    assert.equal(await p.reserve(),total);
  }
  assert.deepEqual(await histories(),funded);
  const result = {journey:'T-01',directions:resultRows,stagedLimits:saved.length,
    stagedFok:Number(sequence)-saved.length,fills:Number(fills),feeAtoms:String(fees),
    unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
