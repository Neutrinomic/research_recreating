// A fresh receiver, three local principals, no peers or routes. Use one query
// at the end of each window to verify tracing even if no replicated call ran.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join, isAbsolute} from 'node:path';
import {gzipSync} from 'node:zlib';
import {Principal} from '@icp-sdk/core/principal';

export const args = () => [null];

export async function seed({pic, canisterId, baseline, call}) {
  const {PROFILE_MODE: mode, PROFILE_DIR: dir, POCKET_IC_MEMORY_ACCESS_VIEWER_PORT} = process.env;
  const port = Number(POCKET_IC_MEMORY_ACCESS_VIEWER_PORT);
  assert.ok(['disabled','first','waiting','paused'].includes(mode));
  assert.ok(isAbsolute(dir) && Number.isInteger(port) && port > 0 && port < 65536);
  const api = 'http://127.0.0.1:' + port + '/api' + pic.client.instancePath + '/canisters/' + canisterId.toText();
  const viewer = async (path, data) => {
    const res = await fetch(api + path, {redirect:'error', ...(data ? {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)
    } : {})});
    assert.ok(res.ok, path + ' failed, HTTP ' + res.status);
    return res.json();
  };
  const save = (name, data) => writeFile(join(dir, name), data, {flag:'wx', mode:0o600});
  const fees = (method, ...args) => call(baseline, method, ...args);
  const labels = [11,12,13].map(x => Principal.selfAuthenticating(Uint8Array.of(x)).toUint8Array());
  const minute = async () => {
    await pic.advanceTime(60_001); // Milliseconds. Clear sub-ms installation and policy timing skew.
    await pic.tick(24);
  };
  const setPause = async paused => {
    const r = await fees('set_dispatch_paused', paused);
    assert.deepEqual([r.paused,r.pending_call_callbacks,r.pending_timer_callbacks],[paused,0n,0]);
  };
  assert.equal(await fees('configure', ...labels), true);
  await setPause(false);
  const {policy} = await fees('status');
  assert.equal(policy.automatic, false);
  if (mode !== 'disabled') assert.equal(await fees('set_policy', {...policy, automatic:true}), true);
  if (mode === 'waiting') await minute();
  if (mode === 'paused') await setPause(true);
  const prior = await fees('status');
  assert.equal(prior.last_check > 0n, mode === 'waiting');
  assert.equal(prior.policy.automatic, mode !== 'disabled');
  const before = await pic.getCyclesBalance(canisterId);
  let after;
  assert.equal((await viewer('/profile',{max_executions:16})).tracing, true);
  try {
    await minute();
    after = await pic.getCyclesBalance(canisterId);
    assert.equal(await fees('route_cursor'), 0);
  } finally {
    await viewer('/stop', {});
  }
  const summary = await viewer('/summary?top=16');
  await save('summary.json', JSON.stringify(summary));
  const trace = await pic.client.post('/read/get_memory_access_trace', {
    canister_id: Buffer.from(canisterId.toUint8Array()).toString('base64'),
  });
  await save('trace.json.gz', gzipSync(JSON.stringify(trace)));
  assert.equal(summary.truncated, false);
  assert.equal(trace.truncated, false);
  assert.equal(summary.executions, String(trace.executions.length));
  assert.equal(summary.canister_id, canisterId.toText());
  const status = await fees('status');
  assert.deepEqual([status.phase,status.count,status.completed], [0,0,0n]);
  assert.equal(status.policy.automatic, mode !== 'disabled');
  if (mode === 'first') assert.ok(status.last_check > prior.last_check);
  else assert.equal(status.last_check, prior.last_check);
  await setPause(true);
  assert.ok(Number.isSafeInteger(before) && Number.isSafeInteger(after));
  const result = {mode, canister:canisterId.toText(), wasm:baseline.wasmSha256,
    lastCheckBefore:String(prior.last_check), lastCheckAfter:String(status.last_check), before, after};
  await save('window.json', JSON.stringify(result));
  console.log('MINUTE', JSON.stringify(result));
}
