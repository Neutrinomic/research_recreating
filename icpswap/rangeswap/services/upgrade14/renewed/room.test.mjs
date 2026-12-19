import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeHealth,normalizeOwner} from './room.mjs';

const MAX = (1n << 64n)-1n;
function sample({records=32770n,modes=2,admissions=32768,users=2,pending=1,raw=55407,
                 personal=raw,high=42n,known=true,attempts=[8,8]}={}) {
  const health = {admissions,users,pending_operations:pending,user_slots:4096,
    max_records:4524288n,ordinary_remaining:raw};
  const limits = {max_positions:10000,max_modes:255,modes};
  const balances = {high};
  const request = {remaining:BigInt(personal),next_request:high === MAX ? MAX : high+1n};
  const capacity = {admissions,records,record_limit:4000000n,extended:admissions>=32768,
    ordinary_remaining:personal,max_ordinary:1000000,exit_only:personal===0,
    owner_slots_full:users===4096,pending:0,exit_attempts0:attempts[0],exit_attempts1:attempts[1]};
  const read = async (...args) => {
    assert.deepEqual(args,['admission_capacity']);
    return Object.assign(Object.create(null),capacity);
  };
  const normalize = () => normalizeHealth(health,records,modes);
  const owner = () => normalizeOwner(read,{health:{...health,records},limits},
    balances,known,request,attempts);
  return {normalize,owner,health,request,capacity,limits,balances};
}

async function check(input,global,personal=global) {
  const s = sample(input), original = structuredClone(s.capacity);
  s.normalize();
  assert.equal(s.health.ordinary_remaining,global);
  const next = s.request.next_request;
  await s.owner();
  assert.deepEqual(s.request,{remaining:BigInt(personal),next_request:next});
  assert.deepEqual(s.capacity,original);
  return s;
}

test('mode appends may cross or stay within a floor',async () => {
  await check({records:32769n,modes:1,raw:55408},55408);
  await check({},55408);
  await check({records:32771n,modes:3},55408);
  await check({records:33023n,modes:255,raw:55399},55408);
});

test('one last row of slack may disappear at the actual tip',async () => {
  await check({records:1694979n,modes:0,raw:1},1);
  const s = await check({records:1694980n,modes:1,raw:0},1);
  assert.equal(s.capacity.exit_only,true);
});

test('prefix, count exhaustion and physical journal saturation',async () => {
  await check({admissions:32767,raw:1},1);
  await check({admissions:999999,records:1000009n,raw:1},1);
  await check({admissions:1000000,records:1000010n,raw:0},0);
  await check({admissions:1206608,records:4524288n,raw:0},0);
  await check({records:4000001n,raw:0},0);
});

test('new and returning owners differ at the account limit',async () => {
  await check({known:false,high:0n},55408);
  await check({users:4096},55408);
  await check({users:4096,known:false,high:0n,personal:0},55408,0);
  await check({admissions:32767,users:4096,known:false,high:0n,raw:1,personal:0},1,0);
});

test('either spent exit or a reserved ID range suppresses only owner room',async () => {
  await check({high:MAX-10017n},55408);
  await check({high:MAX-10016n,personal:0},55408,0);
  for(const attempts of [[7,8],[8,7],[0,0]]) await check({attempts,personal:0},55408,0);
});

test('saturated next request does not replace the ordinary high watermark',async () => {
  for(const high of [MAX-1n,MAX]) {
    const s = await check({high,attempts:[0,Number(MAX-high)],personal:0},55408,0);
    assert.equal(s.request.next_request,MAX);
    assert.equal(s.balances.high,high);
  }
  const s = sample({high:MAX,personal:0});
  s.normalize();
  s.request.next_request++;
  await assert.rejects(s.owner(),/next request/);
});

test('global validation rejects stale or invalid cuts before mutation',() => {
  for(const input of [{raw:55408},{pending:0},{records:32769n},{records:4524289n},
    {records:32770},{admissions:1206609},{pending:32769},{users:4097},{modes:256},{modes:-1}]) {
    const s = sample(input), before = {...s.health};
    assert.throws(s.normalize,assert.AssertionError);
    assert.deepEqual(s.health,before);
  }
  for(const patch of [{max_records:4000000n},{user_slots:4095},{pending_operations:1.5}]) {
    const s = sample();
    Object.assign(s.health,patch);
    assert.throws(s.normalize,assert.AssertionError);
  }
});

test('every admission_capacity field is checked, including the unrounded height',async () => {
  for(const patch of [{records:32771n},{record_limit:4524288n},{max_ordinary:999999},
    {admissions:32769},{ordinary_remaining:55408},{pending:1},{extended:false},
    {exit_attempts0:7},{exit_attempts1:7},{owner_slots_full:true},{exit_only:true}]) {
    const s = sample();
    s.normalize();
    Object.assign(s.capacity,patch);
    await assert.rejects(s.owner(),/raw admission capacity/);
    assert.equal(s.request.remaining,55407n);
  }
});

test('owner projection must match authorized limits, history and both raw readings',async () => {
  for(const input of [{high:MAX+1n},{known:false},{high:0n},{attempts:[9,8]},
    {attempts:[8]},{known:false,high:0n,attempts:[7,8]},{personal:55408}]) {
    const s = sample(input);
    s.normalize();
    await assert.rejects(s.owner(),assert.AssertionError);
  }
  for(const [field,patch] of [['limits',{max_modes:254}],['limits',{max_positions:64}],
    ['health',{ordinary_remaining:55407}],['request',{remaining:55408n}]]) {
    const s = sample();
    s.normalize();
    Object.assign(s[field],patch);
    const before = {...s.request};
    await assert.rejects(s.owner(),assert.AssertionError);
    assert.deepEqual(s.request,before);
  }
});
