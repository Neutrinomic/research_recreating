// Profile T-08 and T-09 partial paired swaps on one disposable local installation.
// Settle all ICRC funding and drain bootstrap timers before measuring a trade.
import assert from 'node:assert/strict';
import {alice, bo, cy, checkReceipt, installLedgers, nowNs} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {baseline, canisterId, pic} = ctx;
  const {client} = pic;
  const target = {canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64')};
  const pairedCalls = {}, instructions = {};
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
    const kind = method==='partial_swap' ? 'update' : 'query';
    assert.deepEqual(rows.map(r => [r.entry,r.sent,r.outcome]),
      [['canister_'+kind+' '+method,0,'reply']],label+' must complete without outgoing calls or follow-up work');
    await client.post('/update/clear_memory_access_trace',{
      ...target,expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    pairedCalls[label] = rows;
    instructions[label] = rows.reduce((total,row) => total+row.instructions,0);
    return result;
  }

  const [usd,btc,,icp] = await installLedgers(ctx,[cy]);
  const peers = [usd,icp,btc], owners = [alice,bo,cy];
  const histories = () => Promise.all(peers.map(p => p.blocks()));
  const price = 100n * 100_000_000n;
  assert.deepEqual(peers.map(p => p.decimals),[6,8,8]);
  for (const p of peers) {
    assert.equal(await admin('configure',p.asset,p.canisterId.toUint8Array()),0);
  }
  async function fund(from,p,amount) {
    const key = 900n+BigInt(p.asset);
    const block = await p.push(from,amount,key);
    await checkReceipt(p,block,{from,to:canisterId,amount,key,pull:false});
    assert.equal(await call(from,'claim_push',p.asset,amount,key,block),0);
    assert.equal(await p.balance(from),p.initial-amount-p.fee);
  }
  for (const from of owners) await fund(from,usd,10_000n);
  await fund(alice,icp,4001n);
  await fund(bo,btc,2000n);
  await fund(cy,btc,2500n);
  const blocks = await histories();

  // FIFO in each book. With these native scales each atom costs one quote
  // atom. Bo is fully filled on both sides. Cy keeps a funded tail on each.
  const maker = async (who,p,key,side,n) =>
    assert.equal(await call(who,'order',p.asset,key,side,n,price,0,0n),0);
  await maker(bo,icp,1n,0,2001n);
  await maker(cy,icp,2n,0,2000n);
  await maker(bo,btc,3n,1,2000n);
  await maker(cy,btc,4n,1,2500n);
  await pic.tick(8);
  const end = await nowNs(pic)+60_000_000_000n;
  const paid = [icp.asset,btc.asset,4001n,price,price,3994n,3994n,end];
  const killed = [...paid];
  killed[6] += 1n;
  // At the last bid, 1999 and 2000 gross both yield 1998 after fees.
  // At the last ask, 1994 costs 1995 and 1995 costs 1996. Thus a sale
  // of 4000 buys 3994 and leaves one source atom unspent. The higher
  // proportional floor fails by six in the exact cross product.
  const net = n => n - n/1000n, cost = n => n + n/1000n;
  const budget = net(2001n)+net(2000n);
  assert.equal(net(1999n),net(2000n));
  assert.equal(cost(2000n)+cost(1994n),budget);
  assert.ok(net(2001n)+net(1998n)<budget && cost(2000n)+cost(1995n)>budget);
  assert.equal(killed[6]*4000n-3994n*paid[2],6n);

  const swap = (label,key,[s,t,...terms]) =>
    measure(label,'partial_swap',s,t,key,key+1n,...terms);
  const head = async () => (await call(alice,'account_snapshot')).revision;
  const balances = async () => Promise.all(owners.map(async who => {
    const {assets} = await call(who,'wallet');
    return peers.flatMap(p => {
      const a = assets[p.asset];
      assert.equal(a.locked,0n);
      return [a.free,a.held];
    });
  }));
  function check(row,key,terms,reason) {
    const quoted = key===0n;
    assert.deepEqual([row.code,row.sell_key,row.buy_key,row.source,row.target,row.requested,
      row.floor,row.cap,row.absolute,row.full,row.deadline_ns],[0,key,quoted?0n:key+1n,...terms]);
    assert.deepEqual([row.status,row.reason,row.sold,row.received,row.sale_gross,row.sale_fee,
      row.buy_gross,row.buy_fee,row.residual],reason
        ? [5,reason,0n,0n,0n,0n,0n,0n,0n]
        : [2,0,4000n,3994n,4000n,3n,3994n,3n,0n]);
    assert.deepEqual([row.first_fill,row.last_sale,row.last_fill],quoted||reason ? [0n,0n,0n] : [1n,2n,4n]);
    assert.deepEqual([row.free_source,row.free_target,row.free_quote],quoted ? [4001n,0n,10_000n] : [0n,0n,0n]);
    const part = amount => ({amount,price,gross:amount,fee:amount/1000n});
    assert.deepEqual(row.sale_plan.map(fill => ({...fill})),quoted ? [part(2001n),part(1999n)] : []);
    assert.deepEqual(row.buy_plan.map(fill => ({...fill})),quoted ? [part(2000n),part(1994n)] : []);
  }

  const revision = await head(), initial = await balances();
  assert.deepEqual(initial,[
    [10_000n,0n,4001n,0n,0n,0n],
    [7996n,2004n,0n,0n,0n,2000n],
    [7998n,2002n,0n,0n,0n,2500n]]);
  check(await measure('quote','partial_quote',...paid),0n,paid,0);
  assert.equal(await head(),revision);
  assert.equal(await swap('killed',31n,killed),0);
  assert.equal(await head(),revision+1n);
  assert.deepEqual(await balances(),initial);
  for (const who of owners) assert.deepEqual(await call(who,'my_fills',0n,16),[]);

  // The earlier sale key commits second. A replay after the source has
  // been spent still returns the receipt without a new revision or fill.
  assert.equal(await swap('paid',11n,paid),0);
  const receipt = await measure('status','partial_status',11n);
  check(receipt,11n,paid,0);
  assert.equal(await head(),revision+2n);
  assert.equal(await swap('replay',11n,paid),0);
  const page = await measure('page','partial_page',0n,64);
  assert.deepEqual([...page.owner],[...alice.toUint8Array()]);
  assert.deepEqual([page.revision,page.more,page.items.length],[revision+2n,false,2]);
  assert.deepEqual(page.items[0],receipt);
  check(page.items[1],31n,killed,3);
  assert.deepEqual(await balances(),[
    [10_000n,0n,1n,0n,3994n,0n],
    [9997n,0n,2001n,0n,0n,0n],
    [9993n,2n,1999n,0n,0n,506n]]);

  const expected = [
    [[icp.asset,1n,11n,1,2001n,2n],[icp.asset,2n,11n,1,1999n,1n],
     [btc.asset,3n,12n,0,2000n,2n],[btc.asset,4n,12n,0,1994n,1n]],
    [[icp.asset,1n,1n,0,2001n,1n],[btc.asset,3n,3n,1,2000n,1n]],
    [[icp.asset,2n,2n,0,1999n,0n],[btc.asset,4n,4n,1,1994n,0n]],
  ];
  let fees = 0n;
  for (const [i,who] of owners.entries()) {
    const rows = await call(who,'my_fills',0n,16);
    assert.deepEqual(rows.map(({asset,fill:f}) => {
      assert.deepEqual([f.maker,f.price,f.gross,f.at_ns],[i!==0,price,f.amount,receipt.created_ns]);
      fees += f.fee;
      return [asset,f.id,f.key,f.side,f.amount,f.fee];
    }),expected[i]);
  }
  assert.equal(fees,8n);
  // These independent controller audits use ledger queries outside profiling.
  for (const [i,p] of peers.entries()) {
    const audit = await admin('reserves',p.asset);
    const custody = [30_000n,4001n,4500n][i];
    assert.deepEqual([audit.valid,audit.exact,audit.actual,audit.liabilities,audit.fees],
      [true,true,custody,custody,p===usd ? fees : 0n]);
    assert.equal(await p.reserve(),custody);
    const external = await Promise.all(owners.map(who=>p.balance(who)));
    assert.equal(await p.actor.icrc1_total_supply(),external.reduce((n,x)=>n+x,custody));
  }
  assert.deepEqual(await histories(),blocks);
  const result = {pairedCalls,instructions,fills:expected[0].length,feeAtoms:String(fees),
    sold:String(receipt.sold),received:String(receipt.received),unchangedLedgers:peers.length};
  console.log(JSON.stringify(result));
  return result;
}
