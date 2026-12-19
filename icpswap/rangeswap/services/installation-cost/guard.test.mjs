import assert from 'node:assert/strict';
import test from 'node:test';
import {expected, inWindow, localOrigin, pins, review, singleAttempt} from './guard.mjs';

test('closed fixture accepts just the reviewed store, then empty',()=>{
  assert.equal(review(expected()),null);
  assert.equal(review(expected(true),true),null);
  assert.equal(review(expected(true)),'parts');
  assert.equal(review(expected(),true),'parts');
  assert.equal(review(null),'unknown');
});

test('missing or altered nested evidence always stops before authorization',()=>{
  for (const [k,v] of Object.entries(expected())) {
    const row=expected();
    delete row[k];
    assert.equal(review(row),k);
    if (v && typeof v === 'object') {
      for (const key of Object.keys(v)) {
        const change=expected();
        change[k][key]=null;
        assert.equal(review(change),k);
      }
    }
  }
  assert.equal(review({...expected(),extra:'surprise'}),'unexpected');
});

test('same count, repeated or substituted hashes are refused',()=>{
  const changed=expected(), repeated=expected(), reordered=expected();
  changed.parts[2]='00'.repeat(32);
  repeated.parts[3]=repeated.parts[1];
  reordered.release.ordered.reverse();
  assert.equal(review(changed),'parts');
  assert.equal(review(repeated),'parts');
  assert.equal(review(reordered),'release');
  assert.equal(review({...expected(),parts:[...expected().parts,'other']}),'parts');
});

test('wrong authority, version, dispatch or allocation never clears',()=>{
  const changes=[
    ['paused', r=>r.pool.paused=true],
    ['allocated', r=>r.pool.creation=1n],
    ['pool', r=>r.pool.inventory[1]=1n],
    ['candidate',r=>r.candidate.approved=false],
    ['candidate',r=>r.candidate.target=pins.registry],
    ['job', r=>r.job.phase=4],
    ['job', r=>r.job.requester=pins.controller],
    ['controllers', r=>r.controllers.push(pins.controller)],
    ['registryControllers', r=>r.registryControllers=[]],
    ['poolVersion', r=>r.poolVersion++],
    ['registryVersion', r=>r.registryVersion++],
    ['poolWasm', r=>r.poolWasm=pins.registryWasm],
    ['registryWasm', r=>r.registryWasm=pins.poolWasm],
    ['release', r=>r.release.active=false],
    ['storeBytes', r=>r.storeBytes+=1n],
  ];
  for (const [field,change] of changes) {
    const r=expected();
    change(r);
    assert.equal(review(r),field);
  }
});

test('only literal loopback runner endpoints are admissible',()=>{
  assert.equal(localOrigin('http://127.0.0.1:33001'),true);
  for (const name of ['',1,null,'http://127.0.0.1:0','http://127.0.0.1:67000','http://localhost:3000',
    'http://127.0.0.1:4570/','https://127.0.0.1:3000','https://example.invalid:8000',
    'http://127.0.0.1:4532@example.invalid']) assert.equal(localOrigin(name),false);
});

test('both elapsed clocks must be finite and inside the window',()=>{
  assert.equal(inWindow(0,4999.9999),true);
  for (const n of [5000,-1,'1',NaN,Infinity,undefined]) {
    assert.equal(inWindow(1,n),false);
    assert.equal(inWindow(n,1),false);
  }
});

test('second attempt is consumed before or after a lost reply',async()=>{
  let sends=0, signal;
  const gate=new Promise(resolve=>{signal=resolve;});
  const once=singleAttempt(async()=>{sends++;await gate;throw Error('unknown');});
  const waiting=once();
  assert.deepEqual(await once(),{state:'refused',reason:'consumed'});
  signal();
  await assert.rejects(waiting,/unknown/);
  assert.deepEqual(await once(),{state:'refused',reason:'consumed'});
  assert.equal(sends,1);
});
