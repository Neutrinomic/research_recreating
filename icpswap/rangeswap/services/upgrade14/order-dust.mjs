// J13/J14. Carry three resting lower orders across an actual registered
// KEEP. Only one cancellation can pay a positive amount after the ICRC fee.
import {Assert} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, named, waitFor} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture, pull} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const MINT = 1, PLACE = 7, CANCEL = 8, RESTING = 1, CANCELED = 4;
const PAID = 4, DUST = 6;
const lower = -180, upper = -60, limit = -120;
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;

async function keep(host, f, source) {
  const directory = mkdtempSync(join(tmpdir(), 'rangeswap-dust-'));
  try {
    let plan;
    const open = () => coordinator(directory, host, id => id === 'dust' ? plan : null);
    plan = await open().review('dust', selection(f, source));
    await open().admit('dust');
    const status = await open().run('dust');
    assert.equal(status.tasks[0].stage, 'Done', JSON.stringify(status));
    assert.equal(status.confirmed, 1);
    assert.equal(status.tasks[0].revision, f.revision+1);
    return status;
  } finally { rmSync(directory, {recursive:true, force:true}); }
}

function history(orders, closed) {
  return {next:null, rows:orders.map(({placement, position, order, request}, i) => ({
    placement, position, order, limit, state:{some:i < closed ? CANCELED : RESTING},
    exit:i < closed ? {some:request} : null, settled:i < closed,
  }))};
}

export async function seed(ctx) {
  pocket(ctx); // Require loopback PocketIC before any fixture installation.
  assert.equal(ctx.baseline.wasmSha256, V5);
  const {pic} = ctx;
  const images = await releases('direct');
  const {source, destination} = images;
  const f = await fixture(ctx, images, {count:1, hold:false});
  const target = f.targets[0];
  const {id, creation, ledgers:[left, right]} = target;
  const owner = named('registered/dust');
  target.owners.push(owner);
  const old = client(pic, id, source.wire, owner);
  const current = client(pic, id, destination.wire, owner);
  const fees = {fee0:left.fee, fee1:right.fee, expires:await deadline(pic)};
  const command = (id, op, extra) => ({...fees, id, op, position:0n, lower:0, upper:0,
    desired0:0n, desired1:0n, liquidity:[], minimum0:0n, minimum1:0n, limit:0, order:0n,
    other:bytes(Principal.anonymous()), subaccount:[], ...extra});

  // The mint rounds up and the full burn rounds down in this range. Check
  // the one-unit difference in the live principal before placing each order.
  const amounts = [right.fee-1n, right.fee, right.fee+1n];
  const deposit = amounts.reduce((sum,n) => sum+n+1n, 0n);
  await pull(pic, source.wire, id, owner, right, fees, 1, 1n, deposit);
  const orders = [];
  for (const [i, gross] of amounts.entries()) {
    const order = BigInt(i+1), position = order+1n, placement = order*2n+1n;
    const mint = command(placement-1n, MINT, {lower, upper, desired1:gross+1n});
    assert.equal(await old('liquidity', mint), 0);
    await waitFor(pic, old, mint.id);
    const p = await old('position', position);
    assert.deepEqual([p.owner,p.principal0,p.principal1,p.income0,p.income1], [bytes(owner),0n,gross,0n,0n]);
    assert.equal(await old('liquidity', command(placement, PLACE, {position, limit})), 0);
    await waitFor(pic, old, placement);
    assert.deepEqual(await old('liquidity_receipt', placement),
      {position, order, state:RESTING, paid0:0n, paid1:0n});
    orders.push({order, position, placement, gross, request:7n+order});
  }
  await pic.tick(12);
  const resting = await old('limit_orders', true);
  assert.deepEqual(resting.lower.map(r => [r.order, r.position, r.limit, r.input0, r.input1]),
    orders.slice().reverse().map(r => [r.order,r.position,limit,0n,r.gross]));
  assert.deepEqual(await old('order_history', 0n, 32), history(orders,0));
  const prior = await old('operation_page', 0n, 32);
  const balance = await old('balances');
  assert.deepEqual(balance, {high:7n, available0:0n, available1:0n, reserved0:0n, reserved1:0n});
  const host = local(ctx, images, f);
  const before = await host.custody(id.toText());
  const start = await height(right), vault = await right.balance(id);
  assert.deepEqual([await left.balance(id),vault], [3000n,3500n+deposit]);
  const result = await keep(host, f, source);
  assert.equal((await f.govern('metadata')).changes, f.revision+1);
  assert.equal((await host.profile(id.toText(),String(creation))).digest, destination.wasmSha256);
  assert.deepEqual(await host.backups(id.toText()), []);
  assert.deepEqual(await host.custody(id.toText()), before);
  for (const read of [old,current]) {
    assert.deepEqual(await read('operation_page', 0n, 32), prior);
    assert.deepEqual(await read('limit_orders', true), resting);
    assert.deepEqual(await read('balances'), balance);
  }

  const exits = [];
  let credit = 0n;
  for (const [i, {order, position, request, gross}] of orders.entries()) {
    const paid = gross > right.fee;
    const cancel = command(request, CANCEL, {position, order, minimum1:gross});
    assert.equal(await old('liquidity', {...cancel, minimum1:gross+1n}), 7);
    assert.deepEqual(await current('order_history', 0n, 32), history(orders,i));
    assert.equal(await current('liquidity', cancel), 0);
    if (!paid) credit += gross;
    // The amount promised to the wallet is reserved at admission, even
    // though the two earlier dust credits together already exceed one fee.
    assert.deepEqual(await old('balances'),
      {...balance, high:request, available1:credit, reserved1:paid ? gross : 0n});
    const receipt = await waitFor(pic, current, request);
    const {output, refund} = receipt;
    assert.deepEqual([output.state, output.gross, output.block], [0,0n,null]);
    assert.deepEqual([refund.state,refund.gross,refund.fee,refund.block],
      [paid ? PAID : DUST,gross,right.fee,paid ? {some:start} : null]);
    for (const read of [old,current]) {
      assert.equal(await read('liquidity', cancel), 0); // Replay only.
      assert.equal(await read('liquidity', {...cancel, minimum1:gross+1n}), 2);
      assert.equal(await read('resume', request), false);
      assert.deepEqual(await read('operation', request), receipt);
      assert.deepEqual(await read('liquidity_receipt', request),
        {position, order, state:CANCELED, paid0:0n, paid1:gross});
      assert.deepEqual(await read('order_result', order), {request, position, state:CANCELED});
      assert.deepEqual(await read('order_history', 0n, 32), history(orders,i+1));
      assert.equal((await read('position', position)).id, 0n);
      assert.deepEqual(await read('positions', bytes(owner), 0n, 32), orders.slice(i+1).map(r=>r.position));
      assert.deepEqual(await read('balances'), {...balance, high:request, available1:credit});
      assert.equal(await read('verify_receipt', request, 2, paid ? start : start-1n), paid);
    }
    await pic.tick(12);
    const custody = await host.custody(id.toText());
    assert.deepEqual(custody[0], before[0]);
    if (!paid) assert.deepEqual(custody[1], before[1]);
    const net = paid ? gross-right.fee : 0n;
    assert.deepEqual([await height(right), await right.balance(id), await right.balance(owner)],
      [start+BigInt(paid), vault-(paid ? gross : 0n), net]);
    exits.push({request, position, order, gross, state:refund.state, credit, net, block:refund.block?.some ?? null});
  }
  const page = await old('operation_page', 0n, 32);
  assert.deepEqual(page.rows.slice(0,7), prior.rows);
  assert.deepEqual(await current('operation_page', 0n, 32), page);
  const feed = (await current('owner_activity', [], 32, false)).some;
  assert.deepEqual([feed.pool,feed.owner,feed.creation,feed.examined,feed.next],
    [bytes(id),bytes(owner),creation,10,[]]);
  assert.deepEqual(feed.rows.map(r => r.operation), page.rows.slice().reverse());
  assert.deepEqual(feed.balances, {...balance, high:10n, available1:credit});
  assert.deepEqual(page.rows.slice(7).map(r => [r.status.id,r.op,r.order,r.order_state,r.automatic]),
    orders.map(r => [r.request,CANCEL,r.order,CANCELED,false]));
  assert.deepEqual((await current('owner_activity', [], 32, true)).some.rows, []);
  assert.deepEqual(await current('limit_orders', true), {enabled:true, lower:[], upper:[]});
  assert.deepEqual(await current('position', 1n), target.position);
  await host.observe(id.toText(), true); // Includes ICRC-3 recipient, amount, fee and memo checks.
  const report = {path:images.path, registry:V5, from:source.wasmSha256, to:destination.wasmSha256,
    result, fee:right.fee, deposit, start, end:await height(right), exits, examined:feed.examined};
  console.log('UPGRADE14_DUST', JSON.stringify(report, (_,v) => typeof v === 'bigint' ? String(v) : v));
  return 'Three lower orders survived KEEP. Two cancellations restored credit and one paid exactly once.';
}
