// J-04. The destination maker removes part of the reviewed depth before
// submission, then the browser loses the exchange's committed response.
import assert from 'node:assert/strict';
import {alice, bo} from '../test/ledgers.mjs';

export async function verifySwapChange({ctx, desk, page, click, fill, select, read, confirm, ready, calls, loseNext}) {
  await select('user', 'Alice');
  const [usd, btc, , icp] = desk.peers;
  const as = (who, ...args) => ctx.callAs(who, ctx.baseline, ...args);
  const wallet = async who => (await as(who, 'wallet')).assets;
  const book = (who, p) => as(who, 'book', p.asset);
  const sold = icp.unit / 10n, bought = btc.unit / 20n;
  const price = 100n * 100_000_000n;
  const small = btc.unit / 50n, removed = bought - small;
  const first = 9_007_199_254_743_000n;
  const bid = first+2n, keep = first+3n, cancel = first+4n, restore = first+5n;

  async function fund(who, peer, amount, key) {
    const block = await peer.push(who, amount, key);
    assert.equal(await as(who, 'claim_push', peer.asset, amount, key, block), 0);
  }
  await fund(alice, icp, sold, first);
  await fund(bo, btc, bought, first+1n);
  const aliceStart = await wallet(alice), boStart = await wallet(bo);
  assert.ok(aliceStart[icp.asset].free >= sold);
  assert.ok(boStart[btc.asset].free >= bought);
  assert.ok(boStart[usd.asset].free >= 10_010_000n, 'Bo can reserve the full ICP bid including fees');
  const peers = [usd, icp, btc];
  const ledgers = () => Promise.all(peers.map(async p => [await p.reserve(), (await p.blocks()).length]));
  const backing = await ledgers();

  const post = async (peer, key, side, amount) => {
    assert.equal(await as(bo, 'order', peer.asset, key, side, amount, price, 0, 0n), 0);
  };
  await post(icp, bid, 0, sold);
  await post(btc, keep, 1, small);
  await post(btc, cancel, 1, removed);

  // The executable prices and quantities are known from the actual funded
  // orders. One 0.1 ICP sale nets 9.99, two ckBTC purchases cost 5.005.
  async function verifyDepth(wanted) {
    const source = await book(bo, icp), target = await book(bo, btc);
    const bids = source.bids.filter(l => l.price >= price);
    const asks = target.asks.filter(l => l.price <= price);
    assert.deepEqual(bids.map(l => [l.price,l.amount]), [[price,sold]]);
    assert.deepEqual(asks.map(l => [l.price,l.amount]), [[price,wanted]]);
    const sourceRow = source.orders.find(o => o.key === bid);
    assert.deepEqual([sourceRow.status,sourceRow.held,sourceRow.remaining], [1,10_010_000n,sold]);
    const covered = target.orders.filter(o => o.status === 1 && o.side === 1 && o.price === price);
    assert.equal(covered.reduce((n, o) => n + o.held, 0n), wanted);
  }
  await verifyDepth(bought);
  const start = calls.length;
  const writes = () => calls.slice(start).filter(i => ['swap','order','replace'].includes(i.type));
  await select('market', String(icp.asset));
  if (!await page.locator('#swapDetail').evaluate(el => el.open)) {
    await page.locator('#swapDetail summary').click();
  }
  await select('target', String(btc.asset));
  await fill('sellAmount', '0.1');
  await fill('floor', '100');
  await fill('buyAmount', '0.05');
  await fill('ceiling', '100');
  await page.waitForFunction(() => document.getElementById('targetDepth').textContent.includes('0.05 ckBTC'));
  assert.match(await read('targetDepth'), /Best observed ckBTC ask.*100 ckUSDC/);
  assert.match(await read('swapEstimate'), /Surplus .4\.985 ckUSDC/);
  await click('reviewSwap');
  assert.match(await read('heading'), /Swap ICP for ckBTC/);
  assert.match(await read('terms'), /Estimated surplus 4\.985 ckUSDC/);
  const terms = await page.locator('#terms dt').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(el => [el.textContent, el.nextElementSibling.textContent])));
  const key = terms['Request key'], buyKey = terms['Buy request key'];
  assert.match(key, /^[1-9]\d*$/);
  assert.match(buyKey, /^[1-9]\d*$/);
  assert.notEqual(key, buyKey);
  assert.equal(writes().length, 0);

  // Cancel only the second ask. The first would still support a partial
  // purchase, so either a source-only fill or a partial route would be wrong.
  assert.equal(await as(bo, 'cancel', cancel), 0);
  await verifyDepth(small);
  const thinMaker = await wallet(bo);
  const fills = async () => Promise.all([alice, bo].flatMap(who =>
    [icp, btc].map(async p => (await book(who, p)).fills)));
  const priorFills = await fills();
  loseNext('swap');
  await confirm();
  assert.equal(writes().length, 1);
  const [sent] = writes();
  assert.deepEqual(sent, {type:'swap',user:'Alice',key,token:icp.asset,amount:String(sold),
    price:String(price),target:btc.asset,buyKey,buyAmount:String(bought),buyPrice:String(price),
    deadline:sent.deadline});
  assert.ok((await read('pending')).includes(key));
  assert.ok(await page.locator('#reviewSwap').isDisabled());
  assert.deepEqual(await wallet(alice), aliceStart);
  assert.deepEqual(await wallet(bo), thinMaker);
  await verifyDepth(small);

  // Restore executable depth before reloading. A retry as a new order would
  // now fill, so check both the request log and the original owner receipts.
  await post(btc, restore, 1, removed);
  await verifyDepth(bought);
  const restored = await wallet(bo);
  await page.reload();
  await select('user','Alice');
  assert.ok((await read('pending')).includes(key));
  assert.ok(await page.locator('#reviewSwap').isDisabled());
  await click('check');
  await ready();
  assert.match(await read('status'), /Swap cancelled\. Neither leg filled/);
  assert.ok(await page.locator('#recovery').isHidden());

  for (const [peer, id, linked, side, amount] of [[icp,key,buyKey,1,sold],[btc,buyKey,key,0,bought]]) {
    if (peer === btc) await select('market', String(peer.asset));
    assert.equal(await page.locator('#market').inputValue(), String(peer.asset));
    const matches = (await book(alice, peer)).orders.filter(o => o.key === BigInt(id));
    assert.equal(matches.length, 1);
    const [row] = matches;
    assert.deepEqual([row.route_peer,row.side,row.amount,row.price,row.deadline_ns,row.kind,row.status,
      row.filled,row.remaining,row.gross,row.fee,row.held],
      [BigInt(linked),side,amount,price,BigInt(sent.deadline),2,5,0n,amount,0n,0n,0n]);
    const shown = page.locator('#rows .datarow').filter({hasText:'Key '+id});
    assert.equal(await shown.count(), 1);
    assert.match(await shown.innerText(), /Killed/);
  }
  assert.deepEqual(writes(), [sent], 'checking a lost reply must never submit another order');
  assert.deepEqual(await fills(), priorFills);
  assert.deepEqual(await wallet(alice), aliceStart);
  assert.deepEqual(await wallet(bo), restored);
  await verifyDepth(bought);
  for (const id of [bid,keep,restore]) assert.equal(await as(bo, 'cancel', id), 0);
  assert.deepEqual(await wallet(bo), boStart);
  assert.deepEqual(await ledgers(), backing);
}
