import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ICP, FEE, DAY, WINDOW, SECOND, start, plan, transfer, prove, notified} from './fuel.mjs';

const fresh = (balance = 1000n * ICP) => start(['a','b'].map(ledger =>
  ({ledger, balance, from:'treasury', to:'sink', subaccount:'01'.repeat(32)})), 'owner', 0n);
const manual = {kind:'manual', amount:ICP, caller:'owner', ledger:'a', now:1n};
const tick = {kind:'tick', ledger:'a', enabled:true, now:0n, freezing:10n,
  cycles:2_000_000_000_010n, dailyBurn:0n};
const accepted = {kind:'accepted', created:1n, ledger:'a', block:0n, now:2n};
const minted = {kind:'minted', ledger:'a', block:0n, cycles:11n};
const spend = (state, input, block) => {
  const sent = plan(state, input);
  assert.equal(sent.action.kind,'transfer');
  const pending = transfer(sent.state, {...accepted, ledger:input.ledger, block,
    created:input.now, now:input.now});
  return notified(pending, {...minted, ledger:input.ledger, block});
};

test('only authorized, dated and economical transfers may reserve the gross', () => {
  const s = fresh();
  for (const change of [{caller:'visitor'}, {amount:100n*FEE}, {amount:1_001n*ICP},
    {ledger:'unwired'}, {amount:-1n}, {amount:1.5}, {kind:'retry'}]) {
    assert.equal(plan(s, {...manual, ...change}).state, s);
  }
  const {state,action} = plan(s, {...manual, amount:100n*FEE+1n});
  assert.equal(action.amount, 99n*FEE+1n);
  assert.equal(plan(state, tick).action.kind, 'idle');
  assert.equal(plan(state, manual).state, state);
  const restored = transfer(state, {...accepted, kind:'refused'});
  assert.deepEqual(restored.routes, s.routes);
  assert.equal(restored.spent, 0n);
  assert.equal(plan(restored, manual).action.kind, 'idle');
  assert.equal(transfer(restored, accepted), restored);
});

test('headroom floor, switch, cooldown and quote staging respect exact boundaries', () => {
  for (const change of [{enabled:false},{cycles:tick.cycles+1n},{freezing:0n},{dailyBurn:null}])
    assert.equal(plan(fresh(), {...tick, ...change}).action.kind, 'idle');
  assert.equal(plan(fresh(), {...tick, cycles:tick.cycles+1n, dailyBurn:3_000_000_000_000n})
    .action.amount,100n*ICP-FEE);
  const {state,action} = plan(fresh(ICP-1n), {...tick, usd:900n*ICP});
  assert.deepEqual(action, {kind:'stage', spend:500n*ICP, slippageE8:2_000_000n});
  assert.equal(plan(state, {...tick, now:WINDOW-1n, usd:ICP}).action.reason, 'cooldown');
  assert.equal(plan(state, {...tick, now:WINDOW, usd:ICP}).action.spend, ICP);
  assert.equal(plan(fresh(ICP), tick).action.amount, ICP-FEE);
  assert.equal(plan(fresh(0n), tick).action.reason, 'empty');
});

test('manual burns count against the automatic meter even across routes and midnight', () => {
  let s = spend(fresh(), {...manual, amount:400n*ICP}, 1n);
  s = spend(s, {...tick, ledger:'b', now:2n}, 1n);
  assert.equal(s.spent, 500n*ICP);
  assert.equal(plan(s, {...tick, now:WINDOW+2n}).action.reason, 'daily cap');
  s = spend(s, {...manual, now:3n}, 2n);
  assert.equal(s.spent, 501n*ICP);
  assert.equal(plan(s, {...tick, now:DAY-1n}).action.reason, 'daily cap');
  assert.equal(spend(s, {...tick, now:DAY}, 3n).spent, 100n*ICP);
  const delayed = plan(s, {...manual, now:DAY-1n}).state;
  const ambiguous = transfer(delayed, {...accepted, kind:'lost', created:DAY-1n, now:DAY});
  assert.equal(ambiguous.spent, ICP);
  assert.equal(plan(ambiguous,{...tick,now:2n*DAY}).action.kind,'idle');
});

test('lost transfer stays charged until a matching receipt, despite a late refusal', () => {
  const {state,action} = plan(fresh(), manual);
  const s = transfer(state, {...accepted, kind:'unknown'});
  assert.equal(s.spent, ICP);
  assert.equal(s.routes[0].balance, 999n*ICP);
  assert.equal(transfer(s, {...accepted, kind:'refused'}), s);
  for (const input of [{...tick, now:DAY}, {...manual, ledger:'b', now:DAY}])
    assert.equal(plan(s, input).state, s);
  const proof = {...action, block:8n};
  for (const k of ['ledger','from','to','subaccount','amount','fee','memo','created','block'])
    assert.equal(prove(s, {...proof,[k]:null}, 3n), s, k);
  const pending = prove(s, proof, 3n);
  assert.equal(pending.active.phase, 'pending');
  assert.equal(pending.spent, ICP);
  assert.equal(prove(pending, proof, 3n), pending);
});

test('lost notifications retry on the pinned block before headroom checks and alert after an hour', () => {
  const s = transfer(plan(fresh(),manual).state, accepted);
  for (const kind of ['processing','transport']) assert.equal(notified(s, {...minted, kind}), s);
  const healthy = {...tick, ledger:'b', now:3600n*SECOND+2n, cycles:9_000_000_000_000n};
  const retry = plan(s,healthy);
  assert.deepEqual(retry.action,{kind:'notify', ledger:'a', block:0n, alert:false});
  assert.equal(plan(retry.state, healthy).action.kind, 'idle');
  assert.equal(plan(retry.state, {...healthy,now:healthy.now+WINDOW}).action.alert, true);
  assert.equal(plan(s, {...manual,kind:'retry',caller:'visitor'}).action.kind,'idle');
  const ended = notified(s, {...minted, kind:'terminal'});
  assert.deepEqual(ended.review, [s.active]);
  assert.equal(ended.active, null);
  assert.equal(ended.routes[0].balance, 999n*ICP);
  assert.equal(notified(ended, minted), ended);
  assert.deepEqual([ended.cycles, ended.gross], [0n,0n]);
});

test('delayed successes cannot erase a second pending transfer at the same block on another ledger', () => {
  const s = spend(fresh(),manual,0n);
  const next = plan(s, {...manual,ledger:'b',now:5n});
  const pending = transfer(next.state,{...accepted,ledger:'b',created:5n,now:6n});
  assert.equal(notified(pending,minted),pending);
  const done = notified(pending,{...minted,ledger:'b',cycles:17n});
  assert.deepEqual([done.cycles,done.gross,done.counted.length],[28n,2n*ICP,2]);
  const later = plan(done,{...manual,now:9n});
  assert.equal(transfer(later.state,accepted),later.state);
  const stale = transfer(later.state,{...accepted,created:9n,now:10n});
  assert.equal(stale.active.phase,'ambiguous');
  assert.equal(notified(stale,minted),stale);
});
