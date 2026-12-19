// Observation only. Never authorize a request with the normalized value.
// Both KEEP endpoints must first report the actual capacity at their own tip.
import assert from 'node:assert/strict';

const PREFIX = 32768, USERS = 4096, ORDINARY = 1_000_000, LIVE = 10_000, TRIES = 8;
const EXITS = 2*USERS*TRIES, EXTRA = 2*USERS*8 + 65536;
const MAX_ROWS = ORDINARY + LIVE + EXITS + EXTRA;
const LIMIT = 4_000_000n, PHYSICAL = LIMIT + 4n*BigInt(EXTRA);
const MAX_ID = (1n << 64n) - 1n, ID_CEILING = MAX_ID - BigInt(LIVE + 2*TRIES);

// book/capacity.rs, Expanded. Charge all unsettled rows even when another
// owner holds them. admission_capacity.pending counts caller funding only.
function globalRoom({admissions,pending_operations},height) {
  if(admissions < PREFIX) return PREFIX - admissions;
  const slack = 1_695_039n - height - 30n*BigInt(pending_operations);
  return Math.min(Math.max(0,ORDINARY-admissions),slack > 0n ? Number(slack/30n) : 0);
}

function bounded(value,max,name) {
  assert.ok(Number.isInteger(value) && value >= 0 && value <= max,name);
}

function rooms(health,records,modes) {
  assert.equal(health.max_records,PHYSICAL,'physical history limit');
  assert.equal(health.user_slots,USERS,'owner limit');
  bounded(health.admissions,MAX_ROWS,'admissions');
  bounded(health.users,Math.min(USERS,health.admissions),'owner count');
  bounded(health.pending_operations,health.admissions,'unsettled rows');
  bounded(modes,255,'mode count');
  assert.ok(typeof records === 'bigint' && records <= PHYSICAL &&
    records >= BigInt(health.admissions+modes),'history height');
  return [globalRoom(health,records),globalRoom(health,records-BigInt(modes))];
}

export function normalizeHealth(health,records,modes) {
  const [raw,normalized] = rooms(health,records,modes);
  assert.equal(health.ordinary_remaining,raw,'raw global capacity');
  health.ordinary_remaining = normalized;
}

export async function normalizeOwner(read,{health,limits},balances,known,request,attempts) {
  const {records,admissions,users} = health;
  const [raw,normalized] = rooms(health,records,limits.modes);
  assert.equal(health.ordinary_remaining,normalized,'normalized global capacity');
  assert.equal(limits.max_modes,255,'mode limit');
  assert.equal(limits.max_positions,LIVE,'position limit');
  const {high} = balances;
  assert.ok(typeof high === 'bigint' && high >= 0n && high <= MAX_ID,'ordinary high');
  assert.equal(known,high > 0n,'ordinary owner history');
  assert.ok(!known || users > 0,'missing owner account');
  assert.equal(request.next_request,high === MAX_ID ? MAX_ID : high+1n,'next request');
  assert.ok(Array.isArray(attempts) && attempts.length === 2,'both exit allowances');
  const extended = admissions >= PREFIX, full = users === USERS;
  for(const left of attempts) {
    bounded(left,TRIES,'exit allowance');
    if(!known || !extended) assert.equal(left,TRIES,'unexpected spent exit');
  }
  const eligible = known ? !extended || (high < ID_CEILING && attempts.every(x=>x === TRIES)) : !full;
  const remaining = eligible ? raw : 0;
  // This inventory accepts settled requests and ordinary refused-fee
  // withdrawals only. Neither has a pending funding call.
  const cap = await read('admission_capacity');
  assert.deepEqual({...cap},{admissions,records,extended,record_limit:LIMIT,
    max_ordinary:ORDINARY,owner_slots_full:full,pending:0,
    exit_attempts0:attempts[0],exit_attempts1:attempts[1],
    ordinary_remaining:remaining,exit_only:remaining === 0},'raw admission capacity');
  assert.equal(request.remaining,BigInt(remaining),'raw owner capacity');
  request.remaining = eligible ? BigInt(normalized) : 0n;
}
