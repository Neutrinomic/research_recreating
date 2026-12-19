import assert from 'node:assert/strict';

// SOL play margin, with real ingress identity boundaries, fee settlement,
// recovery of the original request, stale marks and isolated liquidation.
export async function margin({call,query,advance,users:{alice,bo,cy,admin}}) {
  const U = 100_000_000n;
  const price = 100n * U;
  const portfolio = (user=alice) => query(user,'margin_state');
  const pool = async () => (await portfolio()).pools[0];
  const wallet = () => query(alice,'state',0);
  const tick = async (value) => {
    await advance(1);
    assert.equal(await call(admin,'tick_market',0,0n,value),0);
  };
  const entry = (quantity,key,limit=price) =>
    call(alice,'margin_open',1,0,quantity,limit,0n,key);
  const fund = (amount,key) => call(alice,'margin_fund',1,amount,key);
  const close = key => call(alice,'margin_close',1,U,0n,key);
  assert.equal(await call(cy,'margin_create',1n),4);
  assert.equal(await call(admin,'margin_create',1n),14);
  assert.equal(await call(alice,'margin_create',1n),0);
  assert.equal(await call(alice,'margin_create',1n),0);
  assert.equal((await portfolio()).pools.length,1);
  assert.equal((await pool()).id,1);
  assert.equal(await call(bo,'margin_fund',1,10n*U,1n),8);
  assert.equal(await call(bo,'margin_withdraw',1,10n*U,1n),8);
  assert.deepEqual((await portfolio(bo)).pools,[]);
  assert.equal(await fund(9n*U,2n),5);
  assert.equal(await fund(50n*U,2n),0);
  assert.equal(await fund(50n*U,2n),0);
  assert.equal(await fund(51n*U,2n),10);
  assert.equal((await wallet()).cash,200n*U);
  assert.equal((await wallet()).score,0n,'internal transfer preserves equity');
  await tick(price);
  const preview=await query(alice,'margin_preview',1,0,U,price,0n);
  assert.deepEqual([preview.code,preview.borrow_asset,preview.borrow,preview.capacity],[0,0,50n*U,125_000_000n]);
  assert.equal(await entry(10n*U,3n),6);
  assert.equal((await pool()).cash,50n*U,'refused open leaves deposited collateral');
  assert.equal((await portfolio()).next_key,3n);
  assert.equal(await entry(U,3n,99n*U),0);
  assert.equal(await call(bo,'margin_cancel',1,3n,1n),8);
  assert.equal(await call(alice,'margin_cancel',1,3n,4n),9);
  assert.equal((await pool()).free_cash,0n);
  assert.equal((await pool()).cash_debt,0n);
  await tick(price);
  assert.equal((await pool()).orders[0].status,2);
  assert.equal(await call(alice,'margin_cancel',1,3n,4n),0);
  assert.equal((await pool()).cash_debt,0n);
  assert.equal(await entry(U,5n),0);
  await tick(price);
  const long=await pool();
  assert.deepEqual([long.size,long.cash_debt,long.fees,long.orders[0].status],[U,50n*U+U/10n,U/10n,3]);
  assert.equal((await wallet()).score,-U/10n);
  assert.equal(await fund(10n*U,6n),0);
  await advance(301);
  assert.equal((await portfolio()).fresh,false);
  assert.equal(await call(alice,'margin_withdraw',1,U,7n),17);
  assert.equal(await call(alice,'margin_repay',1,0,10n*U,7n),0);
  assert.equal((await pool()).cash,0n);
  assert.equal(await close(8n),0);
  assert.equal(await close(8n),0,'same consent after uncertain close response');
  assert.equal(await close(9n),7,'second independent protective request refused');
  await tick(price);
  const flat=await pool();
  assert.deepEqual([flat.size,flat.entry,flat.cash_debt,flat.orders[1].filled],[0n,0n,0n,U]);
  assert.equal(await call(alice,'margin_withdraw',1,flat.cash,9n),0);
  assert.equal((await pool()).cash,0n);
  assert.equal(await call(alice,'margin_create',1n),13,'evicted key cannot create another pool');
  assert.equal(await fund(50n*U,10n),0);
  assert.equal(await call(alice,'margin_open',1,1,U,0n,5_000_000n,11n),0);
  await tick(price);
  const short=await pool();
  assert.deepEqual([short.size,short.sol_debt,short.direction],[-U,U,2]);
  const before=await wallet();
  await tick(200n*U);
  const after=await pool();
  assert.ok(after.liquidated>0n && after.penalty>0n && after.written_off>0n);
  assert.deepEqual([after.size,after.sol_debt,after.cash_debt],[0n,0n,0n]);
  assert.equal((await wallet()).cash,before.cash,'no seizure outside the pool');

  // M-04. Use a second pool to isolate this signed episode from the
  // liquidation. One SOL is available on each side per price dispatch.
  assert.equal(await call(alice,'margin_create',12n),0);
  assert.equal(await call(alice,'margin_create',13n),7);
  assert.equal(await call(alice,'margin_fund',2,150n*U,13n),0);
  const position=async () => (await portfolio()).pools.find(p => p.id===2);
  const execute=async (key,side,lots,mark) => {
    await tick(mark);
    assert.equal(await call(alice,'margin_open',2,side,lots*U,mark,0n,key),0);
    for(let n=0n; n<lots; n++) await tick(mark);
    const p=await position();
    assert.equal(p.orders[0].filled,lots*U);
    return p;
  };
  await execute(14n,0,2n,100n*U);
  const increased=await execute(15n,0,1n,130n*U);
  assert.deepEqual([increased.size,increased.entry,increased.realized],[3n*U,110n*U,0n]);
  const reduced=await execute(16n,1,1n,120n*U);
  assert.deepEqual([reduced.size,reduced.entry,reduced.realized],[2n*U,110n*U,10n*U]);
  const reversed=await execute(17n,1,3n,90n*U);
  assert.deepEqual([reversed.size,reversed.entry,reversed.realized,reversed.episode],[-U,90n*U,-30n*U,2n]);
  assert.equal((await pool()).written_off,after.written_off,'pool 1 recovery was untouched');
}
