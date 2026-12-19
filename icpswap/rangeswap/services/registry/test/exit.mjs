// Public Wire calls on a disposable registry and a real fixture ledger.
// All balances, refusals and recovery sequences originate from those calls.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {adapter} from './consent.mjs';
import {bytes, client, seed as wallet} from './wallet.mjs';
export {args} from './wallet.mjs';

export const MAX = (1n << 64n) - 1n;
const SECOND = 1_000_000_000n;
const nobody = Principal.anonymous();
export const as = ({pic,canisterId}, image, who) => client(pic,canisterId,image.wire,who);
export const records = async call => (await call('growth_capacity')).records;
export const height = async bank => (await bank.admin.icrc3_get_blocks([])).log_length;

export async function advance(pic, seconds) {
  await pic.advanceTime(seconds * 1000);
  await pic.tick(2);
}

export async function status(call) {
  const s = (await call('exit_status'))?.some;
  assert.ok(s, 'funded owner should have a recovery status');
  assert.equal(s.allowance, s.protected + s.shared);
  return s;
}

export function withdrawal(s) {
  return ['withdraw_exit',s.owner,s.next_sequence,s.ledger,s.available,s.fee,
    s.revision,s.anchor,s.now + 240n * SECOND];
}

export async function ordinary(call) {
  const ids = await call('operations',0n,255);
  assert.equal(ids.at(-1), MAX);
  assert.deepEqual(await call('operations',MAX,32), []);
  const rows = [];
  for (const id of ids) rows.push(await call('operation',id));
  return rows;
}

// wallet() leaves Bob with 8 in the registry and Alice with 6 on the ledger.
export async function pair(ctx) {
  const team = await wallet(ctx);
  const {bank,gov,bob,alice,a,expires} = team;
  const roles = [ctx.sender,ctx.canisterId,gov,bob,alice,nobody,bank.id];
  assert.equal(new Set(roles.map(p=>p.toText())).size, roles.length);
  assert.equal(bank.hash,'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  assert.equal((await a('move_funds',6n,2,8n,2n,expires)).state,2);
  assert.equal(await bank.balance(ctx.canisterId),16n);
  return team;
}

// Use the last six ordinary IDs. Five are released or refused. The last
// can either fail definitively or reach the ledger with a missing reply.
export async function exhaust({bank,x,y,expires}, call, {lost = false, checks = false} = {}) {
  const pass = await call('issue',MAX-5n,x,y,500,3n,expires);
  assert.equal(pass.state,4);
  if (checks) {
    const held = await status(call);
    assert.deepEqual([held.rights,held.remaining,held.available],[1,4,5n]);
    assert.notEqual((await call(...withdrawal(held))).code,0);
  }
  assert.equal((await call('return_code',MAX-4n,pass.ticket,expires)).state,2);
  const initial = await height(bank);
  let draw, row;
  for (let i=0; i<4; i++) {
    if (checks && i===3) {
      const open = await status(call);
      assert.equal(open.remaining,1);
      assert.notEqual((await call(...withdrawal(open))).code,0);
    }
    const missing = lost && i===3;
    await bank.admin.set_fault(missing ? 2 : 1);
    draw = ['move_funds',MAX-3n+BigInt(i),3,8n,2n,expires];
    row = await call(...draw);
    assert.deepEqual([row.code,row.state],[0,missing ? 1 : 3]);
    assert.deepEqual(await call(...draw),row);
    assert.equal((await call('growth_capacity')).exit_attempts,3-i);
    assert.equal((await call('wallet')).available,missing ? 0n : 8n);
    assert.equal(await height(bank),initial + (missing ? 1n : 0n));
  }
  assert.equal((await call('wallet')).high,MAX);
  return {draw,row,initial,history:await ordinary(call)};
}

export function checkReceipt(row, tx, state) {
  assert.deepEqual([row.code,row.state],[0,state]);
  assert.deepEqual([row.owner,row.sequence,row.ledger,row.gross,row.fee,row.revision,row.anchor,row.expires],
    tx.slice(1));
  assert.ok(row.created > 0n && row.created < row.expires);
  if (state !== 2) assert.equal(row.block,null);
  if (state === 1) assert.equal(row.resolved,0n);
  else assert.ok(row.resolved >= row.created);
}

// Check evidence independently of the registry's own response and renderer.
export async function checkBlock(ctx, bank, beneficiary, row, id, ordinal) {
  const result = await bank.admin.icrc3_get_blocks([{start:id,length:1n}]);
  assert.equal(result.blocks.length,1);
  const [entry] = result.blocks;
  assert.equal(entry.id,id);
  const block = Object.fromEntries(entry.block.Map);
  assert.equal(block.btype.Text,'1xfer');
  const tx = Object.fromEntries(block.tx.Map);
  assert.deepEqual([tx.op.Text,tx.amt.Nat,tx.fee.Nat,tx.ts.Nat],
    ['xfer',row.gross-row.fee,row.fee,row.created]);
  assert.equal(tx.spender,undefined);
  for (const [field,principal] of [['from',ctx.canisterId],['to',beneficiary]]) {
    assert.equal(tx[field].Array.length,1);
    assert.deepEqual([...tx[field].Array[0].Blob],[...bytes(principal)]);
  }
  const memo = Buffer.from(tx.memo.Blob);
  assert.equal(memo.length,24);
  assert.equal(memo.subarray(0,8).toString(),'rsxext01');
  assert.deepEqual([memo.readBigUInt64BE(8),memo.readBigUInt64BE(16)],[ordinal,BigInt(row.sequence)]);
}

function denied(response) {
  assert.ok(response.Err?.ConsentMessageUnavailable?.description, 'unavailable private preview expected');
}

async function consent(ctx, who, tx, review, verify = false) {
  const {text,fields} = adapter(ctx);
  const f = await fields(who,tx);
  const message = await text(who,tx);
  assert.ok(message.includes(verify ? 'Verify an existing terminal withdrawal' :
    'Withdraw a terminal creation wallet balance'));
  const [,owner,sequence,ledger,gross,fee,revision,anchor,expires] = review;
  const expected = {
    Owner:Principal.fromUint8Array(owner).toText(),
    Registry:ctx.canisterId.toText(),
    Ledger:Principal.fromUint8Array(ledger).toText(),
    'Recovery sequence':String(sequence),
    'Gross debit':gross+' atoms',
    'Ledger fee':fee+' atoms',
    'Net to your default account':(gross-fee)+' atoms',
    'Policy revision':String(revision),
    'Prior refusal anchor (ns)':String(anchor),
    'Expires (ns)':String(expires),
  };
  for (const [label,value] of Object.entries(expected)) {
    assert.equal(f[label],value,label);
    assert.ok(message.includes(value),label);
  }
  assert.ok(f.Recovery);
  if (verify) assert.equal(f['Ledger block'],String(tx[2].some));
  else assert.ok(f.Capacity);
}

async function guardChecks(ctx, team) {
  const {alice,bob,b,a,bank,y,govern,controller} = team;
  const {encode,preview,call} = adapter(ctx);
  const guest = as(ctx,ctx.baseline,nobody);
  for (const other of [guest,govern,controller]) {
    assert.equal(await other('exit_status'),null);
    assert.equal((await other('exit_receipt',1)).code,8);
  }
  const frozen = await status(b);
  assert.equal(frozen.code,11);
  assert.equal(frozen.retry_after,frozen.anchor+60n*SECOND);
  assert.equal((await b(...withdrawal(frozen))).code,11);
  await advance(ctx.pic,61);
  const ready = await status(b);
  assert.deepEqual([ready.code,ready.next_sequence,ready.high,ready.remaining,ready.rights,ready.pending],
    [0,1,MAX,0,0,0]);
  assert.deepEqual([...ready.owner],[...bytes(bob)]);
  assert.deepEqual([...ready.ledger],[...bytes(bank.id)]);
  const tx = withdrawal(ready);
  const inventory = async () => [await records(b),await govern('revenue'),await govern('balances'),
    await b('exit_receipt',1),await height(bank),await bank.balance(ctx.canisterId)];
  const before = await inventory();
  await consent(ctx,bob,tx,tx);
  for (const [other,actor] of [[a,alice],[controller,ctx.sender],[govern,team.gov],[guest,nobody]]) {
    denied(await call(actor,tx));
    assert.equal((await other(...tx)).code,3);
  }
  for (const [index,value] of [[2,0],[2,2],[3,y],[4,7n],[4,9n],[5,1n],
    [6,ready.revision-1],[7,ready.anchor-1n],[8,ready.now],[8,ready.now+360n*SECOND]]) {
    const bad = tx.with(index,value);
    denied(await call(bob,bad));
    assert.notEqual((await b(...bad)).code,0,'invalid terms at '+index);
  }
  const payload = encode(tx);
  for (const arg of [payload.slice(0,-1),Uint8Array.from([...payload,1])]) {
    assert.ok((await preview(bob,tx[0],arg)).Err?.UnsupportedCanisterCall);
  }
  assert.equal((await controller('set_dispatch_paused',true)).paused,true);
  denied(await call(bob,tx));
  assert.equal((await b(...tx)).code,6);
  assert.equal((await controller('set_dispatch_paused',false)).paused,false);
  assert.deepEqual(await inventory(),before);
  // Creator launch switches may close without taking away the owner's exit.
  assert.equal(await govern('set_policy',3n,false,false,(await govern('metadata')).operator),0);
  denied(await call(bob,tx));
  assert.equal((await b(...tx)).code,2);
  assert.equal((await status(b)).code,0);
}

export async function refused(ctx, team, sequence) {
  const {b,bank} = team;
  const s = await status(b), tx = withdrawal(s);
  assert.deepEqual([s.code,s.next_sequence,s.available,s.protected,s.shared],
    [0,sequence,8n,17-sequence,5600]);
  const start = await records(b);
  await bank.admin.set_fault(1);
  const row = await b(...tx);
  checkReceipt(row,tx,3);
  assert.deepEqual(await b(...tx),row);
  assert.deepEqual(await b('exit_receipt',sequence),row);
  assert.equal((await b(...tx.with(8,tx[8]-1n))).code,2);
  const later = await status(b);
  assert.deepEqual([later.code,later.available,later.anchor,later.next_sequence,later.protected],
    [11,8n,row.resolved,sequence+1,16-sequence]);
  const wait = sequence === 16 ? 86400 : 900;
  assert.equal(later.retry_after,row.resolved+BigInt(wait)*SECOND);
  assert.equal((await b(...withdrawal(later))).code,11);
  assert.equal(await records(b),start+2n);
  await advance(ctx.pic,wait+1);
  return {tx,row};
}

export async function seed(ctx) {
  const team = await pair(ctx);
  const {a,b,alice,bob,bank,govern} = team;
  const {call} = adapter(ctx);
  const originalA = await exhaust(team,a);
  const originalB = await exhaust(team,b,{checks:true});
  const base = await height(bank);
  const admissions = (await govern('metadata')).admissions;
  assert.equal((await govern('revenue')).some.revision,admissions);
  await guardChecks(ctx,team);
  const refusals = [];
  for (let n=1; n<=16; n++) refusals.push(await refused(ctx,team,n));
  assert.equal(await height(bank),base);
  assert.equal(await bank.balance(ctx.canisterId),16n);
  const shared = await status(b), own = await status(a);
  assert.deepEqual([shared.protected,shared.shared,own.protected,own.shared],[0,5600,16,5600]);
  const tx = withdrawal(shared);
  await consent(ctx,bob,tx,tx);
  const before = await records(b);
  await bank.admin.set_fault(2);
  const pending = await b(...tx);
  checkReceipt(pending,tx,1);
  await checkBlock(ctx,bank,bob,pending,base,17n);
  assert.equal((await a('exit_receipt',17)).code,8);
  assert.equal(await records(b),before+1n);
  assert.equal((await b('wallet')).available,0n);
  assert.equal((await govern('revenue')).some.pending,true);
  assert.equal(await govern('transfer_validate',1n,bytes(alice),4n,2n),6);
  assert.deepEqual([await bank.balance(bob),await bank.balance(ctx.canisterId)],[6n,8n]);

  // A reserved but unconfirmed payment cannot be retried after expiry or
  // a fee update. Alice can still use her own protected allowance.
  await advance(ctx.pic,86401);
  await bank.admin.set_fee(3n);
  assert.equal(await govern('refresh_manager_fee'),0);
  const locked = await status(b), independent = await status(a);
  assert.deepEqual([locked.pending,locked.protected,locked.shared,independent.protected],[1,0,5599,16]);
  assert.notEqual((await b(...withdrawal(locked).with(4,8n))).code,0);
  assert.deepEqual(await b(...tx),pending);
  assert.equal(await b('reconcile_exit',17,{some:0n}),false);
  assert.equal(await a('reconcile_exit',17,{some:base}),false);
  assert.equal(await b('reconcile_at',MAX,base),false);
  const verify = ['reconcile_exit',17,{some:base}];
  await consent(ctx,bob,verify,tx,true);
  denied(await call(alice,verify));
  denied(await call(nobody,verify));
  assert.deepEqual(await b('exit_receipt',17),pending);
  const release = withdrawal(independent);
  assert.equal(independent.fee,3n);
  await consent(ctx,alice,release,release);
  const paid = await a(...release);
  checkReceipt(paid,release,2);
  assert.equal(paid.block.some,base+1n);
  await checkBlock(ctx,bank,alice,paid,base+1n,18n);
  assert.deepEqual(await a(...release),paid);
  assert.equal(await b('reconcile_exit',17,paid.block),false);
  assert.equal(await b(...verify),true);
  assert.equal(await b(...verify),false);
  denied(await call(bob,verify));
  const settled = await b(...tx);
  checkReceipt(settled,tx,2);
  assert.equal(settled.block.some,base);
  assert.equal(settled.created,pending.created);
  assert.equal(await govern('transfer_validate',1n,bytes(alice),4n,3n),5);
  for (const {tx,row} of refusals) assert.deepEqual(await b(...tx),row);
  assert.deepEqual(await a(...originalA.draw),originalA.row);
  assert.deepEqual(await b(...originalB.draw),originalB.row);
  assert.deepEqual(await ordinary(a),originalA.history);
  assert.deepEqual(await ordinary(b),originalB.history);
  assert.equal(await height(bank),base+2n);
  assert.deepEqual([await bank.balance(ctx.canisterId),await bank.balance(alice),await bank.balance(bob)],
    [0n,11n,6n]);
  const revenue = (await govern('revenue')).some;
  assert.equal((await govern('metadata')).admissions,admissions);
  assert.equal(revenue.revision,admissions+18);
  assert.deepEqual([revenue.free,revenue.pending,revenue.refundable],[0n,false,0n]);
  console.log('Protected recovery, shared cooldown, stale consent, owner isolation, exact ledger blocks and immutable ordinary receipts verified.',bank.hash);
}
