// Match J5 evidence in one complete, unarchived local ICRC-3 ledger.
// The caller accounts for ordinary transfers and checks every pool debit.
import {Assert} from 'node:assert';

const assert = new Assert({strict:true,skipPrototype:true});
const UNKNOWN = 2, PAID = 3, REFUSED = 4;
const HOUR = 3_600_000_000_000n;
const hex = raw => Buffer.from(raw).toString('hex');
const nat64 = n => typeof n === 'bigint' && n >= 0n && n < (1n << 64n);
const principal = p => p instanceof Uint8Array && p.length>0 && p.length<=29 &&
  !(p.length===1 && p[0]===4);

function map(value) {
  assert.ok(Array.isArray(value?.Map) && Object.keys(value).length===1,'invalid ICRC-3 map');
  const fields = Object.create(null);
  for (const pair of value.Map) {
    assert.ok(Array.isArray(pair) && pair.length===2 && typeof pair[0]==='string','invalid ICRC-3 field');
    const [key,field] = pair;
    assert.ok(!Object.hasOwn(fields,key),'duplicate ICRC-3 field');
    fields[key] = field;
  }
  return fields;
}

function memoOf({slot,status}) {
  const memo = Buffer.alloc(24);
  memo.write('rsxback1');
  memo.writeBigUInt64BE(BigInt(slot),8);
  memo.writeBigUInt64BE(status.id,16);
  return Uint8Array.from(memo);
}

function validate({slot,owner,status,sent_at},pool) {
  // The 128 foreign slots precede a shared physical sequence for two
  // pair assets, each limited to 65,536 keys.
  assert.ok(Number.isInteger(slot) && slot>=0 && slot<128+2*65536,'invalid recovery slot');
  assert.ok(principal(owner) && hex(owner)!==hex(pool),'invalid recovery owner');
  const {code,state,id,gross,fee,expires,block} = status;
  assert.ok(code===0 && [UNKNOWN,PAID,REFUSED].includes(state),'unresolved recovery dispatch');
  assert.ok([id,gross,fee,expires].every(nat64) && id>0n && gross>fee && expires>0n,
    'invalid recovery terms');
  assert.deepEqual(status,{code,state,id,gross,fee,expires,block},'invalid recovery status');
  if (state===PAID) {
    assert.ok(nat64(block?.some),'missing recovery block');
    assert.deepEqual(block,{some:block.some});
  } else assert.equal(block,null,'unexpected recovery block');
  if (state===UNKNOWN) {
    assert.ok(nat64(sent_at) && sent_at>0n && sent_at<expires && expires-sent_at<=HOUR,
      'invalid recovery send time');
  } else assert.equal(sent_at,null,'unexpected terminal recovery timestamp');
}

function verify(block,tx,pool,row,memo) {
  const {owner,status:{gross,fee,expires},sent_at} = row;
  const {btype,ts,phash} = block;
  assert.deepEqual(btype,{Text:'1xfer'},'recovery needs an ICRC-1 transfer');
  assert.ok(nat64(ts?.Nat),'missing ledger timestamp');
  assert.deepEqual(ts,{Nat:ts.Nat});
  assert.ok(Object.keys(block).every(k => ['btype','ts','tx','phash'].includes(k)),
    'unexpected recovery block field');
  if (Object.hasOwn(block,'phash')) {
    assert.ok(phash?.Blob instanceof Uint8Array && phash.Blob.length===32,'invalid prior block hash');
    assert.deepEqual(phash,{Blob:phash.Blob});
  }
  // Admission expiry constrains created_at_time. A ledger may record the
  // transaction later. An open UNKNOWN row also exposes its exact send time.
  const at = tx.ts?.Nat;
  assert.ok(nat64(at) && at>0n && at<=ts.Nat && at<expires && expires-at<=HOUR,
    'recovery outside signed time window');
  if (sent_at!==null) assert.equal(at,sent_at,'recovery send time changed');
  const staging = new Uint8Array(32);
  staging[0] = owner.length;
  staging.set(owner,1);
  assert.deepEqual(tx,{
    op:{Text:'xfer'},from:{Array:[{Blob:pool},{Blob:staging}]},to:{Array:[{Blob:owner}]},
    amt:{Nat:gross-fee},fee:{Nat:fee},memo:{Blob:memo},ts:{Nat:at},
  },'recovery transfer mismatch');
}

export function returnBlocks(rows,ledgerBytes,poolBytes,blocks,used) {
  assert.ok(principal(ledgerBytes) && principal(poolBytes) && hex(ledgerBytes)!==hex(poolBytes),
    'invalid recovery ledger or pool');
  assert.ok(Array.isArray(rows) && Array.isArray(blocks) && used instanceof Set);
  const expected = new Map(), owners = new Set(), slots = new Set();
  for (const row of rows) {
    assert.ok(principal(row.ledger),'invalid recovery ledger');
    if (hex(row.ledger)!==hex(ledgerBytes)) continue;
    validate(row,poolBytes);
    const key = hex(row.owner);
    assert.ok(!slots.has(row.slot) && !owners.has(key),'duplicate recovery key');
    slots.add(row.slot);
    owners.add(key);
    const memo = memoOf(row);
    expected.set(hex(memo),{row,memo,block:null});
  }
  if (!expected.size) return [];
  for (const [index,value] of blocks.entries()) {
    const block = map(value), tx = map(block.tx);
    if (!(tx.memo?.Blob instanceof Uint8Array)) continue;
    const match = expected.get(hex(tx.memo.Blob));
    if (!match) continue;
    // Another pool can legitimately allocate the same slot and ID.
    const source = tx.from?.Array?.[0]?.Blob;
    const spender = tx.spender?.Array?.[0]?.Blob;
    const ours = p => p instanceof Uint8Array && hex(p)===hex(poolBytes);
    if (!ours(source) && !ours(spender)) continue;
    const id = BigInt(index);
    const {row,memo} = match;
    assert.notEqual(row.status.state,REFUSED,'refused return has a transfer');
    assert.ok(match.block===null && !used.has(id),'reused or duplicate recovery evidence');
    if (row.status.state===PAID) assert.equal(row.status.block.some,id,'wrong recovery block');
    verify(block,tx,poolBytes,row,memo);
    match.block = id;
  }
  const result = [];
  for (const {row,block} of expected.values()) {
    assert.ok(row.status.state===REFUSED || block!==null,'missing recovery transfer');
    result.push({slot:row.slot,block});
  }
  // Do not partially consume evidence when a later row fails validation.
  for (const {block} of result) if (block!==null) used.add(block);
  return result;
}
