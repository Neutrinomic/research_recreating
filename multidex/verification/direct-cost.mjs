// Profile isolated D-21 reads and writes on one disposable local installation.
// Settle all ICRC funding and drain bootstrap timers before measuring a trade.
import assert from 'node:assert/strict';
import {alice, bo, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const {client} = pic;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const directCalls = {}, instructions = {};
  const call = (who,...input) => ctx.callAs(who,baseline,...input);
  const admin = (...input) => ctx.call(baseline,...input);
  async function measure(label,method,...input) {
    await client.post('/update/start_instruction_profiling',{...target,max_executions:8});
    let result;
    try {
      result = await call(alice,method,...input);
      // Include a global timer, self dispatch and callback if the update
      // scheduled them. Reading only the first row would miss that work.
      await pic.tick(3);
    } finally {
      await client.post('/update/stop_memory_access_tracing',target);
    }
    const trace = await client.post('/read/get_memory_access_trace',target);
    assert.deepEqual([trace.truncated,Number(trace.dropped_executions),
      Number(trace.dropped_instructions),trace.dropped_instructions_incomplete],[false,0,0,false]);
    assert.ok(trace.executions.length && trace.executions.length < 8);
    const rows = trace.executions.map(x => {
      const p = x.instruction_profile;
      assert.equal(x.module_hash,baseline.wasmSha256);
      assert.equal(x.attempt.status,'completed');
      assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
      assert.equal(p.ledger.unexplained_instructions,'0');
      assert.equal(p.ledger.reported_instructions,x.instructions);
      const n = Number(x.instructions);
      assert.ok(Number.isSafeInteger(n) && n > 0);
      const calls = api => Number(p.api_calls.find(c => c.api===api)?.calls ?? '0');
      const sent = calls('call_perform');
      assert.equal(calls('call_new'),sent);
      return {entry:x.function,instructions:n,sent,outcome:x.outcome};
    });
    const kind = method==='direct_swap' ? 'update' : 'query';
    assert.deepEqual(rows.map(r => [r.entry,r.sent,r.outcome]),
      [['canister_'+kind+' '+method,0,'reply']],label+' must complete without outgoing calls or follow-up work');
    await client.post('/update/clear_memory_access_trace',{
      ...target,expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    directCalls[label] = rows;
    instructions[label] = rows.reduce((total,row) => total+row.instructions,0);
    return result;
  }

  const [usd,,,icp] = await installLedgers(ctx);
  const peers = [usd,icp], P = 100_000_000n, half = icp.unit/2n;
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  for (const p of peers) {
    assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
    const amount = p===usd ? 100n*usd.unit : half;
    const key = 900n+BigInt(p.asset);
    for (const from of p===usd ? [alice,bo] : [bo]) {
      const block = await p.push(from,amount,key);
      await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
      assert.equal(await call(from,'claim_push',p.asset,amount,key,block),0);
    }
  }
  const blocks = await histories();
  // Worse ask first. With only 0.5 ICP available, part of the 60 ckUSDC
  // budget remains. Bo has also reserved quote for the reverse trade.
  const maker = (key,side,n,price) => call(bo,'order',icp.asset,key,side,n,price*P,0,0n);
  assert.equal(await maker(1n,1,half/2n,102n),0);
  assert.equal(await maker(2n,1,half/2n,100n),0);
  assert.equal(await maker(3n,0,half,99n),0);
  await pic.tick(8);
  const end = await nowNs(pic)+60_000_000_000n;
  const buy = [icp.asset,0,false,60_000_000n,102n*P,half,end];
  const sale = [icp.asset,1,true,half,99n*P,49_450_500n,end];
  const killed = [...sale];
  killed[5] += 1n; // The last quote atom exceeds the net proceeds.
  const swap = (label,key,[asset,side,exact,...terms]) =>
    measure(label,'direct_swap',asset,side,exact,key,...terms);
  const head = async () => (await call(alice,'account_snapshot')).revision;
  const balance = async who => {
    const {assets} = await call(who,'wallet');
    return peers.flatMap(p => {
      const a = assets[p.asset];
      return [a.free,a.held,a.locked];
    });
  };
  function check(row,key,terms,expected) {
    assert.deepEqual([row.code,row.key,row.asset,row.side,row.exact,row.input,row.limit,row.minimum,row.deadline_ns],
      [0,key,...terms]);
    assert.deepEqual([row.status,row.reason,row.base,row.gross,row.fee,row.spent,row.received,row.remaining,
      row.first_fill,row.last_fill],expected);
  }
  const revision = await head();
  const purchase = [2,0,half,50_500_000n,50_500n,50_550_500n,half,9_449_500n];
  check(await measure('quote','direct_quote',...buy),0n,buy,[...purchase,0n,0n]);
  assert.equal(await head(),revision);
  assert.equal(await swap('buy',11n,buy),0);
  const bought = await measure('status','direct_status',11n);
  check(bought,11n,buy,[...purchase,1n,2n]);
  const afterBuy = async () => {
    assert.deepEqual(await balance(alice),[49_449_500n,0n,0n,half,0n,0n]);
    assert.deepEqual(await balance(bo),[100_925_250n,49_549_500n,0n,0n,0n,0n]);
  };
  await afterBuy();
  assert.equal(await swap('killed',12n,killed),0);
  await afterBuy();
  assert.equal(await swap('sale',13n,sale),0);
  assert.equal(await head(),revision+3n);
  assert.equal(await swap('replay',11n,buy),0);
  const page = await measure('page','direct_page',0n,64);
  assert.deepEqual([page.revision,page.more,page.items.length],[revision+3n,false,3]);
  assert.deepEqual(page.items[0],bought);
  check(page.items[1],12n,killed,[5,2,0n,0n,0n,0n,0n,half,0n,0n]);
  check(page.items[2],13n,sale,[2,0,half,49_500_000n,49_500n,half,49_450_500n,0n,3n,3n]);
  assert.deepEqual(await balance(alice),[98_900_000n,0n,0n,0n,0n,0n]);
  assert.deepEqual(await balance(bo),[100_950_000n,0n,0n,half,0n,0n]);
  const {fills} = await call(bo,'book',icp.asset);
  assert.deepEqual(fills.map(f => [f.id,f.key,f.maker,f.price,f.fee]),[
    [1n,2n,true,100n*P,12_500n],[2n,1n,true,102n*P,12_750n],[3n,3n,true,99n*P,24_750n]]);
  // The controller calls below read ledger balances outside the profiles.
  for (const p of peers) {
    const audit = await admin('reserves',p.asset);
    const expected = p===usd ? 200_000_000n : half;
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,expected,expected,p===usd ? 150_000n : 0n]);
    assert.equal(await p.reserve(),expected);
  }
  assert.deepEqual(await histories(),blocks);
  const result = {directCalls,instructions,fills:fills.length,feeAtoms:'150000',unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
