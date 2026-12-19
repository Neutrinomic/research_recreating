// Offline comparison of the original Markets and Positions forms with J-05 and J-14.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const reference = '087d668bfece20ccdc0646e284c55848b8d407ec';
const hashes = {
  'main.js': '3fb9f982889e9a477ac2c0c293073356462b5a26380b88190fa45821b6b192d7',
  'money.js': '5715404595d89068e5f5818f1d7b1d0a05fb18e10d8611ce78380eb3f5d22a91',
};
const digest = data => createHash('sha256').update(data).digest('hex');
function blob(file) {
  const data = execFileSync('git', ['--no-replace-objects', 'show', reference + ':src/frontend/src/' + file], {
    cwd: process.env.MULTIDEX_UPSTREAM || '/tmp/public-multidex',
    env: {...process.env, GIT_NO_LAZY_FETCH: '1'}, maxBuffer: 8 << 20,
  });
  assert.equal(digest(data), hashes[file], file);
  return data;
}

const {wrapActor, toE8} = await import('data:text/javascript;base64,' + blob('money.js').toString('base64'));
const lines = blob('main.js').toString('utf8').split('\n');
const slices = {
  refreshBalances: [2590,2623], renderPositions: [5882,5933], onFundOrWithdrawPool: [6258,6271],
  fmtUsd: [6698,6703], selectedOrderPool: [11760,11764], refreshOrderPoolSelect: [11768,11779],
  placeMarginPosition: [12099,12179],
};
const original = Object.entries(slices).map(([name,[start,end]]) => {
  const text = lines.slice(start-1,end).join('\n');
  assert.ok(text.includes('function ' + name + '(') && text.endsWith('\n}'));
  return text;
}).join('\n');

const unit = 100_000_000n;
function whole(amount) {
  assert.equal(amount % unit,0n);
  return Number(amount/unit);
}
const sol = 'SOL-ICPUSD', btc = 'BTC-ICPUSD';
const noop = () => {};
const view = (wallet, pool, cachedWallet, cachedPools) => ({wallet, pool, cachedWallet, cachedPools});

// Model only wallet-to-pool transfers. The actor records an entry request and
// returns a scripted decision. It never simulates execution or takes a loan.
async function exercise(source, scenario) {
  const wallets = {alice: 250n * unit, bo: 250n * unit};
  const pools = new Map(), writes = [], notices = [], warnings = [], timers = [];
  const pool = (id, name, owner, freeQuote=0n) => pools.set(id,{id,name,owner,freeQuote,isolated:false});
  const withOlderPool = ['missing','both'].includes(scenario);
  if (withOlderPool) pool(3n,'Older','alice');
  if (scenario === 'partial') {
    pool(7n,'Markets','alice',15n * unit);
    wallets.alice -= 15n * unit;
  }
  const queryPools = who => [...pools.values()].filter(p => p.owner === who);
  let firstRead = true;
  function actor(who) {
    const balances = async () => [['ICPUSD',wallets[who]]];
    return wrapActor({
      getBalances: balances, getMyAvailableBalances: balances,
      getMyMarginHealth: async () => null, getMyPositions: async () => [], getMyPoolTransfers: async () => [],
      getMyAccountSummary: async () => ({netAccountValueUsd:250n * unit,worstMarginUsage:0n,pctToLiquidation:unit}),
      async getMyMarginPools() {
        const omit = firstRead && ['empty','missing'].includes(scenario);
        firstRead = false;
        return queryPools(who).filter(p => !omit || p.id !== 7n).map(p => ({...p,valueUsd:p.freeQuote}));
      },
      async createMarginPool(name,isolated) {
        writes.push([who,'create',name,isolated]);
        assert.ok(!pools.has(7n));
        pool(7n,name,who);
        return {ok:7n};
      },
      async fundMarginPool(id,amount) {
        writes.push([who,'fund',String(id),String(amount)]);
        const p = pools.get(id);
        if (p?.owner !== who) return {err:'Not your pool'};
        if (amount > wallets[who]) return {err:'Insufficient available ICPUSD'};
        wallets[who] -= amount;
        p.freeQuote += amount;
        // The transfer has committed. The awaiting form has yet to see a reply.
        await Promise.resolve();
        if (scenario === 'account') {
          ctx.appState.actor = actor('bo');
          ctx._poolsCache = [];
          ctx.userBalances = {ICPUSD:250};
        }
        if (scenario === 'market') ctx.selectedMarket = btc;
        if (scenario === 'lost') throw new Error('test reply lost');
        return {ok:null};
      },
      async openPosition(id,market,side,qty,slip,limit) {
        writes.push([who,'open',String(id),market,Object.keys(side)[0],String(qty),String(slip),Array.from(limit,String)]);
        if (pools.get(id)?.owner !== who) return {err:'Not your pool'};
        return scenario === 'retry' && writes.filter(w => w[1] === 'open').length === 2
          ? {ok:null} : {err:'test refusal'};
      },
      async withdrawMarginPool(id,amount) {
        writes.push([who,'withdraw',String(id),String(amount)]);
        const p = pools.get(id);
        if (p?.owner !== who || amount > p.freeQuote) return {err:'test denied'};
        p.freeQuote -= amount;
        wallets[who] += amount;
        return {ok:null};
      },
    });
  }
  const elements = Object.fromEntries(Object.entries({
    'order-quantity':'1', 'order-leverage':'2', 'order-pool':'', 'place-order-btn':'',
    'order-price':'', 'order-slippage':'0.05', 'positions-card':'', 'acct-liq-pill':'',
  }).map(([key,value]) => [key,{value}]));
  const ctx = {
    document:{getElementById:key => elements[key] ?? null}, console:{warn:(...msg) => warnings.push(msg)},
    appState:{isAuthenticated:true, actor:actor('alice')}, markets:[{id:sol,baseToken:'SOL'},{id:btc,baseToken:'BTC'}],
    userBalances:{ICPUSD:whole(wallets.alice)}, _poolsCache:[], selectedMarket:sol, orderSide:'buy',
    orderType:'market', marginInput:50, uomTab:'orders', estimateFill:() => ({avg:100}), toE8,
    formatNum:String, showToast:(text,kind) => notices.push([text,kind]), posMsg:(text,kind) => notices.push([text,kind]),
    renderBalances:noop, renderAccountBalances:noop, updateSwapBalances:noop, updateOrderSideUI:noop,
    refreshHeatmap:noop, renderPoolsRows:noop, renderPoolOrders:noop, wirePositionActions:noop,
    refreshUserOrders:noop, updateMarginPreview:noop, updateOrderTotal:noop, setTimeout:(_,ms) => timers.push(ms),
    takerFeeBpsL0:null, cachedMarginHealth:null, cachedAcctSummary:null, userAvailBalances:{}, _poolNetFunded:null,
  };
  runInNewContext('"use strict";\n'+source,ctx,{filename:'pinned-main.js',codeGeneration:{strings:false,wasm:false}});
  const snapshot = () => {
    assert.equal(wallets.bo,250n*unit);
    assert.equal(queryPools('alice').reduce((n,p) => n+p.freeQuote,wallets.alice),250n*unit);
    return view(whole(wallets.alice),Object.fromEntries(queryPools('alice').map(p => [p.id,whole(p.freeQuote)])),
      ctx.userBalances.ICPUSD,Object.fromEntries(ctx._poolsCache.map(p => [p.id,p.freeQuote])));
  };
  if (scenario === 'partial') await ctx.renderPositions();
  await ctx.placeMarginPosition();
  const after = snapshot();
  let reconciled, final;
  if (['refused','lost','retry','account','market','empty','missing'].includes(scenario)) {
    // Explicit return to the original owner. No periodic polling in this fixture.
    ctx.appState.actor = actor('alice');
    ctx.selectedMarket = sol;
    await Promise.all([ctx.refreshBalances(),ctx.renderPositions()]);
    reconciled = snapshot();
    if (scenario === 'retry') {
      elements['order-quantity'].value = '0.5';
      await ctx.placeMarginPosition();
    } else if (!['empty','missing'].includes(scenario)) {
      await ctx.onFundOrWithdrawPool('7',50,false);
    }
    final = snapshot();
  }
  assert.deepEqual(warnings,[]);
  assert.equal(elements['place-order-btn'].disabled,false);
  return {writes,notices,timers,after,reconciled,final};
}

const cases = {};
const create = ['alice','create','Markets',false];
const fund = (id='7',amount=50) => ['alice','fund',id,String(BigInt(amount)*unit)];
const open = (id='7',market=sol,who='alice',qty=unit) => [who,'open',id,market,'buy',String(qty),'5000000',[]];
const exit = ['alice','withdraw','7','5000000000'];
for (const name of ['refused','retry','lost','account','market','empty','missing','both','partial']) {
  const row = cases[name] = await exercise(original,name);
  const calls = name === 'partial' ? [] : [create];
  if (name !== 'empty') {
    const id = name === 'missing' ? '3' : '7';
    calls.push(fund(id,name === 'partial' ? 35 : 50));
    if (name !== 'lost') calls.push(open(id,name === 'market' ? btc : sol,name === 'account' ? 'bo' : 'alice'));
  }
  if (['refused','account','market','lost'].includes(name)) calls.push(exit);
  if (name === 'retry') calls.push(open('7',sol,'alice',unit/2n));
  assert.deepEqual(row.writes,calls,name);
  const firstError = {empty:"Couldn't create a margin pool",lost:'Position failed: test reply lost',account:'Not your pool'}[name];
  const notices = [[firstError || 'test refusal','error']];
  if (calls.at(-1) === exit) notices.push(['Withdrew $50.00 from "Markets".','ok']);
  if (name === 'retry') notices.push(['Long 0.5 SOL opening — settles on the next price (~1–2s).','success']);
  assert.deepEqual(row.notices,notices,name);
  assert.deepEqual(row.timers,name === 'retry' ? [2500] : []);
  const expected = {
    empty:view(250,{7:0},250,{}), missing:view(200,{3:50,7:0},250,{3:0}),
    both:view(200,{3:0,7:50},250,{3:0,7:0}), partial:view(200,{7:50},235,{7:15}),
    account:view(200,{7:50},250,{}),
  }[name] || view(200,{7:50},250,{7:0});
  assert.deepEqual(row.after,expected,name);
  if (calls.at(-1) === exit || name === 'retry') {
    assert.deepEqual(row.reconciled,view(200,{7:50},200,{7:50}));
    assert.deepEqual(row.final,name === 'retry' ? row.reconciled : view(250,{7:0},250,{7:0}));
  } else if (['empty','missing'].includes(name)) {
    const restored = view(expected.wallet,expected.pool,expected.wallet,expected.pool);
    assert.deepEqual(row.reconciled,restored);
    assert.deepEqual(row.final,restored);
  }
}

// Comparison controls. Each targeted change must alter the specified observation.
const controls = {};
const beforeOpen = 'const res = await appState.actor.openPosition(';
for (const [label,name,edits,field,want] of [
  ['require-created-id','missing',[['|| _poolsCache[0];',';']],'fund',null],
  ['check-market','market',[[beforeOpen,'if (selectedMarket !== market.id) return; '+beforeOpen]],'open',null],
  ['check-actor','account',[
    ['btn.disabled = true;', 'const initialActor = appState.actor; btn.disabled = true;'],
    [beforeOpen,'if (appState.actor !== initialActor) return; '+beforeOpen],
  ],'open',null],
  ['ignore-free','partial',[['margin - free;','margin;']],'fund',fund()],
  ['refresh-on-refusal','refused',[
    ['if ("err" in res) { showToast(res.err, "error"); return; }',
     'if ("err" in res) { await Promise.all([refreshBalances(),renderPositions()]); return; }'],
  ],'after',view(200,{7:50},200,{7:50})],
]) {
  let changed = original;
  for (const [needle,replacement] of edits) {
    assert.equal(changed.split(needle).length,2,label);
    changed = changed.replace(needle,replacement);
  }
  const altered = await exercise(changed,name);
  const read = row => field === 'after' ? row.after : row.writes.find(call => call[1] === field) ?? null;
  const before = read(cases[name]), after = read(altered);
  assert.notDeepEqual(before,after,label);
  assert.deepEqual(after,want,label);
  controls[label] = {name,field,before,after};
}
const result = {reference,hashes,slices,extract:digest(original),input:digest(readFileSync(new URL(import.meta.url))),cases,controls};
const output = JSON.stringify(result,null,2)+'\n';
if (process.argv[2] === '--check') {
  assert.equal(output,readFileSync(new URL('replay.json',import.meta.url),'utf8'),'pool client replay changed');
  console.log(Object.keys(cases).length+' client scenarios and '+Object.keys(controls).length+' comparison controls matched');
} else {
  assert.equal(process.argv.length,2);
  process.stdout.write(output);
}
