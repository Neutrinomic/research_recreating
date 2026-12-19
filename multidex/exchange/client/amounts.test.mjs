import test from 'node:test';
import assert from 'node:assert/strict';
import {atoms, bidHold, display, pricing} from './amounts.mjs';

test('round trip the five native token scales and E8 prices without floats', () => {
  for (const places of [6, 8, 9, 18]) {
    for (const n of [1n, 10n ** BigInt(places), 1234567890123456789n, (1n << 128n) - 1n]) {
      assert.equal(atoms(display(n, places), places), n);
    }
    assert.equal(display(0n,places), '0');
  }
  assert.equal(atoms('0.000000000000000001',18),1n);
  assert.equal(display('1205001000',6),'1205.001');
});

test('reject ambiguous amounts and requests that would need silent rounding', () => {
  for(const input of ['0','00.1','-4','+1','1e-2','.1','5.','1,000','2 3','1.0000001',
    '0.0000000','NaN','Infinity',display(1n << 128n,6)]) {
    assert.throws(()=>atoms(input,6), input);
  }
  assert.throws(()=>pricing(1n,1n,8));
});

test('round each bid reserve and its fee up, while actual fees round down', () => {
  assert.deepEqual(pricing(atoms('2',8),atoms('101',8),8),{
    gross:202_000_000n,hold:202_202_000n,maker:101_000n,taker:202_000n,
  });
  assert.deepEqual(pricing(atoms('0.001000000000000001',18),atoms('1',8),18),{
    gross:1000n,hold:1003n,maker:0n,taker:1n,
  });
});

test('a closed bid can return a hold below the minimum size of a new order',()=>{
  for(const decimals of [8,9,18]){
    const scale=10n**(BigInt(decimals)+2n);
    for(const n of [0n,1n,scale-1n,scale,scale+1n,1000n*scale+1n]){
      const upper=(n+scale-1n)/scale;
      assert.equal(bidHold(n,1n,decimals),upper+(upper+999n)/1000n);
      if(n<scale)assert.throws(()=>pricing(n,1n,decimals));
    }
  }
});

test('maximum withdrawal excludes the fee and every amount already reserved', async () => {
  const {withdrawable} = await import('./amounts.mjs');
  for(const [decimals,fee] of [[6,1000n],[8,10n],[18,2_000_000_000_000n],[8,10_000n],[9,5_000n]]){
    const row={decimals, fee:String(fee),held:'77777',locked:'999999999'};
    for (const free of [0n,fee-1n,fee,fee+1n,10n**BigInt(decimals)+1n]){
      const amount=withdrawable({...row,free:String(free)});
      assert.equal(amount, free>fee?free-fee:0n);
      if(amount)assert.equal(atoms(display(amount,decimals),decimals)+fee,free);
    }
  }
});
