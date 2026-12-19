// J8, J20 and J21. The private completed archive, public catalog and
// Reactor receiver each keep their own receipts across a registered KEEP.
import {Assert} from 'node:assert';
import {closeSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deserialize, serialize} from 'node:v8';
import {deadline, intent, named, waitFor} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {connect} from './connect.mjs';
import {installCatalog} from './connect-catalog.mjs';
import {drain} from './connect-scene.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;
const account = owner => ({owner,subaccount:[]});
const STAGED = 1, ALLOWANCE = 2, FILLED = 2, REFUNDED = 3, PAID = 4;

// Model two distinct, trusted local exporters. Recover the exact saved
// records from disk before submitting either kind of acknowledgment.
function save(directory, name, value) {
  const file = join(directory, name);
  writeFileSync(file, serialize(value), {flag:'wx', mode:0o600, flush:true});
  const fd = openSync(directory, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  const saved = deserialize(readFileSync(file));
  assert.deepEqual(saved, value);
  return saved;
}

async function swap(pic, t, desk, owner, id, route, amount, refund = false) {
  const [left,right] = t.ledgers;
  const direction = route === ALLOWANCE;
  const [input,output] = direction ? [left,right] : [right,left];
  const quote = await desk('quote', direction, amount);
  assert.ok(quote.used === amount && quote.gross > output.fee);
  const request = intent(id, route, amount, {fee0:left.fee, fee1:right.fee, expires:await deadline(pic),
    zero_for_one:direction, minimum:quote.gross + BigInt(refund)});
  const balances = async () => [await input.balance(owner), await output.balance(owner),
    await input.balance(t.id), await output.balance(t.id), await height(input), await height(output)];
  const [walletIn,walletOut,vaultIn,vaultOut,first,other] = await balances();
  const sub = Uint8Array.from(await desk('staging_subaccount'));
  const payer = input.as(owner);
  await input.mint(owner, amount+2n*input.fee);
  if (route === ALLOWANCE) {
    const approval = await payer.icrc2_approve({spender:account(t.id), amount:amount+input.fee,
      expected_allowance:[0n], expires_at:[request.expires], fee:[input.fee], from_subaccount:[],
      memo:[], created_at_time:[]});
    assert.equal(approval.Ok, first);
  } else {
    const transfer = await payer.icrc1_transfer({to:{owner:t.id, subaccount:[sub]}, amount:amount+input.fee,
      fee:[input.fee], from_subaccount:[], memo:[], created_at_time:[]});
    assert.equal(transfer.Ok, first);
    assert.equal(await input.balance(t.id,sub), amount+input.fee);
  }
  assert.equal(await desk('submit', request), 0);
  const status = await waitFor(pic, desk, id);
  const leg = (payment, gross, fee, block) => assert.deepEqual(
    [payment.state, payment.gross, payment.fee, payment.block?.some], [PAID, gross, fee, block]);
  leg(status.funding, amount+input.fee, input.fee, first+1n);
  assert.equal(await input.balance(t.id,sub), 0n);
  const allowance = await input.admin.icrc2_allowance({account:account(owner),spender:account(t.id)});
  assert.equal(allowance.allowance, 0n);
  if (refund) {
    assert.deepEqual([status.decision,status.used,status.gross,status.output.state], [REFUNDED,0n,0n,0]);
    leg(status.refund, amount, input.fee, first+2n);
    assert.deepEqual(await balances(), [walletIn+amount-input.fee,walletOut,vaultIn,vaultOut,first+3n,other]);
  } else {
    assert.deepEqual([status.decision,status.used,status.gross,status.fee,status.tick,status.refund.state],
      [FILLED,amount,quote.gross,quote.fee,quote.tick,0]);
    leg(status.output, quote.gross, output.fee, other);
    assert.deepEqual(await balances(), [walletIn,walletOut+quote.gross-output.fee,
      vaultIn+amount,vaultOut-quote.gross,first+2n,other+1n]);
  }
  return {request, status};
}

async function exercise(ctx, images, f, directory) {
  const {pic} = ctx, {source,destination} = images;
  const [t] = f.targets, pool = bytes(t.id), key = t.id.toText();
  const wallet = named('connected/funded');
  t.owners.push(wallet);
  const catalog = await installCatalog(ctx);
  const connection = await connect(ctx,images,f,t,catalog);
  const {pool:admin,peer} = connection;
  const index = catalog.controller;
  const meta = async () => (await index('metadata',pool)).some;
  const totals = async () => (await index('totals',pool)).some;
  assert.equal(await index('register',pool,bytes(ctx.canisterId)), true);
  assert.equal(await index('refresh',pool,8), true);
  const stale = (await meta()).published.some;
  const old = client(pic,t.id,source.wire,wallet);
  const requests = [
    await swap(pic,t,old,wallet,1n,ALLOWANCE,1000n),
    await swap(pic,t,old,wallet,2n,ALLOWANCE,100n,true),
    await swap(pic,t,old,wallet,3n,STAGED,1000n),
  ];
  assert.equal(await admin('flush_activity'), true);
  const {producer,consumer:receiver} = await drain(pic,connection,1n);
  assert.deepEqual([producer.count, producer.confirmed, producer.pending, receiver.count], [2n,1n,false,1n]);
  const fills = requests.filter(r=>r.status.decision===FILLED).map(({status:s},i) => ({
    sequence:BigInt(i+1),fill:{zero_for_one:s.zero_for_one, requested:s.requested, effective:s.used,
      minimum:s.minimum, swap_fee:s.fee, residual:s.requested-s.used, gross:s.gross},
  }));
  assert.deepEqual(await peer('activity_record',1n), {some:fills[0].fill});
  assert.equal(await peer('activity_record',2n), null);
  assert.equal(await index('ingest',pool,8), true);
  assert.deepEqual(await index('pending',pool,null), fills);

  const privatePage = await admin('get_pending_sync_data',null);
  // The held transaction at slot five is absent from completed exports.
  assert.deepEqual(privatePage.rows.map(r=>r.transaction), [1,2,3,4,6,7,8]);
  const archive = save(directory,'private', {pool,creation:t.creation,rows:[privatePage.rows[0],privatePage.rows[5]]});
  const mark = read => read('delete_synced_data', archive.pool, archive.creation, archive.rows);
  const published = save(directory,'public', {catalog:bytes(catalog.id), registry:bytes(ctx.canisterId),
    pool,creation:t.creation,entry:fills[0]});
  assert.equal(await index('acknowledge',published.pool,published.entry.sequence), true);
  assert.deepEqual(await admin('get_pending_sync_data',null), privatePage);
  const publicState = await totals();
  assert.deepEqual([publicState.count,publicState.observed_count,publicState.saved], [2n,2n,1n]);
  assert.equal(await mark(admin), true);
  assert.deepEqual(await totals(),publicState);
  const pending = await admin('get_pending_sync_data',null);
  assert.deepEqual([pending.state.completed,pending.state.acknowledged,pending.state.pending], [7,2,5]);
  assert.deepEqual(pending.rows, privatePage.rows.filter(row=>![1,7].includes(row.transaction)));
  assert.deepEqual(await admin('activity_status'), producer);
  const host = local(ctx,images,f);
  let plan;
  const open = () => coordinator(directory,host,id=>id==='funded'?plan:null);
  const review = () => open().review('funded',selection(f,source));
  const revision = (await admin('metadata')).records;
  assert.equal((await meta()).published.some,stale);
  assert.ok(stale < revision);
  const start = await host.status(key);
  await assert.rejects(review(), /stale catalog publication/);
  assert.deepEqual(open().read(), []);
  assert.deepEqual(await host.status(key), start);
  assert.equal(await index('refresh',pool,8), true);
  assert.equal((await meta()).published.some, revision);
  const before = await host.custody(key);
  plan = await review();
  await open().admit('funded');
  const result = await open().run('funded');
  assert.equal(result.tasks[0].stage, 'Done', JSON.stringify(result));
  assert.equal(result.tasks[0].revision,f.revision+1);
  assert.deepEqual(await host.custody(key),before);
  assert.deepEqual(await host.backups(key),[]);

  const current = client(pic,t.id,destination.wire,wallet);
  for (const {wire} of [source,destination]) {
    const owner = client(pic,t.id,wire,wallet), gov = client(pic,t.id,wire,f.gov);
    const waiting = client(pic,t.id,wire,t.trader);
    assert.deepEqual(await waiting('balances'), t.credit);
    assert.deepEqual(await waiting('operation',t.hold.id),t.pending);
    assert.equal(await mark(gov), true);
    assert.deepEqual(await gov('get_pending_sync_data',null),pending);
    for (const {request,status} of requests) {
      assert.equal(await owner('submit',request),0);
      assert.deepEqual(await owner('operation',request.id),status);
      for (const [leg,part] of [status.funding,status.output,status.refund].entries()) {
        if (part.state===PAID) assert.equal(await owner('verify_receipt',request.id,leg,part.block.some),true);
      }
    }
    assert.deepEqual(await owner('activity_status'),producer);
  }
  const feed = (await current('owner_activity',[],32,false)).some;
  assert.deepEqual(feed.rows.map(r=>r.operation), (await old('operation_page',0n,32)).rows.reverse());
  assert.deepEqual(feed.rows.map(r=>r.transaction),[8,7,6]);
  await pic.tick(12);
  assert.deepEqual(await host.custody(key),before);
  assert.deepEqual(await peer('activity_status'),receiver);
  assert.deepEqual(await index('pending',pool,null), fills.slice(1));
  assert.deepEqual(await totals(),publicState);
  const after = (await current('metadata')).records;
  assert.equal(after,revision+2n);
  assert.equal((await meta()).published.some,revision);
  assert.equal(await index('refresh',pool,8), true);
  assert.equal((await meta()).published.some,after);
  const report = {result,stale,revision,after,confirmed:producer.confirmed,observed:publicState.observed_count,
    saved:publicState.saved,completed:pending.state.completed,acknowledged:pending.state.acknowledged,
    pending:pending.rows.map(r=>r.transaction),held:t.credit.reserved1,
    requests:requests.map(({status:s})=>({route:s.route,decision:s.decision,used:s.used,
      gross:s.gross,refund:s.refund.gross,funding:s.funding.block.some,payment:(s.output.block??s.refund.block).some}))};
  console.log('UPGRADE14_FUNDED', JSON.stringify(report,(_,v)=>typeof v==='bigint'?String(v):v));
  return 'Two funded fills and a full refund survived KEEP with independent export receipts and a reserved withdrawal.';
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const images = await releases('direct');
  const f = await fixture(ctx,images,{count:1,hold:true});
  const directory = mkdtempSync(join(tmpdir(),'rangeswap-funded-'));
  try { return await exercise(ctx,images,f,directory); }
  finally { rmSync(directory,{recursive:true,force:true}); }
}
