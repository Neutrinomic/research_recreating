// Measure one installed application on its own local PocketIC instance.
// Retain execution totals only. Display names and the draws stay private.
import assert from 'node:assert/strict';
import {alice} from '../exchange/test/ledgers.mjs';

export const args = () => [null];

export async function seed(ctx) {
  const {client} = ctx.pic;
  const target = {canister_id: Buffer.from(ctx.canisterId.toUint8Array()).toString('base64')};
  const traces = {};
  async function measure(label, expected, method, ...args) {
    await client.post('/update/start_instruction_profiling', {...target, max_executions: 8});
    let card;
    try {
      if (method) card = await ctx.callAs(alice, ctx.baseline, method, ...args);
      await ctx.pic.tick(3);
    } finally {
      await client.post('/update/stop_memory_access_tracing', target);
    }
    if (method) assert.equal(card.code, expected);
    const trace = await client.post('/read/get_memory_access_trace', target);
    assert.deepEqual([trace.truncated, Number(trace.dropped_executions),
      Number(trace.dropped_instructions),trace.dropped_instructions_incomplete], [false,0,0,false]);
    if (label === 'idle') {
      assert.deepEqual(trace.executions, []);
      traces.idle = [];
      return;
    }
    assert.ok(trace.executions.length && trace.executions.length < 8);
    const rows = trace.executions.map(x => {
      const p = x.instruction_profile;
      assert.equal(x.module_hash,ctx.baseline.wasmSha256);
      assert.equal(x.attempt.status,'completed');
      assert.ok(p.ledger.reconciled && !x.detail_truncated && !p.page_details_truncated);
      assert.equal(p.ledger.unexplained_instructions,'0');
      assert.equal(p.ledger.reported_instructions,x.instructions);
      const n = Number(x.instructions);
      assert.ok(Number.isSafeInteger(n) && n > 0);
      const calls = api => Number(p.api_calls.find(c => c.api === api)?.calls ?? '0');
      const sent = calls('call_perform');
      assert.equal(calls('call_new'),sent);
      return {entry:x.function,instructions:n,sent,outcome:x.outcome};
    });
    const kind = method === 'my_profile' ? 'query' : 'update';
    if (method) assert.equal(rows[0].entry,'canister_'+kind+' '+method);
    if (label === 'startup') {
      assert.deepEqual(rows.map(x=>x.sent),[1,0,0]);
      assert.deepEqual(rows.map(x=>x.outcome),['no_response','reply','no_response']);
      assert.equal(rows[0].entry,'canister_global_timer');
      assert.equal(rows[1].entry,'canister_update <cdk-rsx internal> timer_executor');
      assert.match(rows[2].entry,/^callback /);
    } else if(label==='create') {
      assert.deepEqual(rows.map(x=>x.sent),[1,0,1,0,0]);
      assert.deepEqual(rows.map(x=>x.outcome),['no_response','reply','no_response','reply','no_response']);
      assert.match(rows[1].entry,/^callback /);
      assert.equal(rows[2].entry,'canister_global_timer');
      assert.equal(rows[3].entry,'canister_update <cdk-rsx internal> timer_executor');
      assert.match(rows[4].entry,/^callback /);
    } else {
      assert.equal(rows.length,1,label+' should use one execution');
      assert.equal(rows[0].sent,0,label+' should make zero calls');
      assert.equal(rows[0].outcome,'reply');
    }
    // Stopping the profiler leaves previous executions in its export buffer.
    // Clear exactly this generation before the next request.
    await client.post('/update/clear_memory_access_trace', {
      ...target, expected_server_generation:trace.server_generation,
      expected_trace_generation:trace.trace_generation,
      expected_last_sequence_number:trace.executions.at(-1).sequence_number,
      expected_last_runtime_cost_sequence_number:trace.last_runtime_cost_sequence_number,
    });
    traces[label] = rows;
    return card;
  }
  // Charge the initial scheduler dispatch to installation. Assert that it
  // becomes quiet before measuring the same ten customer actions as before.
  await measure('startup');
  await measure('idle');
  const created = await measure('create',0,'open_profile','ICP',['ICP']);
  const reopened = await measure('open',0,'open_profile','ckETH',['ckETH']);
  assert.deepEqual(created,reopened);
  const updated = await measure('save',0,'save_preferences',created.revision,'ckETH',['ckETH','ICP']);
  assert.deepEqual(updated.recent,['ckETH','ICP']);
  assert.ok(updated.revision > created.revision);
  let current = updated;
  for (let change = 1; change <= 5; change++) {
    const next = await measure('change'+change,0,'regenerate_name',current.revision);
    assert.equal(next.changes,change);
    assert.notEqual(current.username,next.username);
    current = next;
  }
  const refused = await measure('refused',13,'regenerate_name',current.revision);
  assert.deepEqual({...refused},{...current,code:13});
  assert.deepEqual(await measure('read',0,'my_profile'),current);
  const wallet = await ctx.callAs(alice,ctx.baseline,'wallet');
  assert.equal(wallet.member,false);
  assert.ok(wallet.assets.every(r=>r.free===0n && r.locked===0n && r.held===0n));
  const {startup, idle, ...profileCalls} = traces;
  console.log(JSON.stringify({startup,idle,profileCalls}));
}
