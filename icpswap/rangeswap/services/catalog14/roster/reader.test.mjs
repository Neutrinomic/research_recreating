import test from 'node:test';
import assert from 'node:assert/strict';
import {serialize, deserialize} from 'node:v8';
import {CatalogRosterError, createCatalogRoster} from './reader.mjs';
import {createCatalogSync} from '../sync/operator.mjs';

const key = (n, suffix = 1) => Uint8Array.of(n, suffix);
const registry = key(201), catalog = key(202), creator = key(203);
const hash = n => Array(32).fill(n);
const max = (1n << 64n) - 1n;
const row = (n, phase = 3) => ({id:key(n), creation:BigInt(n) * 3n + 10n, phase, hash:hash(n),
  creator, ledger0:key(205), ledger1:key(n, 2), tier:3000, spacing:60});
const rows = (n, from = 1, phase = 3) => Array.from({length:n}, (_, i) => row(from + i, phase));
const display = r => ({pool:r.id, registry, creation:r.creation, creator:r.creator, token0:{id:r.ledger0},
  token1:{id:r.ledger1}, fee_ppm:r.tier, spacing:r.spacing, retired:false, dirty:true});
const error = code => e => e instanceof CatalogRosterError && e.code === code && !!e.message;
const codec = (methodName, mode = 'query') => ({
  methodName, mode, encodeRequest:serialize, decodeResponse:deserialize,
});
const bindings = (...names) => Object.fromEntries(names.map(name => [name, codec(name)]));

// No service or ledger is started here. Serialize each mocked reply to keep
// request data independent of the test oracle and exercise the byte boundary.
function fixture({source = [row(1)], approved = source, missing = [], edit, ...options} = {}) {
  const calls = [];
  const query = async (target, method, raw) => {
    const args = deserialize(raw);
    assert.deepEqual(target, method === 'metadata' ? catalog : registry);
    const call = {method, args};
    calls.push(call);
    let response;
    if (method === 'growth_capacity') {
      assert.deepEqual(args, []);
      response = {pool_limit:128, records:500n};
    } else if (method === 'pools') {
      const [phase, after, limit] = args;
      assert.equal(limit, 32);
      response = source.filter(e => e.phase === phase && e.creation > after).slice(0, limit);
    } else {
      assert.equal(method, 'metadata');
      const item = source.find(e => String(e.id) === String(args[0]));
      assert.ok(item);
      response = missing.includes(item) ? null : {some:display(item)};
    }
    const value = edit ? await edit(response, call, calls) : response;
    return serialize(value);
  };
  const scanner = createCatalogRoster({registry, catalog, approved, query,
    registryWire:bindings('growth_capacity', 'pools'), catalogWire:bindings('metadata'), ...options});
  return {calls, scanner};
}

test('empty registry still checks all phases and both revisions', async () => {
  const {scanner, calls} = fixture({source:[]});
  assert.deepEqual(await scanner.scan(), {
    records:500n, examined:0, entries:[], review:[], recovery:[], unapproved:[],
  });
  assert.deepEqual(calls.map(c => c.method), ['growth_capacity', 'pools', 'pools', 'pools', 'growth_capacity']);
  assert.deepEqual(calls.slice(1, -1).map(c => c.args), [[3, 0n, 32], [4, 0n, 32], [5, 0n, 32]]);
});

test('128 sources across three phases include terminal probes even at capacity and u64 max', async () => {
  const source = [...rows(64, 65, 3), ...rows(32, 33, 4), ...rows(32, 1, 5)];
  Object.assign(source[0], {tier:500, spacing:10});
  Object.assign(source[1], {tier:10000, spacing:200});
  source[63].creation = max;
  const {scanner, calls} = fixture({source});
  const result = await scanner.scan();
  assert.deepEqual(result, {records:500n, examined:128, entries:source, review:[], recovery:[], unapproved:[]});
  assert.deepEqual(calls.filter(c => c.method === 'pools').map(c => c.args), [
    [3, 0n, 32], [3, source[31].creation, 32], [3, max, 32],
    [4, 0n, 32], [4, source[95].creation, 32], [5, 0n, 32], [5, source[127].creation, 32],
  ]);
  assert.equal(calls.length, 137);
  assert.deepEqual(calls.slice(8, -1).map(c => c.args), source.map(e => [e.id]));
});

test('retired predecessor with stale active display and same-tier replacement stay distinct', async () => {
  const old = row(1, 5), replacement = {...row(9), ledger1:old.ledger1};
  const source = [replacement, old];
  const {scanner} = fixture({source, approved:[{...old, phase:3}, replacement]});
  const result = await scanner.scan();
  assert.deepEqual(result.entries, source);
  assert.equal(result.entries[1].phase, 5);
  const review = await fixture({source, approved:[old]}).scanner.scan();
  assert.deepEqual(review.entries, [old]);
  assert.deepEqual(review.unapproved, [replacement]);
  assert.deepEqual(review.review, []);
});

test('missing approval overlaps informational lists only, never the maintenance list', async () => {
  const active = row(1), retiring = row(2, 4), retired = row(3, 5), extra = row(4, 5);
  const source = [active, retiring, retired, extra];
  const {scanner} = fixture({source, approved:[retiring], missing:[active, retiring, retired]});
  assert.deepEqual(await scanner.scan(), {records:500n, examined:4, entries:[],
    review:[active], recovery:[retiring, retired], unapproved:[active, retired, extra]});
});

test('changing any approval identity field or a release hash excludes the generation', async () => {
  const r = row(1), good = row(2), source = [r, good];
  for (const change of [{id:key(33)}, {registry:key(44)}, {creation:999n}, {creator:key(44)},
    {ledger0:r.ledger1, ledger1:r.ledger0}, {ledger0:key(22)}, {ledger1:key(22)},
    {tier:500}, {spacing:10}, {hash:hash(22)}]) {
    const {scanner} = fixture({source, approved:[{...r, ...change}, good]});
    const result = await scanner.scan();
    assert.deepEqual(result.unapproved, [r]);
    assert.deepEqual(result.entries, [good]);
  }
});

test('conflicting catalog identity on even the last unapproved row aborts the entire walk', async () => {
  const source = [row(1), row(2, 5)];
  for (const patch of [{pool:key(7)}, {registry:catalog}, {creation:100n}, {creator:key(6)},
    {token0:{id:key(6)}}, {token1:{id:key(6)}}, {fee_ppm:500}, {spacing:10}]) {
    const {scanner} = fixture({source, approved:[source[0]], edit(data, call) {
      if (call.method === 'metadata' && call.args[0][0] === 2) Object.assign(data.some, patch);
      return data;
    }});
    await assert.rejects(scanner.scan(), error('identity'));
  }
});

test('failed revision fence publishes nothing and retry begins with a fresh height', async () => {
  for (const at of ['pools', 'metadata']) {
    let records = 8n, once = true;
    const {scanner, calls} = fixture({edit(data, call) {
      if (call.method === 'growth_capacity') return {...data, records};
      if (call.method === at && once) { once = false; records++; }
      return data;
    }});
    await assert.rejects(scanner.scan(), error('changed'));
    assert.equal(calls.at(-1).method, 'growth_capacity');
    const next = await scanner.scan();
    assert.equal(next.records, 9n);
    assert.deepEqual(next.entries, [row(1)]);
    assert.deepEqual(calls[7], {method:'pools', args:[3, 0n, 32]});
  }
});

test('page size, phase, order, owner-independent uniqueness and total capacity fail closed', async () => {
  const cases = [
    {source:rows(129), approved:[]},
    {source:[...rows(128), row(129, 5)], approved:[]},
    {source:[row(2), row(1)]},
    {source:[row(1), {...row(2, 4), id:row(1).id}], approved:[]},
    {source:[row(1), {...row(2, 5), creation:row(1).creation}], approved:[]},
    {edit:(d, c) => c.method === 'pools' ? rows(33) : d},
    {edit:(d, c) => c.method === 'pools' ? [row(1, 5)] : d},
    {edit:(d, c) => c.method === 'pools' ? null : d},
    {source:rows(32), edit:(d, c) => c.method === 'pools' && c.args[1] > 0n ? [row(31)] : d},
  ];
  for (const trial of cases) {
    const {scanner, calls} = fixture(trial);
    await assert.rejects(scanner.scan(), error('invalid'));
    assert.equal(calls.some(c => c.method === 'metadata'), false);
  }
});

test('invalid capacity, registry rows and catalog options cannot be reported as missing', async () => {
  for (const bad of [{pool_limit:64}, {records:-1n}, {records:max + 1n}, {records:3}]) {
    const {scanner} = fixture({edit:(d, c) => c.method === 'growth_capacity' ? {...d, ...bad} : d});
    await assert.rejects(scanner.scan(), error('invalid'));
  }
  for (const bad of [{id:registry}, {id:catalog}, {creator:Uint8Array.of(4)}, {ledger0:new Uint8Array()},
    {ledger1:key(205)}, {ledger1:row(1).id}, {tier:5}, {spacing:10}, {creation:0n}, {creation:max + 1n},
    {hash:hash(0)}, {hash:Array(31).fill(1)}, {hash:[...hash(7).slice(1), 256]}]) {
    const {scanner} = fixture({edit:(d, c) => c.method === 'pools' && d.length ? [{...d[0], ...bad}] : d});
    await assert.rejects(scanner.scan(), error('invalid'));
  }
  await assert.rejects(fixture({edit:(d, c) => c.method === 'metadata' ? {} : d}).scanner.scan(), error('invalid'));
});

test('bad services, duplicate approvals, malformed pins and substituted bindings fail before the first query', () => {
  const r = row(1);
  for (const options of [{registry:catalog}, {registry:Uint8Array.of(4)}, {catalog:new Uint8Array()},
    {query:null}, {timeoutMs:0}, {timeoutMs:30001}, {timeoutMs:0.5}, {approved:null}, {approved:rows(129)},
    {approved:[r, {...row(2), id:r.id}]}, {approved:[r, {...row(2), creation:r.creation}]},
    {approved:[{...r, spacing:undefined}]}, {approved:[{...r, creator:undefined}]},
    {approved:[{...r, id:new Uint8Array(30)}]}, {approved:[{...r, creation:0n}]},
    {approved:[{...r, hash:new Array(32)}]}, {approved:[{...r, hash:hash(7).slice(1)}]},
    {registryWire:bindings('pools')}, {catalogWire:{metadata:codec('register', 'update')}},
    {catalogWire:{metadata:codec('metadata', 'update')}}]) {
    assert.throws(() => fixture(options), error('setup'));
  }
});

test('caller mutation, peer target mutation and previous results cannot rewrite a review', async () => {
  const source = [row(3)], pin = structuredClone(source[0]), origin = registry.slice(), target = catalog.slice();
  const approved = [{...pin, registry:origin}];
  const wire = bindings('growth_capacity', 'pools');
  const {scanner} = fixture({source, approved, registry:origin, catalog:target, registryWire:wire});
  for (const field of ['id', 'ledger0', 'ledger1', 'creator', 'hash']) pin[field].fill(0);
  origin.fill(0);
  target.fill(0);
  approved.length = 0;
  wire.pools.decodeResponse = () => [];
  const first = await scanner.scan();
  assert.deepEqual(first.entries, source);
  first.entries[0].hash.fill(255);
  first.entries[0].id.fill(255);
  assert.deepEqual((await scanner.scan()).entries, source);
  source[0].hash[31] ^= 1;
  const changed = await scanner.scan();
  assert.deepEqual(changed.entries, []);
  assert.deepEqual(changed.unapproved, source);
});

test('query transport failure, bad bytes and timeouts discard the scan', async () => {
  await assert.rejects(fixture({query() { throw Error('unavailable'); }}).scanner.scan(), error('offline'));
  await assert.rejects(fixture({query:() => Uint8Array.of(0xff)}).scanner.scan(), error('invalid'));
  const pending = Promise.withResolvers();
  let first = true;
  const {scanner, calls} = fixture({timeoutMs:20, edit(d, c) {
    if (first && c.method === 'metadata') {
      first = false;
      return pending.promise;
    }
    return d;
  }});
  await assert.rejects(scanner.scan(), error('timeout'));
  const total = calls.length;
  pending.resolve(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, total);
  assert.deepEqual((await scanner.scan()).entries, [row(1)]);
});

test('owner cancellation before dispatch and during a late read prevents further requests', async () => {
  const stop = new AbortController();
  const {scanner, calls} = fixture({edit(d, c) {
    if (c.method === 'metadata') stop.abort();
    return d;
  }});
  await assert.rejects(scanner.scan({signal:AbortSignal.abort()}), error('cancelled'));
  assert.equal(calls.length, 0);
  await assert.rejects(scanner.scan({signal:stop.signal}), error('cancelled'));
  assert.equal(calls.at(-1).method, 'metadata');
  await assert.rejects(scanner.scan({signal:{}}), error('setup'));
});

test('only the eligible entries are supplied to the existing sync preview', async () => {
  const enrolled = row(1), unapproved = row(2), missing = row(3);
  const roster = await fixture({source:[enrolled, unapproved, missing], approved:[enrolled, missing],
    missing:[missing]}).scanner.scan();
  const catalogWire = {...bindings('metadata', 'fill_capacity', 'service_info', 'get_admins'),
    refresh:codec('refresh', 'update'), ingest:codec('ingest', 'update')};
  const poolWire = bindings('metadata', 'pool_terms', 'activity_status');
  const query = (peer, method, raw) => {
    if (String(peer) === String(catalog)) {
      assert.deepEqual(deserialize(raw), [enrolled.id]);
      if (method === 'metadata') return serialize({some:{...display(enrolled), high_water:5n,
        dirty:false, cursor:0n, published:{some:5n}}});
      assert.equal(method, 'fill_capacity');
      return serialize({some:{count:0n, observed_count:0n}});
    }
    assert.deepEqual(peer, enrolled.id);
    if (method === 'metadata') return serialize({ledger0:enrolled.ledger0, ledger1:enrolled.ledger1, records:5n});
    if (method === 'pool_terms') return serialize(display(enrolled));
    assert.equal(method, 'activity_status');
    return serialize({count:0n, last:null, consumer:false});
  };
  const host = createCatalogSync({registry, catalog, adminRevision:1n, operator:key(230),
    entries:roster.entries, catalogWire, poolWire, query});
  assert.deepEqual(await host.step(), {pool:enrolled.id, index:0, next:0, refresh:'idle', ingest:'idle'});
  host.stop();
});
