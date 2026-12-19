// Check raw Q96 floors without converting liquidity or prices to Number.
import assert from 'node:assert/strict';
import test from 'node:test';
import {bookOf,principal} from './order-inventory.mjs';
import {sqrtAtTick} from '../../test/wallet/prices.mjs';

const Q = 1n<<96n, W = 1n<<64n;
const limbs = n => [n%W,n/W];
const same = (actual,expected,label) => assert.deepEqual(actual,expected,label);
const range = {lower:60,upper:180};
const market = {orders:true,tick:0,sqrt:[0n,1n<<32n,0n]};

test('a changing mix never replaces the locked placement input',()=>{
  const units=limbs(503033n);
  const x=sqrtAtTick(120);
  const current=principal(range,units,x);
  assert.ok(current.amount0>0n && current.amount1>0n);
  const p={...range,liquidity:units,id:7n,order:1n,limit:120,upper_order:true,placed:1n,state:1,
    principal0:current.amount0,principal1:current.amount1};
  const book=bookOf([p],{...market,tick:120,sqrt:[x%W,x/W,0n]},same);
  assert.deepEqual([book.upper[0].input0,book.upper[0].input1],[2999n,0n]);
  assert.throws(()=>bookOf([p],{...market,tick:180},same),/converted/);
  assert.throws(()=>bookOf([p],market,same),/current order principal/);
});

test('both Q96 amounts satisfy the floor inequalities up to 128-bit liquidity',()=>{
  for(const [lower,upper] of [[-887272,-887271],[-887272,887272],[-180,-60],[-1,1],[60,180],[887271,887272]]) {
    const a=sqrtAtTick(lower), b=sqrtAtTick(upper);
    for(const price of [a-1n,a,a+1n,(a+b)/2n,b-1n,b,b+1n]) {
      const x=price<a?a:price>b?b:price;
      for(const value of [1n,503033n,W-1n,W,W+1n,W*W-1n]) {
        const {amount0,amount1}=principal({lower,upper},limbs(value),price);
        const assertFloor=(n,d,r)=>assert.ok(r*d<=n && (r+1n)*d>n);
        assertFloor(value*(b-x)*Q,b*x,amount0);
        assertFloor(value*(x-a),Q,amount1);
      }
    }
  }
});

test('book order is stable for equal timestamps beyond the JS safe integer range',()=>{
  const start=1n<<62n;
  const rows=Array.from({length:64},(_,i)=>{
    const up=i%2===0;
    return {lower:up?60:-180,upper:up?180:-60,limit:up?120:-120,id:BigInt(i+1),
      order:start+BigInt(i),placed:start+20n,state:1,upper_order:up,
      principal0:up?2999n:0n,principal1:up?0n:2999n,liquidity:limbs(503033n)};
  });
  const result=bookOf([...rows].reverse(),market,same);
  assert.deepEqual(result.upper.map(x=>x.order),rows.filter(x=>x.upper_order).map(x=>x.order));
  assert.deepEqual(result.lower.map(x=>x.order),rows.filter(x=>!x.upper_order).reverse().map(x=>x.order));
  assert.throws(()=>bookOf([...rows,{...rows[0],id:65n,order:start+64n}],market,same),/capacity/);
  assert.throws(()=>bookOf([...rows,rows[0]],market,same),/duplicate/);
});

test('unknown worker state, malformed limbs and empty liquidity cannot certify an order',()=>{
  for(const state of [2,5,8,255]) assert.throws(()=>bookOf([{state}],market,same));
  for(const units of [[],[1n],[1n,2n,3n],[-1n,2n],[0n,0n],[1n,W],[1,0]]) {
    assert.throws(()=>principal(range,units,Q),/liquidity/);
  }
  assert.throws(()=>principal({lower:60,upper:60},[1n,0n],Q),/inverted/);
});
