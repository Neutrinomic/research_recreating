// Local PocketIC. Both independent ledgers will pay the same wallet, for
// the same amount, request number and block index, before either recovery.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../../peers/ledger/idl.mjs';
import {alice, bob, deadline} from '../../../test/rehearse.mjs';
import {releases, verified} from '../../../test/official/release.mjs';
import {seed as register, deploy, readTransfer, checkTransfer} from '../../../target/registered14v5/final/official.mjs';
import {icrc3Reader} from '../certified.mjs';
import {receiptFinder} from './finder.mjs';
export {args} from '../../../test/chunked.mjs';

const principal = bytes => Principal.fromUint8Array(Uint8Array.from(bytes));
const gov = Principal.selfAuthenticating(new TextEncoder().encode('registry/governance'));
const id = 1n, gross = 100n, fee = 3n, block = 5n;

function localReader(pic) {
  const anonymous = Principal.anonymous();
  return icrc3Reader({
    getPrincipal: async () => anonymous,
    async query(canisterId, {methodName, arg}) {
      assert.ok(['icrc3_get_tip_certificate', 'icrc3_get_blocks'].includes(methodName));
      const reply = await pic.queryCall({canisterId, sender: anonymous, method: methodName, arg});
      return {status: 'replied', reply: {arg: new Uint8Array(reply)}};
    },
  });
}

// Generate real history without making any further transfers. Revoke the
// grant in the last block and include every approval fee in the wallet audit.
async function approvals(actor, vault, start, count) {
  let expected = 0n;
  for (let i = 0n; i < count; ++i) {
    const amount = i + 1n === count ? 0n : i + 1n;
    assert.deepEqual(await actor.icrc2_approve({
      spender: vault, amount, fee: [fee], expected_allowance: [expected],
      from_subaccount: [], expires_at: [], memo: [], created_at_time: [],
    }), {Ok: start + i});
    expected = amount;
  }
}

async function timedReturn(ctx, config, peer, accounts) {
  const {pic, canisterId: pool, baseline: {wire}} = ctx;
  const {ledger, kind, query, reader, file} = config;
  const {actor} = peer;
  const {wallet, stage, vault} = accounts;
  const paired = kind === 'paired';
  const raw = ledger.toUint8Array();
  const send = wire[paired ? 'return_staged' : 'withdraw_mistransfer'];
  const status = () => query(paired ? 'staged_return_status' : 'mistransfer_status', raw);
  const history = () => reader.blocks(ledger, {start: block, length: 1n});
  const balance = account => actor.icrc1_balance_of(account);
  const audit = async (available, staged, length) => {
    assert.equal(await balance(wallet), available);
    assert.equal(await balance(stage), staged);
    assert.equal(await balance(vault), paired ? 1n : 0n);
    assert.equal((await history()).log_length, length);
  };
  if (!paired) await approvals(actor, vault, 1n, 3n);
  const before = paired ? 12992n : 12993n;
  await audit(before, 0n, 4n);
  assert.equal((await status()).id, 0n);
  const finder = receiptFinder(config);
  await finder.start();
  finder.invalidate();
  assert.equal(JSON.parse(await readFile(file, 'utf8')).tip.index, '3');
  assert.deepEqual(await actor.icrc1_transfer({
    to: stage, amount: gross, fee: [fee], from_subaccount: [], memo: [], created_at_time: [],
  }), {Ok: 4n});
  await audit(before - gross - fee, gross, 5n);

  // The return checks balance and fee before sending. Advance one round
  // at a time until the ledger commits and starts creating its first archive.
  // Awaiting ingress immediately would run the bounded callback to completion.
  const expires = await deadline(pic);
  const ticket = await pic.client.submitCall({
    canisterId: pool, sender: alice, method: send.methodName,
    payload: send.encodeRequest([raw, id, gross, fee, expires]),
  });
  for (let i = 0; i < 20; ++i) {
    await pic.tick();
    if ((await history()).log_length === 6n) break;
  }
  assert.equal((await history()).log_length, 6n);
  assert.equal((await status()).state, 1);
  await pic.advanceTime(65_000);
  await pic.tick(20);
  const reply = send.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  assert.deepEqual({...reply}, {code: 0, state: 2, id, gross, fee, expires, block: null});
  assert.deepEqual(await status(), reply);
  const delivered = before - 2n * fee;
  await audit(delivered, 0n, 6n);

  // Move block 5 from the ledger to its official archive. Check the actual
  // archive module and full transfer independently of the certified walker.
  await approvals(actor, vault, 6n, 5n);
  await pic.tick(20);
  const after = delivered - 5n * fee;
  await audit(after, 0n, 11n);
  const tx = await readTransfer(ctx, peer, block, true);
  checkTransfer(tx, stage, wallet, gross, fee);
  const memo = Buffer.from(tx.memo.Blob);
  assert.equal(memo.subarray(0, 8).toString(), 'rsxback1');
  assert.equal(memo.readBigUInt64BE(8), paired ? 128n : 0n);
  assert.equal(memo.readBigUInt64BE(16), id);
  assert.ok(tx.ts.Nat < expires);
  assert.deepEqual(await status(), reply);
  const evidence = {kind, before, delivered, after, vault: paired ? 1 : 0, archived: block};
  return {config, status, held: reply, audit: () => audit(after, 0n, 11n), evidence};
}

// Apply the same controls to two real rows. All calls to the ledger remain
// anonymous. The signer below records any unapproved dispatch.
async function controls(config, other, candidate, held) {
  const {rootKey, file, query, kind, owner, reader} = config;
  const saved = await readFile(file,'utf8');
  let updates = 0;
  const signer = {rootKey,getPrincipal:async () => owner,async update() { ++updates; }};
  const yes = async () => true;
  const desk = change => async (method,...args) => change(method,await query(method,...args));
  const change = (method,fn) => desk((name,r) => name === method ? fn(r) : r);
  const status = kind === 'paired' ? 'staged_return_status' : 'mistransfer_status';
  await assert.rejects(receiptFinder({...config,file:other.file}).review(), /checkpoint/);
  await assert.rejects(receiptFinder({...config,id:2n}).review(), /checkpoint/);
  await assert.rejects(receiptFinder({...config,rootKey:Uint8Array.of(1)}).review(), /checkpoint/);
  await assert.rejects(receiptFinder({...config,creation:config.creation+1n}).review(), /checkpoint/);
  await assert.rejects(receiptFinder({...config,owner:bob}).review(), /checkpoint/);
  await assert.rejects(receiptFinder({...config,query:change(status,r=>({...r,fee:2n}))}).review(),
    /terms changed/);
  await assert.rejects(receiptFinder({...config,
    query:change('owner_activity',r=>({some:{...r.some,owner:bob.toUint8Array()}}))}).review(),
    /Wrong owner/);
  await assert.rejects(receiptFinder({...config,
    query:change('staging_subaccount',()=>new Uint8Array(32))}).review(),/staging/);
  const start = receiptFinder({...config,file:file+'-late'});
  await assert.rejects(start.start(), /already exists/);
  await assert.rejects(receiptFinder(config).start(), /checkpoint exists/);
  assert.equal(await readFile(file,'utf8'),saved);
  const short = receiptFinder({...config,file:file+'-short',maxBlocks:10});
  await assert.rejects(short.review(), /budget/);
  const genesis = await receiptFinder({...config,file:file+'-genesis',maxBlocks:11}).review();
  assert.equal(genesis.block,block);
  assert.equal(genesis.method,candidate.method);
  const sent = receiptFinder({...config,query:change(status,r=>({...r,state:1}))});
  assert.equal((await sent.review()).action,'wait');
  if (kind === 'foreign') {
    const revoked = receiptFinder({...config,query:change('trusted_ledgers',r=>({...r,ledgers:[]}))});
    assert.equal((await revoked.review()).action,'untrusted');
  }

  const finder = receiptFinder(config);
  const declined = await finder.review();
  assert.equal(await finder.confirm(declined,signer,async () => 1),null);
  await assert.rejects(finder.confirm(declined,signer,yes), /current evidence/);
  const altered = await finder.review();
  await assert.rejects(finder.confirm(altered,signer,async copy => {copy.block = 0n; return true;}),/changed/);
  const fresh = await finder.review();
  await assert.rejects(finder.confirm({...fresh},signer,yes), /current evidence/);
  await assert.rejects(finder.confirm(fresh,{...signer,getPrincipal:async () => bob},yes),/signing owner/);
  const lost = await finder.review();
  await assert.rejects(finder.confirm(lost,signer,async () => {finder.invalidate();return true;}),/changed/);
  let changed = false;
  const racing = receiptFinder({...config,
    query:change('pool_terms',r=>changed ? {...r,epoch:r.epoch+1n} : r)});
  await assert.rejects(racing.confirm(await racing.review(),signer,async () => {
    changed = true; return true;
  }),/review changed/);
  let valid = true;
  const absent = receiptFinder({...config,
    reader:{...reader,tip:(...args)=> valid ? reader.tip(...args) : []}});
  await assert.rejects(absent.confirm(await absent.review(),signer,async () => {
    valid = false; return true;
  }), /no certified/);
  assert.equal(updates,0);
  assert.deepEqual(await query(status,config.ledger.toUint8Array()),held);
  assert.equal(JSON.parse(await readFile(file,'utf8')).revision,0);
}

async function recover(ctx, row, other) {
  const {config, status, held} = row;
  const {pool, owner, rootKey, ledger, kind, wire, file, reader} = config;
  const method = kind === 'paired' ? 'reconcile_staged_return_at' : 'reconcile_mistransfer_at';
  const otherStatus = await other.status();
  const saved = await readFile(file, 'utf8');
  let omitted = false;
  const missing = {...reader, async blocks(peer, range) {
    const page = await reader.blocks(peer, range);
    if (peer.toText() === ledger.toText()) return page;
    const blocks = page.blocks.filter(item => item.id !== block);
    if (blocks.length < page.blocks.length) omitted = true;
    return {...page, blocks};
  }};
  await assert.rejects(receiptFinder({...config, reader: missing}).review(), /incomplete archive page/);
  assert.equal(omitted, true);
  await assert.rejects(receiptFinder({...config, reader: {...reader, tip: async () => []}}).review(),
    /no certified ledger tip/);
  assert.equal(await readFile(file, 'utf8'), saved);
  assert.deepEqual(await status(), held);

  const checkReview = plan => {
    assert.deepEqual([plan.action, plan.kind, plan.id, plan.ledger, plan.block, plan.method,
      plan.gross, plan.fee, plan.net],
      ['reconcile', kind, id, ledger.toText(), block, method, gross, fee, gross - fee]);
  };
  const first = receiptFinder(config);
  const candidate = await first.review();
  assert.ok(Object.isFrozen(candidate));
  checkReview(candidate);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).tip.index, '10');
  first.invalidate();
  await controls(config,other.config,candidate,held);
  assert.deepEqual(await status(), held);

  // Restart from disk with no prior in-memory review. The tip is still
  // checked, but no verified history should need downloading again.
  const resumed = receiptFinder({...config, reader: {...localReader(ctx.pic),
    blocks: async () => assert.fail('rescanned verified history')}});
  const plan = await resumed.review();
  checkReview(plan);
  let approvals = 0, updates = 0;
  const signer = {
    rootKey,
    getPrincipal: async () => owner,
    async update(canisterId, {methodName, arg}) {
      assert.equal(approvals, 1);
      assert.equal(++updates, 1);
      assert.equal(canisterId.toText(), pool.toText());
      assert.equal(methodName, method);
      assert.deepEqual(wire[method].decodeRequest(arg), [ledger.toUint8Array(), id, block]);
      const reply = await ctx.pic.updateCall({canisterId, sender: owner, method: methodName, arg});
      if (kind === 'foreign') throw Error('Simulate lost pool reply after commit');
      return {reply: new Uint8Array(reply)};
    },
  };
  const result = await resumed.confirm(plan, signer, async copy => {
    checkReview(copy);
    assert.equal(updates, 0);
    assert.equal(++approvals, 1);
    return true;
  });
  assert.deepEqual([approvals, updates, result.accepted, result.state, result.block], [1, 1, true, 'paid', block]);
  assert.equal(result.reply,kind === 'paired' ? true : null);
  await assert.rejects(resumed.confirm(plan,signer,async () => true),/current evidence/);
  const journal = JSON.parse(await readFile(file,'utf8'));
  assert.equal(journal.revision,1);
  assert.deepEqual(journal.intent,{action:'reconcile',block:String(block)});
  const wrong = receiptFinder({...config,query:async (name,...args) => {
    const result = await config.query(name,...args);
    return name.endsWith('_status') ? {...result,block:{some:0n}} : result;
  }});
  const mismatch = await wrong.review();
  assert.deepEqual([mismatch.action,mismatch.block,mismatch.method],['uncertain',null,null]);
  assert.deepEqual(await other.status(), otherStatus);
  assert.deepEqual({...await status()}, {...held, state: 3, block: {some: block}});
  await row.audit();
  await other.audit();
  return {...row.evidence, checkpoints: [3, 10], method, approvals, updates, reply: result.reply, state: result.state};
}

export async function seed(ctx) {
  const {pic, canisterId: pool, baseline, callAs} = ctx;
  await pic.resetCertifiedTime();
  await register(ctx);
  const {wire} = baseline;
  const query = (method, ...args) => {
    assert.equal(wire[method].mode, 'query');
    return callAs(alice, baseline, method, ...args);
  };
  const {creation, registry: registration} = await query('pool_terms');
  const registry = principal(registration);
  assert.ok(creation > 0n);
  const metadata = await query('metadata');
  const ledger0 = principal(metadata.ledger0), ledger1 = principal(metadata.ledger1);
  const actor = pic.createActor(idlFactory, ledger1);
  actor.setPrincipal(alice);
  const {archiveHash} = await verified(releases[1]);
  const paired = {actor, id: ledger1, archiveHash};
  const foreign = await deploy(ctx, 1);
  assert.equal(new Set([ledger0, ledger1, foreign.id, registry, pool, alice, bob, gov, ctx.sender]
    .map(p => p.toText())).size, 9);
  assert.equal(await callAs(gov, baseline, 'trust_foreign', foreign.id.toUint8Array(), true), true);
  assert.equal(await callAs(gov, baseline, 'set_mode', 1), true);
  const initial = await query('balances');
  assert.equal(initial.reserved0, 198n);
  const accounts = {
    wallet: {owner: alice, subaccount: []}, vault: {owner: pool, subaccount: []},
    stage: {owner: pool, subaccount: [Uint8Array.from(await query('staging_subaccount'))]},
  };
  const dir = await mkdtemp(join(tmpdir(), 'rangeswap-finder-'));
  try {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    const rows = [];
    for (const [kind, peer] of [['paired', paired], ['foreign', foreign]]) {
      const ledger = peer.id;
      const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(ledger)));
      const config = {pool, owner: alice, registry, creation, ledger0, ledger1, ledger, kind, id,
        file: join(dir, kind), reader: localReader(pic), rootKey, wire, query, pageSize: 4};
      rows.push(await timedReturn(ctx, config, peer, accounts));
    }
    const payments = [];
    for (const [i, row] of rows.entries()) {
      payments.push(await recover(ctx, row, rows[1 - i]));
    }
    for (const row of rows) {
      const final = await receiptFinder(row.config).review();
      assert.deepEqual([final.action, final.block], ['paid', block]);
      await row.audit();
    }
    assert.deepEqual(await query('balances'), initial);
    console.log('RECEIPT_FINDER ' + JSON.stringify({
      pool: baseline.wasmSha256,
      registry: 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf',
      ledgers: releases.map(r => r.ledger), archive: archiveHash, creation,
      controls: ['missing archived payment', 'missing certified tip', 'scope', 'changed fee', 'late enrollment',
        'genesis', 'budget', 'sent', 'revoked', 'approval', 'stale policy', 'lost reply', 'wrong paid block'], payments, reserved0: initial.reserved0,
    }, (_, v) => typeof v === 'bigint' ? String(v) : v));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
