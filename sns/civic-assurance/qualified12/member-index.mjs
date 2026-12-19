// Reconcile the complete set of primary staking accounts with the indexed
// prefix, including the drained account, then check every minted block.
import {walletIndex} from './index.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {subaccount,key} from './launch.mjs';

export async function checkIndex(env,records,stake,exited,receipt,blocks,dir,wasm) {
  const {config:c,pic,buyers,advance,balance}=env;
  const api=walletIndex(pic,c);
  let ticks=0;
  while(await api.status()!==await api.length()) {
    assert.ok(++ticks<100,'index did not catch up');
    await advance(11n);await pic.tick(12);
  }
  assert.ok(await api.bound());
  const length=await api.length();
  assert.equal(length,BigInt(buyers.length)+35n);
  const started=performance.now();
  const expected=new Map();
  expected.set(key(Buffer.alloc(32)),c.reserve);
  for (const owner of buyers) {
    const s=subaccount('stake',owner);
    const value=owner===exited?0n:stake+(records.get(owner)?.amount??0n);
    expected.set(key(s),value);
  }
  const seen=new Set(),pending=[];
  let pages=0,after;
  for(;;) {
    const page=await api.subaccounts(c.governance,after);
    if(!page.length)break;
    assert.ok(++pages<1000);
    for(const bytes of page) {
      const k=key(bytes);
      assert.ok(!seen.has(k)&&expected.has(k),'unexpected CIV subaccount '+k);
      seen.add(k);
      pending.push(bytes);
    }
    after=page.at(-1);
  }
  assert.equal(seen.size,buyers.length+1);
  for(let i=0;i<pending.length;i+=24) {
    await Promise.all(pending.slice(i,i+24).map(async bytes=>{
      const actual=await api.indexedBalance(c.governance,bytes);
      assert.equal(actual,expected.get(key(bytes)));
      assert.equal(actual,await balance(c.token,c.governance,bytes));
    }));
  }
  const ms=performance.now()-started;
  const mints=new Set();
  for(const [owner,row] of records) {
    const a=await api.observe(c.governance,{bytes:Uint8Array.from(row.sub)});
    const b=await api.observe(owner);
    for(const p of [a,b]) {
      assert.equal(p.state,'synchronized');
      for(const entry of p.rows) if(entry.transaction.kind==='mint') mints.add(entry.id);
    }
    if(owner===exited) {
      assert.equal(b.rows[0].id,receipt.block.some);
      assert.equal(a.rows[0].id,receipt.block.some);
      assert.equal(a.live,0n);
    }
  }
  assert.deepEqual(mints,blocks);
  assert.equal(await api.length(),length);
  assert.equal(await api.status(),length);
  assert.ok(await api.bound());
  const summary={wasm,buyers:buyers.length,checked:seen.size,pages,mints:mints.size,
    blocks:Number(length),exit:Number(receipt.block.some),ticks,ms:Math.round(ms)};
  console.log('Wallet index reconciliation',JSON.stringify(summary));
  await writeFile(join(dir,'index.json'),JSON.stringify(summary,null,2));
}
