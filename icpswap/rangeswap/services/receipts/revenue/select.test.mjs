import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {selector} from './select.mjs';

const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));
const principal = hex => Principal.fromUint8Array(bytes(hex));
const blob = hex => ({Blob:bytes(hex)});
const account = hex => ({Array:[blob(hex)]});
const created = 0x1122334455667788n, max = (1n << 64n) - 1n;
const kinds = ['treasury','receiver'];
const payment = {service:principal('1101'),recipient:principal('2201'),id:1n,
  gross:60n,fee:3n,net:57n,created};
const memo = {
  treasury:'7273787472653031' + '0000000000000001' + '1122334455667788',
  receiver:'7273782d6665652d616374696f6e2d31' + '0000000000000001',
};
function block(kind, change={}) {
  const tx = {op:{Text:'xfer'},from:account('1101'),to:account('2201'),
    amt:{Nat:57n},fee:{Nat:3n},ts:{Nat:created},memo:blob(memo[kind]),...change};
  return {ts:{Nat:created+1n},tx:{Map:Object.entries(tx)}};
}

test('treasury and receiver ID 1 remain distinct even with identical parties and amounts',()=>{
  const candidates = kinds.map((kind,i)=>({id:BigInt(i),fields:block(kind)}));
  for (const [i,kind] of kinds.entries()) {
    const matches = selector({...payment,kind});
    assert.deepEqual(candidates.filter(({fields})=>matches(fields)).map(({id})=>id),[BigInt(i)]);
    const genesis = block(kind);
    genesis.tx.Map.reverse();
    assert.equal(matches({...genesis,btype:{Text:'1xfer'}}),true);
    assert.equal(matches(block(kind,{memo:blob('7273787265673031'+memo.treasury.slice(16))})),false);
  }
});

test('every byte of the service memo and nanosecond transfer timestamp must agree',()=>{
  for (const kind of kinds) {
    const matches = selector({...payment,kind});
    for (let i=0; i<24; ++i) {
      const changed = blob(memo[kind]);
      changed.Blob[i] ^= 1;
      assert.equal(matches(block(kind,{memo:changed})),false);
    }
    for (const hex of [memo[kind].slice(0,-2),memo[kind]+'00']) {
      assert.equal(matches(block(kind,{memo:blob(hex)})),false);
    }
    for (const ns of [created-1n,created+1n]) {
      assert.equal(matches(block(kind,{ts:{Nat:ns}})),false);
    }
  }
});

test('only the exact outgoing net transfer between default accounts qualifies',()=>{
  const zero = blob('00'.repeat(32));
  for (const kind of kinds) {
    const matches = selector({...payment,kind});
    for (const change of [{amt:{Nat:60n}},{amt:{Nat:56n}},{fee:{Nat:2n}},
      {from:account('2201'),to:account('1101')},{from:account('3301')},{to:account('3301')},
      {from:{Array:[blob('1101'),zero]}},{to:{Array:[blob('2201'),zero]}},
      {spender:account('1101')},{op:{Text:'approve'}}]) {
      assert.equal(matches(block(kind,change)),false);
    }
  }
});

test('malformed or ambiguous ICRC-3 values fail closed',()=>{
  const matches = selector({...payment,kind:'receiver'});
  const fields = block('receiver'), entries = fields.tx.Map;
  for (const change of [{ts:{Int:created}},{ts:{Nat:-1n}},{ts:null},{fee:{Nat:3n}},
    {btype:{Text:'2xfer'}},{btype:{Text:'1xfer',Nat:1n}},{tx:{Map:entries,Array:[]}},
    {tx:{Map:entries.slice(1)}},{tx:{Map:[entries[1],...entries.slice(1)]}},
    {tx:{Map:[null,...entries.slice(1)]}},{tx:{Map:[['op',{Text:'xfer'},0],...entries.slice(1)]}}]) {
    assert.equal(matches({...fields,...change}),false);
  }
  for (const change of [{op:{Text:'xfer',Blob:bytes('00')}},{amt:{Int:57n}},{amt:{Nat:57}},
    {fee:{Nat:3n,Int:3n}},{ts:{Int:created}},{memo:{Blob:[...bytes(memo.receiver)]}},
    {from:{Array:[null]}},{to:{Array:[]}},{extra:{Text:'extra'}}]) {
    assert.equal(matches(block('receiver',change)),false);
  }
  for (const bad of [null,undefined,{}]) assert.equal(matches(bad),false);
});

test('invalid scopes and inconsistent payment totals cannot start a scan',()=>{
  for (const change of [{kind:'approval'},{id:0n},{id:1},{id:max+1n},{created:-1n},
    {created:max+1n},{gross:max+1n,net:max-2n},{gross:3n,net:0n},{fee:-1n,net:61n},
    {fee:3},{net:60n},{recipient:payment.service},{service:Principal.anonymous()},
    {recipient:Principal.managementCanister()}]) {
    assert.throws(()=>selector({...payment,kind:'treasury',...change}),/revenue|recipient/i);
  }
});

test('full-width IDs, zero fees and large transfers stay exact after the caller changes inputs',()=>{
  for (const kind of kinds) {
    const input = {...payment,kind,id:0x0102030405060708n,gross:max,net:max,fee:0n,
      service:principal('1101'),recipient:principal('2201')};
    const matches = selector(input);
    input.service.toUint8Array().fill(0);
    input.recipient.toUint8Array().fill(0);
    input.id = 1n;
    const expected = memo[kind].replace('0000000000000001','0102030405060708');
    const totals = {amt:{Nat:max},fee:{Nat:0n}};
    assert.equal(matches(block(kind,{...totals,memo:blob(expected)})),true);
    assert.equal(matches(block(kind,totals)),false);
  }
});
