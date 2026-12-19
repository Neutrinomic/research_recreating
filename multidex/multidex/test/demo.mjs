// Disposable local demo only. All three identities and the operator are
// intentionally selectable by anyone using this instance. Never proxy a live IC.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, writeFileSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';

const actors = new Map(['Alice', 'Bo', 'Cy'].map((name, i) =>
  [name, {principal: Principal.selfAuthenticating(Uint8Array.of(i + 2)), identity: BigInt(i + 1)}]));

const errors = {
  0: 'Accepted.', 1: 'Sign in first.', 2: 'Wrong mode or round. Refresh.',
  3: 'That action is unavailable in this phase.', 4: 'Join or claim funds first.',
  5: 'Check the quantity, price and limits.', 6: 'Not enough available balance.',
  7: 'Capacity reached.', 8: 'Request not found.', 9: 'Still locked. Wait before trying again.',
  10: 'Request ID already used with different details.', 11: 'Only cash can leave ranked play.',
  12: 'Play allowance exceeded.', 13: 'Already processed or closed.', 14: 'Not eligible.',
  15: 'At least one participant must join.', 16: 'Already filled.',
  17: 'Check the valuation and minimum amounts.', 250: 'Busy. Check status.', 251: 'Write failed. Check status.',
};
const result = (code, handle = 0n, message = errors[code]) => ({code, handle, message});
class BadRequest extends Error {}
function check(ok) {
  if (!ok) throw new BadRequest();
}
function u64(raw) {
  check(typeof raw === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(raw));
  const n = BigInt(raw);
  check(n <= 0xffff_ffff_ffff_ffffn);
  return n;
}
const integer = (low, high) => n => {
  check(Number.isSafeInteger(n) && n >= low && n <= high);
  return n;
};
const bit = integer(0, 1);
const seconds = integer(1, 86400);
const asset = integer(0, 4);
const pool = integer(1, 32);
const limit = integer(1, 64);
function boolean(value) {
  check(typeof value === 'boolean');
  return value;
}

// The route table also establishes the principal for each endpoint. Clients
// cannot supply arbitrary Wire methods, principal bytes or a PocketIC address.
const queries = new Map([
  ['state', [bit]], ['previous_standings', []], ['clock_ns', []],
  ['my_activity', [u64, limit]], ['venue_health', [bit]], ['spot_trades', [bit, u64, u64, limit]],
  ['funding_status', []],
  ['quote_lp', [u64, u64, u64]], ['lp_state', []],
  ['quote_swap', [asset, asset, u64]], ['swap_state', []],
  ['insurance_state', [u64, u64]],
  ['margin_state', []], ['margin_preview', [pool, bit, u64, u64, u64]],
  ['oracle_state', []], ['oracle_fetch', [u64, u64]],
]);
const players = new Map([
  ['claim_open', []], ['deposit', [bit, u64, u64]],
  ['withdraw', [bit, u64, bit, u64, u64]], ['join_round', [u64]],
  ['place', [bit, u64, u64, bit, u64, u64]], ['cancel', [bit, u64, u64]],
  ['place_until', [bit, u64, u64, bit, u64, u64, u64]],
  ['place_immediate', [bit, u64, u64, bit, u64, u64, u64, boolean]],
  ['place_post_only', [bit, u64, u64, bit, u64, u64, u64]],
  ['request_verification', [u64]], ['cancel_verification', [u64]],
  ['simulate_deposit', [asset, u64, u64]], ['confirm_deposits', [u64]], ['claim_deposit', [asset, u64]],
  ['withdraw_asset', [integer(2, 4), u64, u64]],
  ['deposit_lp', [u64, u64, u64, u64]], ['withdraw_lp', [u64, u64, u64]], ['cancel_lp', [u64]],
  ['prepare_swap', [asset, asset, u64, u64, boolean, u64]],
  ['confirm_swap', [u64, u64, integer(1, 25), u64]], ['cancel_swap', [u64]],
  ['stake_insurance', [u64, u64, boolean, u64]], ['unstake_insurance', [u64, u64, u64]],
  ['unstake_insurance_waive_arrears', [u64, u64, u64]],
  ['margin_create', [u64]], ['margin_fund', [pool, u64, u64]],
  ['margin_withdraw', [pool, u64, u64]], ['margin_repay', [pool, bit, u64, u64]],
  ['margin_open', [pool, bit, u64, u64, u64, u64]], ['margin_close', [pool, u64, u64, u64]],
  ['margin_cancel', [pool, u64, u64]],
]);
const operators = new Map([
  ['start_round', [u64, seconds]], ['tick_market', [bit, u64, u64]],
  ['finalize', [u64, u64]], ['next_round', [u64]], ['advance', [seconds]],
  ['attest_simulated', [u64]], ['set_swap_mark', [integer(2, 4), u64]],
  ['oracle_begin', [u64, u64]], ['oracle_report', [u64, u64, integer(0, 7), u64]],
  ['oracle_sweep', [u64, u64]], ['oracle_anchor', [u64, u64, u64, u64]], ['oracle_roll', [u64]],
]);

export function gateway({pic, sender, baseline, callAs}) {
  const call = (who, method, ...args) => callAs(who, baseline, method, ...args);
  async function claim(who) {
    if ((await call(who, 'state', 0)).member) return result(13);
    const id = await call(who, 'claim_open');
    if (!id) return result(7);
    for (let tick = 0; tick < 24; ++tick) {
      await pic.tick();
      const status = await call(who, 'claim_status', id);
      if (status === 2 && (await call(who, 'state', 0)).member) return result(0, id);
      if (status === 3) return result(251, id, 'Claim blocked. Check the wallet.');
      if (status === 4) return result(13, id);
    }
    return result(250, id, 'Claim still unconfirmed. Refresh the wallet.');
  }
  async function invoke(request) {
    check(request && actors.has(request.user));
    const {user, method, args} = request;
    const schema = queries.get(method) ?? players.get(method) ?? operators.get(method);
    check(schema && Array.isArray(args) && schema.length === args.length);
    const params = schema.map((parse, i) => parse(args[i]));
    const {principal, identity} = actors.get(user);
    if (method === 'clock_ns') return BigInt(Math.trunc(await pic.getTime())) * 1_000_000n;
    if (queries.has(method)) return call(principal, method, ...params);
    const caller = operators.has(method) ? sender : principal;
    if (method === 'attest_simulated') {
      // The controller verifies the consent ticket. Only synthetic identifiers
      // assigned at startup can reach the simulated attestation endpoint.
      const owner = await call(sender, 'verification_owner', params[0]);
      if (!(owner instanceof Uint8Array) || !Buffer.from(owner).equals(principal.toUint8Array())) {
        return result(14, 0n, 'The verification ticket does not match this player.');
      }
      params.push(identity);
    }
    if (method === 'claim_open') return claim(caller);
    if (method === 'advance' || method === 'tick_market') {
      await pic.advanceTime(method === 'advance' ? params[0] * 1000 : 1000);
      await pic.tick();
      if (method === 'advance') return result(0);
    }
    return result(await call(caller, method, ...params));
  }
  // Serialize updates and queries across all tabs. Use a single clock driver.
  let tail = Promise.resolve();
  return request => {
    const next = tail.then(() => invoke(request));
    tail = next.catch(() => {});
    return next;
  };
}

const files = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/portfolio.html', ['portfolio.html', 'text/html']],
  ['/portfolio.js', ['portfolio.js', 'text/javascript']],
  ['/portfolio.css', ['portfolio.css', 'text/css']],
  ['/activity.html', ['activity.html', 'text/html']],
  ['/activity.js', ['activity.js', 'text/javascript']],
]);

async function parseRequest(req, query) {
  check(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 4096);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'), (_, value, context) => {
      // Check the JSON token too. A fraction can round to an integer in JS.
      if (typeof value === 'number') check(/^[0-9]+$/.test(context.source));
      return value;
    });
  }
  catch { throw new BadRequest(); }
  check(query ? queries.has(body?.method) : players.has(body?.method) || operators.has(body?.method));
  check(Object.keys(body).length === 3 && actors.has(body.user) && Array.isArray(body.args));
  return body;
}

export function handler(invoke) {
  const session = randomUUID();
  return async (req, res) => {
    const {host, origin} = new URL('http://127.0.0.1:' + req.socket.localPort);
    res.setHeader('X-Demo-Session', session);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      check(req.headers.host === host && (!req.headers.origin || req.headers.origin === origin));
      check(!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']));
      const url = new URL(req.url, origin);
      check(url.origin === origin);
      if (req.headers['x-demo-session'] !== undefined && req.headers['x-demo-session'] !== session) {
        res.statusCode = 409;
        return res.end('{"message":"This demo restarted. Refresh before submitting new actions."}');
      }
      const file = files.get(url.pathname);
      if (req.method === 'GET' && file) {
        const bytes = await readFile(new URL('../../client/' + file[0], import.meta.url));
        res.setHeader('Content-Type', file[1] + '; charset=utf-8');
        return res.end(bytes);
      }
      let request;
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const user = url.searchParams.get('user');
        const mode = url.searchParams.get('mode');
        check(url.searchParams.size === 2 && (mode === '0' || mode === '1') && actors.has(user));
        request = {user, method: 'state', args: [Number(mode)]};
      } else if (req.method === 'POST' && ['/api/action', '/api/query'].includes(url.pathname)) {
        request = await parseRequest(req, url.pathname === '/api/query');
      } else {
        res.statusCode = 404;
        return res.end('{"message":"Unknown route."}');
      }
      const response = await invoke(request);
      res.end(JSON.stringify(response, (_, n) => typeof n === 'bigint' ? String(n) : n));
    } catch (error) {
      const bad = error instanceof BadRequest;
      if (!bad) console.error(error);
      res.statusCode = bad ? 400 : 503;
      res.end(JSON.stringify({message: bad ? 'Invalid demo request.' :
        'Exchange unavailable. An action may have committed. Check status before trying again.'}));
    }
  };
}

// The pinned CLI verifies the artifact, installs it with the unit constructor,
// and supplies generated Wire codecs and a single-submission PocketIC driver.
export async function seed(context) {
  const launcher = Number(process.env.MDX_DEMO_LAUNCHER);
  if (!Number.isSafeInteger(launcher) || launcher <= 0) throw new Error('Launch with node test/demo.mjs');
  const server = createServer(handler(gateway(context)));
  server.listen(Number(process.env.MDX_DEMO_PORT), '127.0.0.1');
  await once(server, 'listening');
  console.log('Disposable MULTI/DEX demo at http://127.0.0.1:' + server.address().port);
  console.log('Local simulation only. Ctrl+C discards all balances and orders.');
  const closed = once(server, 'close');
  const watcher = setInterval(() => {
    if (!server.listening) return;
    if (existsSync(process.env.MDX_DEMO_STOP) || process.ppid === 1) return server.close();
    // Signal 0 checks liveness without sending a signal. A lost wrapper
    // should never leave a detached exchange running on the user's machine.
    try { process.kill(launcher, 0); } catch { server.close(); }
  }, 250);
  try { await closed; } finally { clearInterval(watcher); }
}

async function main() {
  const {values} = parseArgs({options: {
    port: {type: 'string', default: '4173'},
    artifact: {type: 'string', default: join(import.meta.dirname, '../artifacts/multidex.manifest.json')},
  }});
  if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535) throw new Error('Invalid --port');
  if (!process.env.POCKET_IC_BIN) throw new Error('Set POCKET_IC_BIN to your PocketIC executable.');
  const scratch = await mkdtemp(join(tmpdir(), 'mdx-demo-'));
  const stop = join(scratch, 'stop');
  // Give the SDK time to dispose of PocketIC and delete its own scratch state.
  const quit = () => writeFileSync(stop, '');
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  try {
    const child = spawn('cdk-rsx', [
      'test', '--artifact', resolve(values.artifact), '--scenario', import.meta.filename,
      '--output', join(scratch, 'run.json'),
    ], {
      stdio: 'inherit', detached: true,
      env: {...process.env, MDX_DEMO_PORT: values.port, MDX_DEMO_STOP: stop,
        MDX_DEMO_LAUNCHER: String(process.pid)},
    });
    const [code] = await once(child, 'close');
    process.exitCode = code ?? 1;
  } finally {
    process.off('SIGINT', quit);
    process.off('SIGTERM', quit);
    await rm(scratch, {recursive: true, force: true});
  }
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await main();
