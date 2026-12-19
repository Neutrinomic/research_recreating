import test from 'node:test';
import assert from 'node:assert/strict';
import {atoms, pricing} from './amounts.mjs';
import {setupSwapPreview, swapBudget} from './swap-preview.mjs';

const leg = (qty, price, decimals) => pricing(atoms(qty, decimals), atoms(price, 8), decimals);

test('T-08 subtracts both fees without drawing on existing quote', () => {
  const sale = leg('2', '100.1', 9);
  assert.deepEqual(swapBudget(sale, leg('2', '100', 8)), {
    net:199_999_800n, cost:200_200_000n, leftover:-200_200n,
  });
  assert.equal(swapBudget(sale, leg('2', '99.9', 8)).leftover, 0n);
  assert.equal(swapBudget(sale, leg('2', '99', 8)).leftover, 1_801_800n);
});

test('native amounts use exact arithmetic and never substitute a rounded-up bid hold', () => {
  const fractional = leg('0.001000000000000001', '1', 18);
  assert.equal(fractional.hold, 1_003n);
  const a = 1n << 110n;
  assert.deepEqual(swapBudget({gross:a,taker:1n}, fractional),
    {net:a-1n, cost:1_001n, leftover:a-1_002n});
  assert.equal(swapBudget(leg('1', '0.000001', 8), leg('1', '0.000002', 8)).leftover, -1n);
});

function fixture(t) {
  class Field extends EventTarget {
    value = '';
    textContent = '';
    open = false;
    flags = new Set();
    classList = {
      remove:name => this.flags.delete(name),
      toggle:(name, on) => on ? this.flags.add(name) : this.flags.delete(name),
    };
    fire(type) { this.dispatchEvent(new Event(type)); }
    input(value) { this.value = value; this.fire('input'); }
  }
  const fields = Object.fromEntries(['swapDetail','target','targetSymbol','sellAmount','floor',
    'buyAmount','ceiling','swapEstimate','targetDepth'].map(id => [id, new Field()]));
  fields.target.value = '3';
  const original = globalThis.document;
  globalThis.document = {getElementById:id => fields[id]};
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  const assets = ['ckUSDC','ckBTC','ckETH','ICP','ckSOL'].map((symbol, asset) => ({
    asset, symbol, decimals:[6,8,18,8,9][asset],
  }));
  const state = {user:'Alice', market:4, current:{principal:'alice', exchange:'test',
    wallet:{assets}, book:{asset:4}}};
  const requests = [];
  const post = item => {
    const request = Promise.withResolvers();
    requests.push({...request, item});
    return request.promise;
  };
  const refresh = setupSwapPreview({post, snapshot:() => state});
  const toggle = open => {fields.swapDetail.open = open; fields.swapDetail.fire('toggle');};
  const select = asset => {fields.target.value = String(asset); fields.target.fire('change');};
  return {...fields, state, requests, refresh, toggle, select};
}

test('a shortfall is informational and later edits recalculate at full precision', async t => {
  const f = fixture(t);
  f.refresh(true);
  assert.equal(f.requests.length, 0);
  f.toggle(true);
  assert.equal(f.targetSymbol.textContent, 'ICP');
  f.sellAmount.input('2'); f.floor.input('100.1');
  f.buyAmount.input('2'); f.ceiling.input('100');
  assert.match(f.swapEstimate.textContent, /Net sale 199\.9998 ckUSDC/);
  assert.match(f.swapEstimate.textContent, /Purchase including fees 200\.2 ckUSDC/);
  assert.match(f.swapEstimate.textContent, /Shortfall -0\.2002 ckUSDC.*Better prices/);
  assert.match(f.swapEstimate.textContent, /Existing ckUSDC at risk · 0 ckUSDC/);
  assert.ok(f.swapEstimate.flags.has('issue'));
  f.ceiling.input('99.9');
  assert.match(f.swapEstimate.textContent, /Exact coverage/);
  assert.ok(!f.swapEstimate.flags.has('issue'));
  f.ceiling.input('99');
  assert.match(f.swapEstimate.textContent, /Surplus \+1\.8018 ckUSDC/);
  f.floor.input('0.000001'); f.ceiling.input('0.0000015');
  assert.match(f.swapEstimate.textContent, /Shortfall -0\.000001 ckUSDC/);
  f.floor.input('12e7');
  assert.doesNotMatch(f.swapEstimate.textContent, /Shortfall|Surplus/);
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve({asset:3, asks:[]});
  await f.refresh();
  assert.match(f.targetDepth.textContent, /No ICP asks/);
});

test('one target fetch, exact inclusive depth for 18 decimals and a deliberate refresh', async t => {
  const f = fixture(t);
  f.select(2);
  assert.equal(f.requests.length, 0);
  f.toggle(true);
  f.refresh(true);
  f.refresh();
  assert.deepEqual(f.requests.map(r => r.item), [{type:'depth', user:'Alice', market:2}]);
  f.requests[0].resolve({asset:2, asks:[
    {price:'10000000001', amount:'5000000000000000000'},
    {price:'10000000000', amount:'1'},
    {price:'9999999999', amount:'1000000000000000000'},
  ]});
  await f.refresh();
  assert.match(f.targetDepth.textContent, /Best observed ckETH ask · 99\.99999999 ckUSDC/);
  f.buyAmount.input('1.000000000000000002');
  f.ceiling.input('100');
  assert.match(f.targetDepth.textContent, /1\.000000000000000001 ckETH.*Below/);
  f.ceiling.input('100.00000001');
  assert.match(f.targetDepth.textContent, /6\.000000000000000001 ckETH/);
  assert.doesNotMatch(f.targetDepth.textContent, /Below/);
  f.ceiling.input('98');
  assert.match(f.targetDepth.textContent, /limit · 0 ckETH/);
  assert.equal(f.requests.length, 1);
  const update = f.refresh(true);
  assert.match(f.targetDepth.textContent, /Loading/);
  f.requests[1].reject(Error('offline'));
  await update;
  assert.match(f.targetDepth.textContent, /asks unavailable/);
  f.ceiling.input('101');
  assert.equal(f.requests.length, 2);
});

test('late answers cannot overwrite a new asset, identity, or reopened panel', async t => {
  const f = fixture(t);
  f.toggle(true);
  f.buyAmount.input('1'); f.ceiling.input('42');
  const first = f.refresh();
  f.select(2);
  assert.deepEqual([f.buyAmount.value,f.ceiling.value,f.targetSymbol.textContent], ['','','ckETH']);
  const second = f.refresh();
  f.state.user = 'Bo';
  const third = f.refresh();
  const ask = asset => ({asset, asks:[{price:'300000000',amount:'7'}]});
  f.requests[2].resolve({asset:2, asks:[]});
  await third;
  f.requests[1].resolve(ask(2));
  f.requests[0].resolve(ask(3));
  await Promise.all([first,second]);
  assert.match(f.targetDepth.textContent, /No ckETH asks/);
  const fourth = f.refresh(true);
  f.toggle(false); f.toggle(true);
  f.requests[3].resolve(ask(2));
  await fourth;
  assert.match(f.targetDepth.textContent, /Loading/);
  f.requests[4].resolve(ask(3));
  await f.refresh();
  assert.match(f.targetDepth.textContent, /ckETH asks unavailable/);
  f.state.current = null;
  f.refresh();
  assert.deepEqual([f.targetSymbol.textContent,f.swapEstimate.textContent,f.targetDepth.textContent], ['','','']);
});

test('a source-market switch discards the old book before new data is available', async t => {
  const f = fixture(t);
  f.toggle(true);
  const pending = f.refresh();
  f.state.market = 1;
  f.refresh();
  f.requests[0].resolve({asset:3,asks:[]});
  await pending;
  assert.equal(f.targetDepth.textContent, '');
  assert.equal(f.requests.length, 1);
  f.state.current.book.asset = 1;
  const fresh = f.refresh();
  f.requests[1].resolve({asset:3,asks:[{price:'0',amount:'10'}]});
  await fresh;
  assert.match(f.targetDepth.textContent, /asks unavailable/);
});
