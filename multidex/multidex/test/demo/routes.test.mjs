// Exercise the HTTP boundary without binding a socket. The separate RSX
// rehearsal runs the actual canister and checks the trading rules.
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import test from 'node:test';
import {gateway, handler} from '../demo.mjs';

const controller = Symbol('controller');
const max = '18446744073709551615';
const action = (method, args, user = 'Alice') => ({method, args, user});

function fixture(reply = () => 0) {
  const calls = [];
  const baseline = {};
  const route = handler(gateway({
    baseline, sender: controller,
    pic: {
      async getTime() { return 1700000000123.75; },
      async advanceTime(ms) { calls.push(['advance', ms]); },
      async tick() { calls.push(['tick']); },
    },
    async callAs(who, image, method, ...args) {
      assert.equal(image, baseline);
      calls.push([method, who, ...args]);
      return reply(method, ...args);
    },
  }));
  async function request(url, body, headers = {}) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const req = Readable.from(raw == null ? [] : [Buffer.from(raw)]);
    Object.assign(req, {
      url, method: body === undefined ? 'GET' : 'POST', socket: {localPort: 4173},
      headers: {host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173',
        'content-type': 'application/json', ...headers},
    });
    const res = {
      statusCode: 200, headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      end(value) { this.body = Buffer.isBuffer(value) ? value : JSON.parse(value); },
    };
    await route(req, res);
    return res;
  }
  return {
    calls, request,
    post: (body, headers) => request('/api/action', body, headers),
    query: (body, headers) => request('/api/query', body, headers),
  };
}

test('decimal Wire values retain precision and principals are selected by route', async () => {
  const {request, post, calls} = fixture(method => method === 'state'
    ? {cash: BigInt(max), standings: [{score: -9010000000000001n}]} : 0);
  const actors = new Set();
  for (const user of ['Alice', 'Bo', 'Cy']) {
    const {body} = await request('/api/state?mode=0&user=' + user);
    assert.deepEqual(body, {cash: max, standings: [{score: '-9010000000000001'}]});
    const actor = calls.at(-1)[1];
    actors.add(actor.toText());
    await post(action('place', [0, '0', max, 1, '10', '21'], user));
    assert.deepEqual(calls.at(-1), ['place', actor, 0, 0n, BigInt(max), 1, 10n, 21n]);
  }
  assert.equal(actors.size, 3);
  await post(action('start_round', ['1', 60]));
  await post(action('advance', [3]));
  await post(action('tick_market', [1, '1', '123']));
  assert.deepEqual(calls.slice(-6), [
    ['start_round', controller, 1n, 60], ['advance', 3000], ['tick'],
    ['advance', 1000], ['tick'], ['tick_market', controller, 1, 1n, 123n],
  ]);
});

test('invalid inputs never call the canister or move the clock', async () => {
  const {request, post, calls} = fixture();
  for (const body of [
    ...[1.1, 0, -1, 86401, '3'].map(n => action('advance', [n])),
    ...[7, '01', '-1', '+1', '1e3', '1.1', '18446744073709551616']
      .map(n => action('tick_market', [0, '0', n])),
    action('tick_market', [2, '0', '1']), action('next_round', []),
    action('join_round', ['1'], 'controller'), action('state', [1]),
    action('claim_status', ['1']), action('toString', []), '{', ' '.repeat(4097),
    '{"user":"Bo","method":"advance","args":[1.0000000000000000001]}',
  ]) assert.equal((await post(body)).statusCode, 400);
  for (const headers of [{origin: 'null'}, {host: 'localhost:4173'},
    {'sec-fetch-site': 'cross-site'}, {'content-type': 'text/plain'}]) {
    assert.equal((await post(action('claim_open', []), headers)).statusCode, 400);
  }
  assert.equal((await request('/api/state?user=Alice&mode=0&mode=1')).statusCode, 400);
  assert.equal((await request('http://other.invalid/api/state?user=Alice&mode=0')).statusCode, 400);
  assert.equal((await request('/test/demo.mjs')).statusCode, 404);
  assert.deepEqual(calls, []);
  assert.equal((await post(action('join_round', ['1']))).body.code, 0);
});

test('concurrent grants serialize, confirm membership, and never retry a known grant', async () => {
  let polls = 0;
  const {post, calls} = fixture((method, arg) => {
    if (method === 'state') return {member: polls >= 2};
    if (method === 'claim_open') return 42n;
    assert.equal(method, 'claim_status');
    assert.equal(arg, 42n);
    return ++polls === 1 ? 1 : 2;
  });
  const claim = () => post(action('claim_open', []));
  const [first, second] = await Promise.all([claim(), claim()]);
  assert.equal(first.body.code, 0);
  assert.equal(first.body.handle, '42');
  assert.equal(second.body.code, 13);
  assert.deepEqual(calls.map(([name]) => name), [
    'state', 'claim_open', 'tick', 'claim_status', 'tick', 'claim_status', 'state', 'state',
  ]);
});

test('a completed receipt alone is insufficient to confirm funding', async () => {
  const {post, calls} = fixture(method => {
    if (method === 'state') return {member: false};
    return method === 'claim_open' ? 77n : 2;
  });
  const {body} = await post(action('claim_open', []));
  assert.equal(body.code, 250);
  assert.equal(body.handle, '77');
  assert.equal(calls.filter(([name]) => name === 'tick').length, 24);
});

test('only allowlisted queries and matching demo sessions can be used', async () => {
  const {query, post, calls} = fixture(() => [{player: 1, score: -3n}]);
  const clock = await query(action('clock_ns', []));
  assert.equal(clock.body, '1700000000123000000');
  const session = clock.headers['X-Demo-Session'];
  assert.ok(session);
  const update = action('advance', [3]);
  assert.equal((await query(update)).statusCode, 400);
  assert.equal((await query(action('verification_owner', ['1']))).statusCode, 400);
  assert.equal((await post({...update, address: 'unknown'})).statusCode, 400);
  assert.equal((await post(update, {'x-demo-session': 'old'})).statusCode, 409);
  assert.equal((await fixture().post(update, {'x-demo-session': session})).statusCode, 409);
  assert.deepEqual(calls, []);
  const rows = await query(action('previous_standings', []), {'x-demo-session': session});
  assert.deepEqual(rows.body, [{player: 1, score: '-3'}]);
});

test('consent tickets must belong to the selected player before simulated attestation', async () => {
  let owner;
  const {query, post, calls} = fixture(method => method === 'verification_owner' ? owner : 0);
  await query(action('funding_status', [], 'Bo'));
  owner = calls.at(-1)[1].toUint8Array();
  assert.equal((await post(action('attest_simulated', ['21'], 'Alice'))).body.code, 14);
  assert.equal((await post(action('attest_simulated', ['21', '99'], 'Bo'))).statusCode, 400);
  assert.equal((await post(action('attest_simulated', ['21'], 'Bo'))).body.code, 0);
  assert.deepEqual(calls.slice(1), [
    ['verification_owner', controller, 21n], ['verification_owner', controller, 21n],
    ['attest_simulated', controller, 21n, 2n],
  ]);
});

test('extensions check enum bounds and preserve exact argument types', async () => {
  const {post, query, calls} = fixture();
  for (const body of [
    action('prepare_swap', [1, 4, '10', '2', 0, '5']),
    action('confirm_swap', ['5', '2', 26, '300']),
    action('stake_insurance', ['12', '1', 'true', '2']),
    action('margin_create', [1]), action('margin_close', [33, '10', '0', '2']),
    action('oracle_report', ['1', '1', 8, '50']),
    action('place_immediate', [0, '0', '8', 0, '15', '50', '0', 1]),
  ]) assert.equal((await post(body)).statusCode, 400);
  assert.equal(calls.length, 0);
  await query(action('quote_lp', ['15', '0', '0']));
  const player = calls[0][1];
  await post(action('stake_insurance', ['12', '1', true, '2']));
  await post(action('prepare_swap', [1, 4, '10', '2', false, '5']));
  await post(action('margin_open', [1, 0, '123', '0', '1000000', '9']));
  await post(action('place_until', [0, '0', '11', 0, '70', '52', max]));
  await post(action('place_immediate', [0, '0', '12', 1, '70', '48', '0', true]));
  await post(action('oracle_report', ['1', '1', 7, '50']));
  assert.deepEqual(calls, [
    ['quote_lp', player, 15n, 0n, 0n],
    ['stake_insurance', player, 12n, 1n, true, 2n],
    ['prepare_swap', player, 1, 4, 10n, 2n, false, 5n],
    ['margin_open', player, 1, 0, 123n, 0n, 1000000n, 9n],
    ['place_until', player, 0, 0n, 11n, 0, 70n, 52n, BigInt(max)],
    ['place_immediate', player, 0, 0n, 12n, 1, 70n, 48n, 0n, true],
    ['oracle_report', controller, 1n, 1n, 7, 50n],
  ]);
});

test('history limits and raw cursors are checked on read-only routes', async () => {
  const {query, post, calls} = fixture(() => ({next_before: BigInt(max), rows: []}));
  for (const body of [
    action('my_activity', ['0', 65]), action('my_activity', [0, 5]),
    action('spot_trades', [0, '0', '0', 0]), action('venue_health', [2]),
  ]) assert.equal((await query(body)).statusCode, 400);
  assert.equal((await post(action('my_activity', ['0', 1]))).statusCode, 400);
  assert.equal(calls.length, 0);
  const page = await query(action('my_activity', [max, 64]));
  assert.deepEqual(page.body, {next_before: max, rows: []});
  await query(action('venue_health', [1]));
  await query(action('spot_trades', [1, '12', '91', 32]));
  const player = calls[0][1];
  assert.deepEqual(calls, [
    ['my_activity', player, BigInt(max), 64], ['venue_health', player, 1],
    ['spot_trades', player, 1, 12n, 91n, 32],
  ]);
});

test('delayed funding accepts all demo assets while direct funding stays limited', async () => {
  const {post, calls} = fixture();
  for (let asset = 0; asset < 5; asset++) {
    assert.equal((await post(action('simulate_deposit', [asset, '7', '1']))).body.code, 0);
    assert.equal((await post(action('claim_deposit', [asset, '3']))).body.code, 0);
    assert.equal((await post(action('withdraw_asset', [asset, '7', '1']))).statusCode, asset < 2 ? 400 : 200);
  }
  assert.equal((await post(action('deposit', [2, '7', '1']))).statusCode, 400);
  assert.equal((await post(action('claim_deposit', [5, '3']))).statusCode, 400);
  assert.equal(calls.length, 13);
});
