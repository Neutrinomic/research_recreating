// J10, two real ranges in one bucket, income read against a resting order.
import assert from 'node:assert/strict';
import {market, pulse} from './automation.mjs';
import {waitFor} from './rehearse.mjs';
export {args} from './chunked.mjs';

export async function seed(ctx) {
  const {pic,desk,taker} = await market(ctx,false,true);
  const position = id => desk('position',id);
  // Generated Wire records use null prototypes. Compare every decoded field.
  const batch = async (ids, reader = desk) => structuredClone(await reader('batch_income',ids));
  const before = await Promise.all([desk('metadata'),desk('balances'),position(1n),position(2n)]);
  const empty = {code:0,total0:0n,total1:0n,rows:[]};
  const item = (id,amount1=0n) => ({id,amount0:0n,amount1});
  assert.deepEqual(await batch([]),empty);
  assert.deepEqual([before[2].income0,before[3].income0],[0n,0n]);
  assert.deepEqual([before[2].income1,before[3].income1],[8n,8n]);
  const expected = {code:0,total0:0n,total1:16n,rows:[item(2n,8n),item(99n),item(1n,8n)]};
  assert.deepEqual(await batch([2n,99n,1n]),expected);
  assert.deepEqual(await batch([2n,2n,99n,1n,1n]),expected);
  assert.deepEqual(await batch([2n,99n,1n],taker),expected);
  assert.deepEqual(await batch(Array(64).fill(1n)),{...empty,total1:8n,rows:[item(1n,8n)]});
  assert.deepEqual(await batch(Array(65).fill(1n)),{...empty,code:1});
  assert.deepEqual(await Promise.all([desk('metadata'),desk('balances'),position(1n),position(2n)]),before);
  // Querying before a worker exit must not realize or duplicate fees.
  for(let i=0;i<8 && (await desk('balances')).high<7n;i++) await pulse(pic);
  for(const id of [6n,7n]) {
    const row = await waitFor(pic,desk,id);
    assert.equal(row.refund.gross,3044n);
    assert.equal(row.refund.state,4);
  }
  assert.deepEqual(await batch([2n,1n,99n]),{...empty,rows:[item(2n),item(1n),item(99n)]});
  console.log('Two positions earned 8 each. Duplicate, absent and closed IDs, size limits and two automatic payouts verified.');
}
