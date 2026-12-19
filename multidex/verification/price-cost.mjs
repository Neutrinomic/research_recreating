// Cost of the independent reference-price service on a local PocketIC image.
// Include delayed timer work in each measurement. Observe the funded exchange
// before and after the price operations without profiling the ledger audits.
import assert from 'node:assert/strict';
import {alice, checkReceipt, identity, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];
const SECOND = 1_000_000_000n, P = 100_000_000n, TOP = 10n**23n-1n;
const markets = [1,2,3,4];
const publishers = Array.from({length:9},(_,i) => identity(40+i));
const slots = publishers.map(who => who.toUint8Array());
const asNumber = value => {
  const n = Number(value);
  assert.ok(Number.isSafeInteger(n) && n>=0);
  return n;
};
const pages = ranges => ranges.reduce((sum,[a,b]) => {
  assert.ok(asNumber(b)>=asNumber(a));
  return sum+asNumber(b)-asNumber(a);
},0);

function row(x,wasm) {
  const p = x.instruction_profile;
  assert.equal(x.module_hash,wasm);
  assert.equal(x.attempt.status,'completed');
  assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
  assert.equal(p.ledger.unexplained_instructions,'0');
  assert.equal(p.ledger.reported_instructions,x.instructions);
  const api = name => asNumber(p.api_calls.find(c => c.api===name)?.calls ?? '0');
  const sent = api('call_perform');
  assert.equal(api('call_new'),sent);
  const instructions = asNumber(x.instructions), pageInstructions = asNumber(x.page_access_instructions);
  assert.ok(instructions>0 && instructions>=pageInstructions);
  return {entry:x.function,instructions,sent,outcome:x.outcome,pageInstructions,
    heapPages:asNumber(x.wasm_memory_size),stablePages:asNumber(x.stable_memory_size),
    heapTouched:pages(x.accessed_pages),heapDirty:pages(x.dirty_pages),
    stableTouched:pages(x.stable_accessed_pages),stableDirty:pages(x.stable_dirty_pages)};
}

// Only the IC global timer may send, and only to its own timer executor.
// The first deadline can wake Reactor. Later starts reuse its existing alarm.
function verifyTrace(label,method,rows) {
  const path = rows.map(r => [r.entry,r.sent,r.outcome]);
  const ordinary = () => assert.deepEqual(path.shift(),['canister_'+method,0,'reply'],label);
  const timer = () => {
    assert.deepEqual(path.shift(),['canister_global_timer',1,'no_response'],label);
    assert.deepEqual(path.shift(),['canister_update <cdk-rsx internal> timer_executor',0,'reply'],label);
    const [entry,sent,outcome] = path.shift();
    assert.match(entry,/^callback /);
    assert.deepEqual([sent,outcome],[0,'no_response']);
  };
  if (label==='batch') timer();
  else {
    if (label==='stale' && path.length>1) timer();
    ordinary();
    if (['begin','epoch','batchOpen'].includes(label) && path[0]?.[0]==='canister_global_timer') timer();
    if (label==='batchOpen') for (let n=1;n<8;n++) ordinary();
  }
  assert.deepEqual(path,[],label+' unexpected extra executions');
}

export async function seed(ctx) {
  const {baseline,canisterId,pic} = ctx;
  const {client} = pic;
  const target = {canister_id:Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const priceCalls = {}, instructions = {};
  async function measure(label,method,action) {
    const limit = 16;
    await client.post('/update/start_instruction_profiling',{...target,max_executions:limit});
    let result;
    try {
      result = await action();
      await pic.tick(4);
    } finally {
      await client.post('/update/stop_memory_access_tracing',target);
    }
    const trace = await client.post('/read/get_memory_access_trace',target);
    assert.deepEqual([trace.truncated,asNumber(trace.dropped_executions),asNumber(trace.dropped_instructions),
      trace.dropped_instructions_incomplete,asNumber(trace.wasm_page_size)],[false,0,0,false,65536]);
    assert.ok(trace.executions.length && trace.executions.length<limit);
    const rows = trace.executions.map(x=>row(x,baseline.wasmSha256));
    verifyTrace(label,method,rows);
    await client.post('/update/clear_memory_access_trace',{
      ...target,expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    priceCalls[label] = rows;
    instructions[label] = rows.reduce((total,x) => total+x.instructions,0);
    return result;
  }

  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const read = (...input) => call(alice,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  const [usd,,,icp] = await installLedgers(ctx);
  const peers = [usd,icp];
  for (const p of peers) {
    assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
    const key = 900n+BigInt(p.asset), amount = p===usd ? 25n*usd.unit : icp.unit;
    const block = await p.push(alice,amount,key);
    await checkReceipt(p,block,{from:alice,to:canisterId,amount,key,pull:false});
    assert.equal(await read('claim_push',p.asset,amount,key,block),0);
  }
  // An unmatched, nonexpiring bid and an unrelated unpaid withdrawal must
  // remain protected through publication, timeouts and epoch rotation.
  assert.equal(await read('order',icp.asset,11n,0,icp.unit,10n*P,0,0n),0);
  assert.equal(await read('prepare_withdraw',icp.asset,icp.unit/4n-icp.fee,12n,
    await nowNs(pic)+600n*SECOND),0);
  await pic.tick(8);
  const custody = async () => {
    const {revision,wallet,markets,retired} = await read('account_snapshot');
    const {now,...balances} = wallet.wallet;
    assert.deepEqual(peers.map(({asset}) => {
      const a = balances.assets[asset];
      return [a.free,a.held,a.locked];
    }),[[14_990_000n,10_010_000n,0n],[75_000_000n,0n,25_000_000n]]);
    const payment = await read('transfer_status',12n);
    assert.equal(payment.status,1);
    return {revision,balances,frozen:wallet.frozen,markets,retired,payment};
  };
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const initial = await custody(), blocks = await histories();
  const configure = epoch => admin('configure_prices',epoch,slots);
  const begin = (asset,epoch,id) => admin('begin_prices',asset,epoch,id);
  const report = (asset,epoch,id,slot,price) =>
    call(publishers[slot],'report_price',asset,epoch,id,slot,price);
  const sample = (...input) => read('price_sample',...input);
  const mark = asset => read('market_mark',asset);
  const measured = (name,...input) => measure(name,'update report_price',()=>report(...input));
  // Funding and withdrawal preparation can leave a delayed maintenance
  // alarm. Advance past it before measuring price timers. The 600s payment
  // deadline remains later than the last observation in this fixture.
  const start = (Math.floor(await pic.getTime()/1000)+182)*1000;
  const at = ms => pic.setTime(start+ms);
  await at(0);
  await pic.tick(8);
  assert.equal(await configure(1n),0);
  await pic.tick(4);
  const k = icp.asset, value = 100n*P;
  assert.equal(await measure('begin','update begin_prices',()=>begin(k,1n,1n)),0);
  assert.equal(await measure('anchor','update report_anchor',()=>
    call(publishers[8],'report_anchor',k,1n,1n,value,8,0n)),0);
  // Discard the first reply. A repeated report cannot restamp the source.
  await measured('report',k,1n,1n,0,value);
  const original = await sample(k,1n,1n);
  assert.deepEqual([original.code,original.mask,original.reason,original.prices[0]],[0,1,0,value]);
  await at(500);
  assert.equal(await measured('replay',k,1n,1n,0,value),0);
  assert.deepEqual(await sample(k,1n,1n),original);
  for (const slot of [1,2,3]) assert.equal(await report(k,1n,1n,slot,value),0);
  assert.equal(await measured('quorum',k,1n,1n,4,value),0);
  const sealed = await sample(k,1n,1n);
  assert.deepEqual([sealed.reason,sealed.outcome,sealed.decision_mask,sealed.observed_ns],
    [1,1,31,original.arrivals[0]]);
  await at(1000);
  assert.equal(await measured('late',k,1n,1n,5,TOP),0);
  const diagnostic = await measure('sample','query price_sample',()=>sample(k,1n,1n));
  assert.deepEqual([diagnostic.mask,diagnostic.decision_mask,diagnostic.prices[5],diagnostic.sealed,
    diagnostic.closed_ns],[63,31,TOP,sealed.sealed,sealed.closed_ns]);
  const publication = await measure('mark','query market_mark',()=>mark(k));
  assert.deepEqual([publication.code,publication.price,publication.source,publication.anchor,
    publication.accepted,publication.applied_ns],[0,value,1,value,1n,sealed.closed_ns]);
  assert.equal(await measure('finish','update finish_prices',()=>read('finish_prices',k,1n,1n)),0);

  // The maximum wire value is invalid. The largest legal price needs exact
  // products well above u128 for the variance gate. Two equal clusters of
  // four leave all eight eligible at reply eight, with poor dispersion.
  assert.equal(await begin(1,1n,1n),0);
  await pic.tick(4);
  assert.equal(await measured('invalid',1,1n,1n,0,(1n<<128n)-1n),5);
  assert.equal((await sample(1,1n,1n)).mask,0);
  const low = TOP-10n**22n;
  for (let j=0;j<7;j++) assert.equal(await report(1,1n,1n,j,j%2 ? TOP : low),0);
  assert.equal((await sample(1,1n,1n)).reason,0);
  assert.equal(await measured('wide',1,1n,1n,7,TOP),0);
  const wide = await sample(1,1n,1n);
  assert.deepEqual([wide.reason,wide.outcome,wide.decision_mask,wide.sealed.survivors,
    wide.sealed.quality,wide.sealed.price],[2,4,255,8,false,(TOP+low)/2n]);
  assert.deepEqual([wide.sealed.dispersion_bps,wide.sealed.gap_bps],[562n,0n]);

  // Observe both cohorts on a single late tick, still inside the abandon
  // bound. Weak samples force recomputation on eight separate timeout paths.
  await at(11_000);
  await pic.tick(8);
  assert.equal(await configure(2n),0);
  await pic.tick(4);
  await measure('batchOpen','update begin_prices',async () => {
    for (const round of [1n,2n]) {
      await at(round===1n ? 12_000 : 14_000);
      for (const asset of markets) {
        assert.equal(await begin(asset,2n,round),0);
        await pic.tick(3);
      }
    }
  });
  const prices = [90n,95n,98n,92n,91n,97n,96n].map(n=>n*10n**21n-1n);
  for (const asset of markets) {
    assert.deepEqual([...(await mark(asset)).active],[1n,2n]);
    for (const id of [1n,2n]) {
      for (const [j,price] of prices.entries()) assert.equal(await report(asset,2n,id,j,price),0);
      const open = await sample(asset,2n,id);
      assert.deepEqual([open.mask,open.reason,open.current.quality],[127,0,false]);
    }
  }
  await pic.tick(4);
  await measure('batch',null,async () => {
    await at(23_000);
    await pic.tick(8);
  });
  let batchRounds = 0;
  for (const asset of markets) {
    const price = await mark(asset);
    assert.deepEqual([[...price.active],price.accepted,price.price],[[],0n,0n]);
    for (const id of [1n,2n]) {
      const result = await sample(asset,2n,id);
      assert.deepEqual([result.code,result.reason,result.outcome,result.decision_mask,
        result.sealed.survivors,result.sealed.quality],[0,3,4,127,7,false]);
      assert.deepEqual([result.sealed.price,result.sealed.dispersion_bps,result.sealed.gap_bps],
        [95n*10n**21n-1n,329n,604n]);
      const age = result.closed_ns-result.dispatch_ns;
      assert.ok(age>=8n*SECOND && age<16n*SECOND);
      batchRounds++;
    }
  }

  // Reset with live work. At most one stale timer may recheck the empty
  // queue. The final idle interval cannot dispatch periodic maintenance.
  assert.equal(await begin(k,2n,3n),0);
  await pic.tick(4);
  assert.equal(await measure('epoch','update configure_prices',()=>configure(3n)),0);
  assert.equal(await measured('oldEpoch',k,2n,3n,0,value),10);
  async function after(label,ms) {
    const result = await measure(label,'query market_mark',async () => {
      await at(ms);
      await pic.tick(8);
      return mark(k);
    });
    assert.deepEqual([result.code,result.epoch,result.latest,[...result.active],result.accepted,
      result.price,result.anchor],[0,3n,0n,[],0n,0n,0n]);
  }
  await after('stale',33_000);
  await after('idle',180_000);
  assert.deepEqual(await custody(),initial);
  for (const p of peers) {
    const audit = await admin('reserves',p.asset);
    const expected = p===usd ? 25n*usd.unit : icp.unit;
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees,audit.locked],
      [true,true,expected,expected,0n,p===usd ? 0n : 25_000_000n]);
    assert.equal(await p.reserve(),expected);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {priceCalls,instructions,pageBytes:65536,batchRounds,batchMarkets:markets.length,
    unchangedLedgers:peers.length,unchangedCustody:true};
  console.log(JSON.stringify(result));
  return result;
}
