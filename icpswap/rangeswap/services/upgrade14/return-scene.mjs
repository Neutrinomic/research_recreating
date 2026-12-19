// Local J5/J21. A return debits only the caller's staging account. Keep
// unresolved, refused and paid rows alongside an ordinary reserved payout.
import {Assert} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {deadline, ledger} from '../../test/rehearse.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {fixture, settleHold} from './fixture.mjs';
import {releases, V5} from './images.mjs';
import {local, selection} from './local.mjs';
import {bindReturns} from './return-pin.mjs';
export {args} from './fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const UNKNOWN = 2, PAID = 3, REFUSED = 4;
const initialStates = [UNKNOWN,REFUSED,UNKNOWN,REFUSED,UNKNOWN,PAID];
const blocks = [4n,null,11n,null,2n,3n];
const statusMethod = r => r.slot >= 128 ? 'staged_return_status' : 'mistransfer_status';
const submitMethod = r => r.slot >= 128 ? 'return_staged' : 'withdraw_mistransfer';
const reconcileMethod = r => r.slot >= 128 ? 'reconcile_staged_return_at' : 'reconcile_mistransfer_at';
const status = (call,r) => call(statusMethod(r),bytes(r.ledger));
const send = (call,r) => call(submitMethod(r),bytes(r.ledger),r.id,r.gross,r.fee,r.expires);
const heights = tokens => Promise.all(tokens.map(async t => (await t.admin.icrc3_get_blocks([])).log_length));
const supplies = tokens => Promise.all(tokens.map(t => t.admin.icrc1_total_supply()));

function actor(ctx, token, owner) {
  const a = ctx.pic.createActor(idlFactory,token.id);
  a.setPrincipal(owner);
  return a;
}

function staging(owner) {
  const sub = new Uint8Array(32);
  sub[0] = bytes(owner).length;
  sub.set(bytes(owner),1);
  return sub;
}

async function stage(ctx,t,token,owner,amount,index) {
  await token.mint(owner,amount+token.fee);
  const result = await actor(ctx,token,owner).icrc1_transfer({
    to:{owner:t.id,subaccount:[staging(owner)]},amount,fee:[token.fee],
    from_subaccount:[],memo:[],created_at_time:[],
  });
  assert.deepEqual(result,{Ok:index});
}

// Independently identify each actual debit, even while the owner's
// status still has no block. The ordinary pool vault is never the source.
async function receipt(t,token,r,index) {
  const page = await token.admin.icrc3_get_blocks([{start:index,length:1n}]);
  assert.deepEqual([page.archived_blocks,page.blocks.length,page.blocks[0].id],[[],1,index]);
  const block = Object.fromEntries(page.blocks[0].block.Map);
  const tx = Object.fromEntries(block.tx.Map);
  const memo = Buffer.alloc(24);
  memo.write('rsxback1');
  memo.writeBigUInt64BE(BigInt(r.slot),8);
  memo.writeBigUInt64BE(r.id,16);
  assert.equal(block.btype.Text,'1xfer');
  assert.ok(tx.ts.Nat > 0n && tx.ts.Nat <= block.ts.Nat && tx.ts.Nat < r.expires);
  assert.equal(block.tx.Map.length,7);
  assert.deepEqual(tx,{op:{Text:'xfer'},from:{Array:[{Blob:bytes(t.id)},{Blob:staging(r.owner)}]},
    to:{Array:[{Blob:bytes(r.owner)}]},amt:{Nat:r.gross-r.fee},fee:{Nat:r.fee},
    memo:{Blob:Uint8Array.from(memo)},ts:{Nat:tx.ts.Nat}});
  return tx.ts.Nat;
}

async function custody(s,settled = false) {
  const {tokens,t,supply} = s;
  const height = await heights(tokens);
  assert.deepEqual(height,[6n,settled ? 13n : 12n,4n]);
  const vault = await Promise.all(tokens.map(token => token.balance(t.id)));
  assert.deepEqual(vault,[3000n,settled ? 3400n : 3500n,2996n]);
  const staged = [], returned = [];
  for (const token of tokens) {
    for (const owner of [t.lp,t.trader]) {
      staged.push(await token.balance(t.id,staging(owner)));
      returned.push(await token.balance(owner));
    }
  }
  assert.deepEqual(staged,[3n,21n,0n,21n,0n,0n]);
  assert.deepEqual(returned,[97n,0n,98n,settled ? 98n : 0n,96n,17n]);
  // Every stage was freshly minted with its fee. Only actual outgoing
  // transfers burn further fees. The first ledger also holds the top-up.
  assert.deepEqual(await supplies(tokens),[supply[0]+121n,supply[1]+119n-(settled?2n:0n),supply[2]+113n]);
  return {height,vault,staged,returned};
}

async function inventory(ctx,image,s,states) {
  const {t,f,foreign,entries,sentAt} = s;
  const as = who => client(ctx.pic,t.id,image.wire,who);
  const admin = as(f.gov);
  const trust = await admin('trusted_ledgers');
  assert.deepEqual(trust,{pool:bytes(t.id),version:1n,capacity:16,ledgers:[bytes(foreign.id)]});
  const limits = await admin('operator_limits');
  assert.deepEqual([limits.staged0_used,limits.staged1_used,limits.foreign_used],[2,2,2]);
  const open = [], pages = [];
  for (const offset of [0,32,64,96,128]) {
    const page = await admin('recovery_obligations',offset);
    assert.equal(page.version,limits.version);
    assert.deepEqual(page.next,offset < 128 ? {some:offset+32} : null);
    open.push(...page.open);
    pages.push(page.open.length);
  }
  // Controller pages follow physical slots, including the 126 empty
  // foreign slots between the populated foreign and paired accounts.
  const outstanding = [], observed = [];
  for (const [i,r] of entries.entries()) {
    const row = await status(as(r.owner),r);
    const expected = {...r.status,state:states[i],block:states[i] === PAID ? {some:blocks[i]} : null};
    assert.deepEqual(row,expected);
    observed.push(row.state);
    if (row.state === UNKNOWN) outstanding.push({slot:r.slot,item:{
      owner:bytes(r.owner),ledger:bytes(r.ledger),paired:r.slot>=128,sent_at:sentAt[i],status:row,
    }});
  }
  assert.deepEqual(open,outstanding.sort((a,b)=>a.slot-b.slot).map(r=>r.item));
  const trader = as(t.trader), balances = await trader('balances');
  assert.deepEqual(balances,t.credit);
  assert.deepEqual(await trader('operation',t.hold.id),t.pending);
  return {states:observed,open:open.length,pages,trust:trust.version,held:balances.reserved1};
}

export async function prepareReturns(ctx,images) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  assert.equal(images.path,'direct');
  const f = await fixture(ctx,images,{count:1,modes:[1]});
  const [t] = f.targets;
  const foreign = await ledger(ctx,t.id,4n);
  foreign.admin = actor(ctx,foreign,ctx.sender);
  const tokens = [...t.ledgers,foreign];
  const as = who => client(ctx.pic,t.id,images.source.wire,who);
  assert.equal(await as(f.gov)('trust_foreign',bytes(foreign.id),true),true);
  assert.deepEqual(tokens.map(x=>x.fee),[3n,2n,4n]);
  const initial = await heights(tokens), supply = await supplies(tokens);
  assert.deepEqual(initial,[2n,9n,0n]);
  for (const owner of [t.lp,t.trader])
    assert.deepEqual(Uint8Array.from(await as(owner)('staging_subaccount')),staging(owner));
  const entries = [], sentAt = [];
  const expires = await deadline(ctx.pic);
  for (const [asset,token] of tokens.entries()) {
    await stage(ctx,t,token,t.lp,100n,initial[asset]);
    await stage(ctx,t,token,t.trader,21n,initial[asset]+1n);
    for (const [i,owner] of [t.lp,t.trader].entries()) {
      const slot = asset === 2 ? i : 128 + 2*asset + i;
      const r = {owner,ledger:token.id,slot,expires,id:1n,gross:i ? 21n : 100n,fee:token.fee};
      const n = entries.length, state = initialStates[n];
      await token.admin.set_fault(state === UNKNOWN ? 2 : state === REFUSED ? 1 : 0);
      const reply = await send(as(owner),r);
      assert.deepEqual(reply,{code:0,state,id:1n,gross:r.gross,fee:r.fee,expires,
        block:state === PAID ? {some:blocks[n]} : null});
      entries.push({...r,status:reply});
      sentAt.push(state === REFUSED ? null : await receipt(t,token,r,blocks[n]));
    }
  }
  // A later deposit belongs to the staging owner. An earlier missing
  // reply must not convert it into pool inventory or consume it on replay.
  await stage(ctx,t,tokens[0],t.lp,3n,5n);
  await ctx.pic.tick(12);
  await assert.rejects(as(t.trader)('recovery_obligations',0),/controller required/);
  await bindReturns(ctx,images,f,t,foreign,entries);
  const s = {f,t,foreign,entries,tokens,initial,supply,sentAt,host:local(ctx,images,f)};
  s.before = await custody(s);
  s.admitted = await inventory(ctx,images.source,s,initialStates);
  assert.deepEqual(s.admitted.pages,[1,0,0,0,2]);
  return s;
}

async function upgrade(ctx,images,s) {
  const {host,f,t} = s, pool = t.id.toText();
  const dir = mkdtempSync(join(tmpdir(),'rangeswap-returns-'));
  try {
    const batch = 'returns';
    let plan;
    const open = () => coordinator(dir,host,key=>key===batch ? plan : null);
    plan = await open().review(batch,selection(f,images.source));
    await open().admit(batch);
    const result = await open().run(batch);
    assert.deepEqual(open().status(batch),result);
    assert.equal(result.tasks.length,1);
    const [task] = result.tasks;
    assert.deepEqual([task.stage,task.pool,task.creation,task.revision,result.confirmed],
      ['Done',pool,String(t.creation),f.revision+1,1],JSON.stringify(result));
  } finally { rmSync(dir,{recursive:true,force:true}); }
  assert.equal((await host.profile(pool,String(t.creation))).digest,images.destination.wasmSha256);
  assert.deepEqual(await host.backups(pool),[]);
  assert.equal(await host.mode(pool),1);
  assert.equal(await host.dispatchPaused(pool,true),false);
  assert.equal((await f.govern('metadata')).changes,f.revision+1);
  const retained = await inventory(ctx,images.destination,s,initialStates);
  assert.deepEqual(retained,s.admitted);
  assert.deepEqual(await inventory(ctx,images.source,s,initialStates),retained);
  const kept = await custody(s);
  assert.deepEqual(kept,s.before);
  return {kept,retained};
}

async function resolve(ctx,images,s) {
  const {t,entries,tokens} = s;
  const clients = [images.source,images.destination].map(image =>
    owner => client(ctx.pic,t.id,image.wire,owner));
  const states = [...initialStates], open = [];
  for (const r of entries) {
    for (const as of clients) {
      const call = as(r.owner);
      assert.deepEqual(await send(call,r),r.status);
      assert.equal((await send(call,{...r,gross:r.gross+1n})).code,6);
      if (r.status.state === UNKNOWN) assert.equal((await send(call,{...r,id:2n})).code,7);
    }
  }
  // Try the other owner's transfer on each ledger. On the foreign ledger
  // this is another real return, with the same request ID and a different slot.
  for (const [asset,token] of tokens.entries()) {
    const i = asset * 2, r = entries[i], hint = blocks[i];
    const method = reconcileMethod(r), id = bytes(token.id);
    const owner = clients[asset%2](r.owner);
    assert.equal(await clients[1](t.trader)(method,id,r.id,hint),false);
    assert.equal(await owner(method,id,2n,hint),false);
    assert.equal(await owner(method,id,r.id,asset === 2 ? 3n : hint-1n),false);
    assert.deepEqual(await status(owner,r),r.status);
    assert.equal(await owner(method,id,r.id,hint),true);
    states[i] = PAID;
    for (const as of clients) {
      const call = as(r.owner);
      assert.equal(await call(method,id,r.id,hint),false);
      assert.deepEqual(await send(call,r),{...r.status,state:PAID,block:{some:hint}});
    }
    const step = await inventory(ctx,images.destination,s,states);
    assert.equal(step.open,2-asset);
    open.push(step.open);
    assert.deepEqual(await heights(tokens),s.before.height);
  }
  const dust = {...entries[0],id:2n,gross:3n,expires:await deadline(ctx.pic)};
  assert.equal((await send(clients[1](t.lp),dust)).code,1);
  for (const as of clients) {
    for (const i of [4,5]) {
      const r = entries[i];
      assert.equal(await as(r.owner)('verify_mistransfer_receipt',bytes(r.ledger),r.id,blocks[i]),true);
    }
  }
  const final = await inventory(ctx,images.source,s,states);
  assert.deepEqual(await inventory(ctx,images.destination,s,states),final);
  const reconciled = await custody(s);
  assert.deepEqual(reconciled,s.before);
  return {final,open,reconciled};
}

export async function seed(ctx) {
  pocket(ctx);
  const images = await releases('direct');
  const s = await prepareReturns(ctx,images);
  const {f,t,tokens,entries,admitted,before,initial} = s;
  const {kept,retained} = await upgrade(ctx,images,s);
  const {final,open,reconciled} = await resolve(ctx,images,s);
  const {output:{gross,fee,block}} = await settleHold(ctx,images,f);
  const settled = await custody(s,true);
  const end = (await f.govern('metadata')).changes;
  assert.equal(end,f.revision+1);
  assert.equal(block.some,12n);
  const trader = client(ctx.pic,t.id,images.destination.wire,t.trader);
  const report = {registry:V5,from:images.source.wasmSha256,to:images.destination.wasmSha256,
    pool:t.id.toText(),creation:t.creation,ledgers:tokens.map(token=>token.id.toText()),
    start:f.revision,end,mode:t.mode,trust:admitted.trust,slots:entries.map(r=>r.slot),
    fees:tokens.map(token=>token.fee),states:[admitted.states,retained.states,final.states],blocks,
    heights:[initial,before.height,kept.height,reconciled.height,settled.height],
    vault:[before.vault,settled.vault],staged:before.staged,returned:before.returned,
    held:[admitted.held,retained.held,final.held,(await trader('balances')).reserved1],
    pages:admitted.pages,open:[admitted.open,retained.open,...open],withdrawal:{gross,fee,net:gross-fee,block:block.some}};
  console.log('UPGRADE14_RETURNS',JSON.stringify(report,(_,v)=>typeof v === 'bigint' ? String(v) : v));
  return 'Six return histories survived registered KEEP. Three missing replies reconciled without resending.';
}
