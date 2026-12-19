import assert from 'node:assert/strict';
import {test} from 'node:test';
import {summarizePositions} from './reader.mjs';

// Fixed C14 price vectors from src/amm.rs, independent of wallet tick helpers.
const lo = 78_990_846_045_029_531_151_608_375_686n;
const hi = 79_466_191_966_197_645_195_421_774_833n;
const one = 1n << 96n, max = (1n << 64n) - 1n;
const price = x => [x & max, (x >> 64n) & max, x >> 128n];
const market = {fee0:2n, fee1:3n, tick:0, sqrt:price(one)};
const row = (id, fields={}) => ({
  id, lower:-60, upper:60, liquidity:[1_000_000n,0n],
  principal0:2995n, principal1:2995n, income0:0n, income1:0n,
  last0:[0n,0n,0n,0n], last1:[0n,0n,0n,0n], ...fields
});
const view = (rows, overrides={}) => summarizePositions(rows, {...market,...overrides}, 60);
const zero = {gross:0n, fee:0n, wallet:0n, available:0n};

test('principal rounds down at both edges including exact leftward crossings', () => {
  for (const [tick,x,principal0,principal1] of [
    [-61,lo-1n,5999n,0n], [-61,lo,5999n,0n], [-60,lo,5999n,0n],
    [-1,one,2995n,2995n], [0,one,2995n,2995n],
    [59,hi,0n,5999n], [60,hi,0n,5999n], [60,hi+1n,0n,5999n]
  ]) {
    const r = row(9n,{principal0,principal1});
    const m = {tick,sqrt:price(x)};
    const result = view([r],m);
    assert.deepEqual(result.principal,[principal0,principal1]);
    assert.deepEqual(result.rows[0].principal,result.principal);
    assert.deepEqual(result.estimate,[zero,zero]);
    for (const key of ['principal0','principal1']) {
      assert.throws(() => view([{...r,[key]:r[key]+1n}],m));
    }
  }
});

test('each claim pays its own fee or retains the entire leg as dust', () => {
  const amounts = [0n,1n,2n,3n,4n,5n,6n,max];
  for (const fee of [0n,1n,2n,3n,4n,5n]) {
    const fields = amounts.map((n,i) => row(BigInt(i+1),{
      income0:n, income1:amounts.at(-i-1)
    }));
    const {rows,estimate,income} = view(fields,{fee0:fee,fee1:5n-fee});
    for (const asset of [0,1]) {
      const charge = asset === 0 ? fee : 5n-fee;
      const gross = amounts.reduce((a,b) => a+b);
      const available = amounts.filter(n => n<=charge).reduce((a,b) => a+b);
      const fees = charge * BigInt(amounts.filter(n => n>charge).length);
      assert.equal(income[asset],gross);
      assert.deepEqual(estimate[asset],{gross,available,fee:fees,wallet:gross-available-fees});
      for (const [i,r] of rows.entries()) {
        const n = fields[i]['income'+asset];
        const leg = r.estimate[asset];
        assert.equal(r.income[asset],n);
        assert.equal(leg.gross,n);
        assert.equal(leg.available,n<=charge ? n : 0n);
        assert.equal(leg.fee,n>charge ? charge : 0n);
        assert.equal(leg.wallet+leg.fee+leg.available,n);
      }
    }
  }
});

test('high liquidity limbs and aggregate amounts preserve all integer bits', () => {
  const amount = 16_576_363_884_481_120_058n;
  const a = row(1n,{liquidity:[101n,300n],principal0:amount,principal1:amount,income0:max});
  const r = view([a,{...a,id:max}]);
  assert.deepEqual(r.rows.map(x => x.id),[1n,max]);
  assert.equal(r.rows[1].liquidity,(300n << 64n)+101n);
  assert.deepEqual(r.principal,[2n*amount,2n*amount]);
  assert.deepEqual(r.income,[2n*max,0n]);
  assert.equal(r.estimate[0].wallet,2n*max-4n);
});

test('rejects invalid ID order, range, atomic amounts and limb shapes', () => {
  const tiny = row(1n,{lower:-200,upper:200,liquidity:[1n,0n],principal0:0n,principal1:0n});
  for (const spacing of [10,200]) {
    assert.deepEqual(summarizePositions([tiny],market,spacing).principal,[0n,0n]);
  }
  for (const spacing of [20,60]) assert.throws(() => summarizePositions([tiny],market,spacing));
  for (const ids of [[0n],[max+1n],[1],[2n,2n],[8n,7n]]) {
    assert.throws(() => view(ids.map(id => row(id))));
  }
  for (const bad of [
    {lower:-59},{upper:61},{upper:-60},{lower:120},{lower:-887280},{upper:887280},
    {income0:-1n},{income1:1},{income1:max+1n},{principal0:2995},
    {liquidity:[0n,0n]},{liquidity:[1_000_000n]},{liquidity:[1_000_000n,0n,0n]},
    {liquidity:[1_000_000n+max+1n,-1n]},{last0:[0n]},{last1:[0n,0n,0n,max+1n]}
  ]) assert.throws(() => view([row(1n,bad)]),String(Object.keys(bad)));
});

test('rejects impossible prices, conflicting ticks and malformed fees', () => {
  const cap = 1_000_000_000n;
  const r = row(1n,{income0:cap,income1:cap+1n});
  assert.deepEqual(view([r],{fee0:cap,fee1:cap}).estimate,[
    {gross:cap,available:cap,fee:0n,wallet:0n},
    {gross:cap+1n,available:0n,fee:cap,wallet:1n}
  ]);
  for (const bad of [
    {tick:1},{tick:-2},{tick:0.5},{tick:-887273},{tick:887272},
    {sqrt:price(0n)},{sqrt:price(1n << 160n)},{sqrt:[0n,1n<<32n]},
    {fee0:cap+1n},{fee1:cap+1n},
    {sqrt:[max+1n,(1n<<32n)-1n,0n]},{fee1:-1n},{fee0:2},{fee1:max+1n}
  ]) assert.throws(() => view([row(1n)],bad),String(Object.keys(bad)));
});

test('an empty owner and a complete 10,000 position owner both have exact totals', () => {
  const empty = view([]);
  assert.deepEqual(empty.rows,[]);
  assert.deepEqual(empty.principal,[0n,0n]);
  assert.deepEqual(empty.income,[0n,0n]);
  assert.deepEqual(empty.estimate,[zero,zero]);
  const all = Array.from({length:10_000},(_,i) => row(BigInt(2*i+1),{income0:2n,income1:4n}));
  const full = view(all);
  assert.equal(full.rows.length,10_000);
  assert.deepEqual(full.principal,[29_950_000n,29_950_000n]);
  assert.deepEqual(full.estimate,[
    {gross:20_000n,available:20_000n,fee:0n,wallet:0n},
    {gross:40_000n,available:0n,fee:30_000n,wallet:10_000n}
  ]);
  assert.throws(() => view([...all,row(20_001n)]));
});
