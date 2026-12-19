// D-21 design fixtures. Compare the desk's native arithmetic with the
// independently specified TLA+ cases before exposing direct budget orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pricing} from '../../exchange/client/amounts.mjs';

const scale = decimals => 10n ** BigInt(decimals+2);
const target = (cash, price, decimals) => cash * 1000n / 1001n * scale(decimals) / price;
const lot = (q, p, d) => {
  const {gross,maker,taker} = pricing(q,p,d);
  const vault = (maker+taker)/2n;
  return [q,gross,taker,maker,vault,maker+taker-vault];
};
const total = (...items) => items.reduce((a,b) => a.map((n,i) => n+b[i]));

test('model receipts agree with native price and token scales', () => {
  // 50 atoms of quote per 100 base atoms in the model. The same ratio
  // represents different human prices across ledgers.
  for (const decimals of [8, 18, 9]) {
    const price = p => p * (scale(decimals)/100n);
    const slice = (n,p) => lot(n,price(p),decimals);
    const head = total(slice(2500n,50n),slice(7500n,50n));
    assert.deepEqual(head,[10000n,5000n,4n,1n,2n,3n]);
    const cash = 6903n;
    const last = target(cash-head[1]-head[2],price(51n),decimals);
    assert.equal(last,3719n);
    const walk = total(head,slice(last,51n));
    assert.deepEqual(walk,[13719n,6896n,5n,1n,2n,4n]);
    assert.equal(cash-walk[1]-walk[2],2n);
    // Conservative sizing can reject a higher minimum even when a
    // different policy could spend the last two atoms of the budget.
    const larger = total(head,slice(3723n,51n));
    assert.ok(walk[0]<13720n && larger[0]>=13720n);
    assert.equal(cash-larger[1]-larger[2],0n);
    const full = target(cash,price(62n),decimals);
    assert.equal(full,11122n);
    assert.deepEqual(total(head,slice(full-head[0],51n)),[11122n,5572n,4n,1n,2n,3n]);
    const sale = total(head,slice(12003n-head[0],49n));
    assert.deepEqual(sale,[12003n,5981n,4n,1n,2n,3n]);
    assert.equal(sale[1]-sale[2],5977n);
    assert.throws(()=>slice(1n,51n),/less than one/);
  }
});

test('original ICP budget walk and capped FOK leave different change', () => {
  const cash = 1000000000n, cap = 625000000n;
  const first = lot(5000000000n,500000000n,8);
  const left = cash-first[1]-first[2];
  assert.equal(left,749750000n);
  const next = target(left,508000000n,8);
  const walk = total(first,lot(next,508000000n,8));
  assert.deepEqual(walk.slice(0,3),[19744114153n,999000998n,999000n]);
  assert.equal(cash-walk[1]-walk[2],2n);
  const full = target(cash,cap,8);
  const fok = total(first,lot(full-first[0],600000000n,8));
  assert.deepEqual(fok.slice(0,3),[15984015984n,909040959n,909040n]);
  assert.equal(cash-fok[1]-fok[2],90050001n);
  assert.ok(pricing(walk[0],cap,8).hold>cash);
  assert.ok(pricing(full,cap,8).hold<=cash);
});

test('cap sizing preserves the fee-inclusive budget at rounding boundaries', () => {
  for (const d of [8,9,18]) {
    for (const cash of [1n,2n,999n,1000n,1001n,1002n,1999n,2000n,2001n,10n**18n,10n**28n]) {
      for (const cap of [1n,51n,500000000n,scale(d)-1n,scale(d),scale(d)+1n,10n**26n]) {
        const q = target(cash,cap,d);
        const worst = (q*cap+scale(d)-1n)/scale(d);
        assert.ok(worst+(worst+999n)/1000n<=cash);
        if (q>10n**28n || q*cap<scale(d)) {
          assert.throws(()=>pricing(q,cap,d));
        } else {
          assert.ok(pricing(q,cap,d).hold<=cash);
        }
      }
    }
  }
});
