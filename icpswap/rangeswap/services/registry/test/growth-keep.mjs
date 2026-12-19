// Disposable PocketIC only. Populate the 32-user, 128-admission V1
// projection through its public API. The old client stays in use after KEEP.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {bytes, client, digest, install} from './wallet.mjs';
import {active, loadPool} from './rehearse.mjs';
export {args} from './wallet.mjs';

const POOL_MANIFEST = '2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5';
const POOL_WASM = '562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1';
const LEDGER_WASM = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const named = s => Principal.selfAuthenticating(new TextEncoder().encode('registry/' + s));
const members = Array.from({length: 30}, (_, i) => named('growth/member/' + i));
const refused = named('growth/first-refusal'), revenueSink = named('growth/receiver');
const delegated = named('growth/delegated');
const nobody = bytes(Principal.anonymous());
const as = ({pic,canisterId}, image, who) => client(pic,canisterId,image.wire,who);
const page = async (call, method, ...prefix) => {
  const values = [];
  let after = 0n;
  for (;;) {
    const next = await call(method,...prefix,after,255);
    assert.ok(next.length <= 32);
    if (!next.length) return values;
    for (const item of next) {
      const cursor = method === 'operations' ? item : item.receipt.ticket;
      assert.ok(cursor > after);
      after = cursor;
      values.push(item);
    }
    assert.ok(values.length <= 256, 'unbounded legacy page');
  }
};
const log = async bank => {
  const {blocks,log_length,archived_blocks} =
    await bank.admin.icrc3_get_blocks([{start:0n,length:100n}]);
  assert.equal(archived_blocks.length,0);
  assert.equal(BigInt(blocks.length),log_length);
  return blocks;
};

// Check every receipt against both owner and global indexes. Include the
// released wallet with a high watermark and no balance in both snapshots.
async function snapshot(ctx, image, {gov,creation,bank}) {
  const govern = as(ctx,image,gov);
  const owners = [named('Alice'),named('Bob'),...members,refused];
  const receipts = [], wallets = [];
  for (const who of owners) {
    const user = as(ctx,image,who), ids = await page(user,'operations');
    const wallet = await user('wallet');
    assert.equal(wallet.high,ids.at(-1));
    wallets.push(wallet);
    for (const id of ids) {
      const row = await user('operation',id);
      assert.equal(row.code,0);
      assert.equal(row.id,id);
      receipts.push({owner:bytes(who), receipt:row});
    }
  }
  receipts.sort((a,b) => Number(a.receipt.ticket-b.receipt.ticket));
  const meta = await govern('metadata');
  assert.equal(receipts.length,meta.admissions);
  receipts.forEach((v,i) => assert.equal(v.receipt.ticket,BigInt(i+1)));
  for (const [name,kind] of [['passcodes',4],['creations',6]]) {
    const rows = await page(govern,name,nobody);
    assert.deepEqual(rows.map(({owner,receipt})=>({owner:Uint8Array.from(owner),receipt})),
      receipts.filter(row => row.receipt.kind === kind));
  }
  const participant = as(ctx,image,members[0]);
  const codes = await page(participant,'passcodes',bytes(members[0]));
  assert.ok(codes.length > 32);
  assert.deepEqual(codes.map(row=>row.receipt),receipts.filter(row=>
    row.receipt.kind === 4 && members[0].compareTo(Principal.fromUint8Array(row.owner)) === 'eq'
  ).map(row=>row.receipt));
  assert.deepEqual(await participant('balances'),[]);
  assert.deepEqual(await participant('passcodes',bytes(members[1]),0n,32),[]);
  assert.equal(await participant('revenue'),null);
  return {meta,receipts,wallets,balances:await govern('balances'),ledger:await log(bank),
    vault:await bank.balance(ctx.canisterId),pool:await govern('pool_by_creation',creation),
    active:await govern('pools',3,0n,32),revenue:await govern('revenue'),
    staff:await govern('get_admins'),batch:await govern('batch_status',1n),
    observed:await govern('batch_observation',1n,0),treasury:await govern('treasury_status',1n)};
}

export async function seed(ctx) {
  const {pic,sender,canisterId,baseline} = ctx;
  const dir = process.env.RANGESWAP_POOL_DIR;
  assert.ok(dir,'Use the verified candidate10 pool directory');
  assert.equal(digest(await readFile(join(dir,'rangeswap.manifest.json'))),POOL_MANIFEST);
  const image = await loadPool(dir);
  assert.equal(digest(image.wasm),POOL_WASM);
  const {gov,govern,creation,bank,token} = await active(ctx,image);
  assert.equal(bank.hash,LEDGER_WASM);
  assert.equal(token.hash,LEDGER_WASM);
  const old = who => as(ctx,baseline,who);
  const controller = old(sender), first = old(members[0]), terminal = old(members[1]);
  const x = bytes(bank.id), y = bytes(token.id);
  const expires = (BigInt(Math.floor(await pic.getTime())) + 600000n) * 1000000n;

  // Preserve the approved queue, an authenticated control receipt and an
  // already paid treasury transfer during the wallet migration.
  const second = await install(ctx,image.wasm,image.arg);
  const empty = client(pic,second,image.wire,sender);
  assert.equal(await empty('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({sender,canisterId:second,controllers:[gov,canisterId]});
  assert.equal(await govern('queue_pool',bytes(second)),0);
  assert.equal(await govern('set_admins',[bytes(delegated)],[]),0);
  await pic.tick(12);
  const version = (await govern('pool_profile',creation)).some.version;
  const batch = [1n,(await govern('metadata')).changes,2,0,nobody,[creation],[version]];
  assert.equal(await govern('execute_batch',...batch),0);
  const treasury = [1n,bytes(revenueSink),3n,2n];
  assert.equal(await govern('transfer_surplus',...treasury),0);
  assert.equal(await bank.balance(revenueSink),1n);
  assert.equal((await govern('metadata')).admissions,12);

  const pull = id => ['move_funds',id,2,8n,2n,expires];
  const supply = async who => {
    await bank.mint(who,12n);
    await bank.approve(who,10n);
  };
  await supply(refused);
  await bank.admin.set_fault(1);
  const stale = await old(refused)(...pull(1n));
  assert.equal(stale.state,3);
  assert.equal((await govern('balances')).length,2);
  assert.equal((await old(refused)('wallet')).high,1n);
  for (const [i,who] of members.entries()) {
    await supply(who);
    // Exercise full-width owner keys in the rebuilt secondary index.
    const id = i === 29 ? 2n**48n + 1n : 1n;
    const funding = await old(who)(...pull(id));
    assert.deepEqual([funding.code,funding.state],[0,2]);
  }
  const next = pull(2n);
  assert.equal((await govern('balances')).length,32);
  assert.equal((await govern('metadata')).admissions,43);
  assert.equal((await old(refused)(...next)).code,6);
  assert.equal(await bank.balance(refused),10n);

  let id = 1n;
  for (let n = 0; n < 41; n++) {
    const right = await first('issue',++id,x,y,500,3n,expires);
    assert.equal(right.state,4);
    assert.equal((await first('return_code',++id,right.ticket,expires)).state,2);
  }
  const ticket = await first('issue',++id,x,y,500,3n,expires);
  const other = await terminal('issue',2n,y,x,500,3n,expires);
  assert.equal(ticket.ticket,126n);
  assert.equal(other.ticket,127n);
  await bank.admin.set_fault(2);
  const draw = ['move_funds',2n,3,8n,2n,expires];
  const pending = await old(members[2])(...draw);
  assert.deepEqual([pending.ticket,pending.state],[128n,1]);
  assert.equal(await bank.balance(members[2]),6n);
  assert.equal((await old(members[2])('wallet')).available,0n);
  const attempt = ['issue',2n,x,y,10000,3n,expires];
  assert.equal((await old(members[3])(...attempt)).code,6);
  assert.equal((await govern('metadata')).admissions,128);

  // The old release still owes exits at saturation. Exercise both kinds of
  // protected request, with one definite no-effect verdict before KEEP.
  assert.equal((await terminal('return_code',3n,other.ticket,expires)).state,2);
  await bank.admin.set_fault(1);
  const denied = await terminal('move_funds',4n,3,8n,2n,expires);
  assert.deepEqual([denied.ticket,denied.state],[130n,3]);
  assert.equal((await terminal('wallet')).available,8n);
  assert.equal(await govern('set_policy',5n,true,true,(await govern('metadata')).operator),0);
  const paused = await controller('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  const state = {bank,gov,creation,second,batch,treasury,pending,draw,ticket,stale,next,expires,x,y};
  const before = await snapshot(ctx,baseline,state);
  assert.deepEqual([before.meta.admissions,before.meta.available,before.meta.price],[130,1,5n]);
  assert.deepEqual([before.vault,before.balances.length],[245n,32]);
  assert.deepEqual({...before.revenue.some},
    {free:242n,refundable:3n,earned:3n,paid:3n,pending:true,revision:130});
  assert.deepEqual([...before.batch.some.states],[3]);
  assert.ok(before.observed.some.floor > 0n);
  assert.equal(before.observed.some.observed.some,before.observed.some.floor);
  assert.equal(before.treasury.some.state,2);
  assert.equal(before.pool.some.phase,3);
  console.log('Legacy registry full at 32 owners and 128 admissions. Snapshot at 130 including two protected requests.',
    POOL_WASM,bank.hash);
  return {...state,before};
}

async function settle(ctx) {
  const {baseline,current,canisterId,state} = ctx;
  const {gov,bank,before,batch,treasury,pending,draw,ticket,stale,expires} = state;
  const govern = as(ctx,current,gov);
  const old = who => as(ctx,baseline,who);
  const first = old(members[0]), terminal = old(members[1]), uncertain = old(members[2]);
  assert.equal(await govern('execute_batch',...batch),9);
  assert.equal(await old(delegated)('execute_batch',...batch),3);
  assert.deepEqual(await govern('batch_status',1n),before.batch);
  assert.deepEqual(await govern('batch_observation',1n,0),before.observed);
  assert.equal(await govern('transfer_surplus',...treasury),9);
  assert.deepEqual(await govern('treasury_status',1n),before.treasury);
  assert.equal(await bank.balance(revenueSink),1n);
  assert.deepEqual(await old(refused)('move_funds',1n,2,8n,2n,expires),stale);
  assert.equal((await old(refused)('move_funds',1n,2,9n,2n,expires)).code,2);
  assert.deepEqual(await uncertain(...draw),pending);
  assert.equal(await old(members[3])('reconcile',2n),false);
  assert.equal(await uncertain('reconcile_at',2n,0n),false);
  const block = before.ledger.at(-1).id;
  assert.equal(await uncertain('reconcile_at',2n,block),true);
  assert.equal(await uncertain('reconcile_at',2n,block),false);
  assert.deepEqual((await uncertain(...draw)).block,{some:block});
  assert.equal(await bank.balance(members[2]),6n);
  assert.deepEqual(await log(bank),before.ledger);
  assert.equal((await govern('revenue')).some.pending,false);
  const ret = ['return_code',ticket.id+1n,ticket.ticket,expires];
  const returned = await first(...ret);
  assert.deepEqual([returned.ticket,returned.state,returned.amount],[131n,2,3n]);
  assert.deepEqual(await as(ctx,current,members[0])(...ret),returned);
  assert.equal((await first('wallet')).available,8n);
  assert.equal((await first('operation',ticket.id)).state,7);
  assert.equal((await govern('revenue')).some.refundable,0n);
  assert.equal((await terminal('move_funds',5n,3,7n,2n,expires)).code,6);
  const retry = ['move_funds',5n,3,8n,2n,expires];
  const paid = await terminal(...retry);
  assert.deepEqual([paid.ticket,paid.state,paid.amount],[132n,2,8n]);
  assert.deepEqual(await as(ctx,current,members[1])(...retry),paid);
  assert.equal((await log(bank)).length,before.ledger.length + 1);
  assert.equal(await bank.balance(members[1]),6n);
  assert.equal(await bank.balance(canisterId),237n);
  assert.equal((await govern('revenue')).some.free,237n);
}

export async function rollback(ctx) {
  const {sender,baseline,state} = ctx;
  const {before,gov,creation,ticket,next,expires} = state;
  assert.ok(ctx.expectedRejection);
  const old = who => as(ctx,baseline,who);
  assert.deepEqual(await snapshot(ctx,baseline,state),before);
  // A new return_code would succeed on V1 if dispatch had resumed.
  assert.equal((await old(members[0])('return_code',ticket.id+1n,ticket.ticket,expires)).code,6);
  assert.equal((await old(gov)('metadata')).admissions,130);
  assert.equal((await old(sender)('set_dispatch_paused',false)).paused,false);
  await settle(ctx);
  assert.equal((await old(refused)(...next)).code,6);
  assert.equal(await old(gov)('retire',creation),true);
  assert.equal((await old(gov)('pool_by_creation',creation)).some.phase,5);
  return 'Rejected KEEP retained the paused V1, all 130 receipts and 32 wallets. Manual resume recovered a lost reply and completed protected return, withdrawal and retirement.';
}

export async function verify(ctx) {
  const {baseline,current,state,canisterId} = ctx;
  const {gov,creation,second,bank,before,next,x,y,expires} = state;
  const old = who => as(ctx,baseline,who);
  const govern = as(ctx,current,gov);
  const cap = who => as(ctx,current,who)('growth_capacity');
  for (const image of [baseline,current]) {
    assert.deepEqual(await snapshot(ctx,image,state),before);
  }
  const growth = await cap(refused);
  assert.deepEqual(
    [growth.row_limit,growth.ordinary_limit,growth.owner_limit,growth.pool_limit,growth.rights_limit,growth.exit_limit],
    [37888,32768,1024,128,1024,4]);
  assert.deepEqual([growth.owners,growth.rights,growth.exit_attempts],[32,1,4]);
  assert.ok(growth.records > 130n && growth.ordinary_remaining > 0);
  const inherited = await cap(members[1]);
  assert.deepEqual([inherited.ordinary_remaining,inherited.exit_attempts],[0,3]);

  // Successful KEEP automatically resumed. No replay sent a payment.
  await settle(ctx);
  const after = await cap(members[1]);
  assert.deepEqual([after.ordinary_remaining,after.exit_attempts,after.rights],[0,2,0]);
  assert.equal(after.records,growth.records+4n);
  assert.equal((await old(members[1])('issue',6n,x,y,500,5n,expires)).code,6);

  // The earlier definite first refusal freed its slot. It did not erase
  // history. Owner 33 returns with a higher ID, then a new owner joins.
  const owner = old(refused);
  const funded = await owner(...next);
  assert.deepEqual([funded.ticket,funded.state],[133n,2]);
  assert.deepEqual(await as(ctx,current,refused)(...next),funded);
  assert.deepEqual(await owner('operations',0n,255),[1n,2n]);
  assert.equal((await owner('wallet')).available,8n);
  assert.equal((await govern('balances')).length,33);
  const newcomer = named('growth/new');
  await bank.mint(newcomer,12n);
  await bank.approve(newcomer,10n);
  const deposit = await as(ctx,current,newcomer)('move_funds',1n,2,8n,2n,expires);
  assert.deepEqual([deposit.ticket,deposit.state],[134n,2]);
  assert.equal((await old(gov)('balances')).length,34);

  // An old client consumes a new right using the pre-upgrade queue.
  const grant = await owner('issue',3n,x,y,500,5n,expires);
  assert.deepEqual([grant.ticket,grant.amount,grant.state],[135n,5n,4]);
  assert.equal((await old(newcomer)('return_code',2n,grant.ticket,expires)).code,8);
  const create = ['create_pool',4n,grant.ticket,[0n,1n<<32n,0n],expires];
  const made = await owner(...create);
  assert.deepEqual([made.ticket,made.creation,made.state],[136n,136n,2]);
  assert.deepEqual(await as(ctx,current,refused)(...create),made);
  assert.equal((await owner('operation',3n)).state,6);
  assert.equal((await owner('wallet')).available,3n);
  const found = (await govern('get_pool',y,x,500)).some;
  assert.equal(found.creation,made.creation);
  assert.deepEqual([...found.id],[...bytes(second)]);
  assert.deepEqual(found.hash,before.meta.hash);
  assert.deepEqual((await old(gov)('pools',3,0n,32)).map(p=>p.creation),[creation,made.creation]);
  assert.equal(await old(delegated)('retire',creation),false);
  assert.equal(await old(gov)('retire',creation),true);
  assert.equal((await govern('pool_by_creation',creation)).some.phase,5);
  assert.deepEqual(await govern('pools',3,0n,32),[found]);
  assert.deepEqual(await govern('batch_status',1n),before.batch);
  assert.deepEqual(await govern('treasury_status',1n),before.treasury);
  const final = (await govern('revenue')).some;
  assert.deepEqual({...final},{free:248n,refundable:0n,earned:8n,paid:3n,pending:false,revision:136});
  assert.equal(await bank.balance(canisterId),final.free + final.earned - final.paid);
  assert.equal((await log(bank)).length,before.ledger.length + 4);
  const last = await cap(refused);
  assert.deepEqual([last.owners,last.rights],[34,0]);
  console.log('Growth histories',growth.records,last.records,'and physical backing',await bank.balance(canisterId));
  return 'KEEP preserved 130 receipts, 32 wallets, one paid but unresolved withdrawal, queued pool, active pool, treasury and control receipt. Old and new clients reached 136 admissions and 34 wallets with new creation and old retirement.';
}
