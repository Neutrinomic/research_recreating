// Optional full-capacity V2 to V3 transition. Use the same V2 admissions,
// ledger evidence, page digests and complete exit sweep as growth-scale.
import assert from 'node:assert/strict';
import {client,digest} from './wallet.mjs';
import {settle} from './growth-scale.mjs';
export {args,seed} from './growth-scale.mjs';

const MAX = (1n << 64n)-1n;

function methods(image) {
  const {types,methods,...header} = image.descriptor;
  function expand(item) {
    if (Array.isArray(item)) return item.map(expand);
    if (!item || typeof item !== 'object') return item;
    if (item.k === 'ref') {
      assert.ok(Object.hasOwn(types,item.name));
      return expand(types[item.name]);
    }
    return Object.fromEntries(Object.entries(item).map(([k,v])=>[k,expand(v)]));
  }
  const byName = new Map(methods.map(m=>[m.name,expand(m)]));
  assert.equal(byName.size,methods.length);
  return [expand(header),byName];
}

export async function verify(ctx) {
  const {pic,canisterId,baseline,current,state} = ctx;
  assert.equal(digest(baseline.wasm),baseline.wasmSha256);
  assert.equal(digest(current.wasm),current.wasmSha256);
  assert.notEqual(current.wasmSha256,baseline.wasmSha256);
  const [before,old] = methods(baseline), [after,next] = methods(current);
  assert.deepEqual(after,before);
  assert.equal(old.size,55);
  for (const [name,method] of old) assert.deepEqual(next.get(name),method,name);
  assert.deepEqual([...next.keys()].filter(k=>!old.has(k)).sort(),
    ['exit_receipt','exit_status','reconcile_exit','withdraw_exit']);
  assert.deepEqual([state.full.owners,state.full.rights,state.full.records],[1024,1024,33802n]);
  const {owners,ledger,bank,expires} = state;
  const caller = image => client(pic,canisterId,image.wire,owners[0].who);
  const prior = caller(baseline), live = caller(current);
  assert.deepEqual(await prior('growth_capacity'),state.full);
  const status = async () => (await live('exit_status')).some;
  const held = await status();
  assert.deepEqual([held.high,held.rights,held.remaining,held.protected,held.shared],
    [MAX-5n,1,4,16,5600]);
  assert.notEqual(held.code,0);
  let checked = false;
  const summary = await settle(ctx,async pending => {
    const s = await status();
    assert.deepEqual([s.high,s.remaining,s.pending,s.available,s.rights],[MAX,0,1,0n,0]);
    assert.notEqual(s.code,0);
    const history = (await live('growth_capacity')).records;
    assert.deepEqual(await prior('operation',MAX),pending);
    assert.deepEqual(await prior('move_funds',MAX,3,8n,2n,expires),pending);
    assert.equal(await prior('reconcile_at',MAX,0n),false);
    const tx = ['withdraw_exit',s.owner,s.next_sequence,s.ledger,8n,s.fee,
      s.revision,s.anchor,s.now+240_000_000_000n];
    assert.notEqual((await live(...tx)).code,0);
    assert.equal((await live('exit_receipt',1)).code,8);
    assert.equal((await prior('growth_capacity')).records,history);
    checked = true;
  });
  assert.ok(checked);
  const receipt = await prior('operation',MAX);
  assert.equal(receipt.block.some,ledger);
  assert.deepEqual(await live('operation',MAX),receipt);
  const final = await status();
  assert.deepEqual([final.high,final.pending,final.available,final.next_sequence,final.allowance],
    [MAX,0,0n,1,5616]);
  assert.equal(await bank.balance(canisterId),0n);
  assert.equal((await prior('growth_capacity')).records,36880n);
  console.log('REGISTRY_MIGRATION '+JSON.stringify({baseline:baseline.wasmSha256,
    candidate:current.wasmSha256,methods:old.size,rights:state.full.rights,
    finalBlock:String(ledger),oldClientObservedPending:checked,finalBalance:'0'}));
  return 'The original V2 client read and replayed the pending final withdrawal. '+summary;
}
