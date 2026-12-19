// Local unseeded capacity control. Only Alice receives minted ledger tokens.
// Every operation reaches the installed pool via ingress.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../peers/ledger/idl.mjs';
import {alice, bob, deadline, install, intent, named, waitFor} from './rehearse.mjs';
import {pocket} from '../services/upgrades/pocket.mjs';
export {args} from './chunked.mjs';

const boundary = 32_768;
const dose = Number(process.env.RANGESWAP_CONTINUED_ROWS ?? boundary);
const batch = 32;
const setupRows = 1 + 2 * batch;
const owners = Array.from({length: batch}, (_, i) => i ? named('continued-' + i) : alice);
const factory = named('continued-factory');
const bytes = p => p.toUint8Array();
const account = owner => ({owner, subaccount: []});
const guest = Principal.anonymous();
function as({pic, canisterId}, image, sender) {
  return async (name, ...args) => {
    const method = image.wire[name];
    const request = {canisterId, sender, method: method.methodName, arg: method.encodeRequest(args)};
    return method.decodeResponse(await (method.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
}

async function ledger(ctx, wasm, fee) {
  const {pic, canisterId} = ctx;
  const id = await install(ctx, wasm, IDL.encode(init({IDL}), [fee]));
  const admin = pic.createActor(idlFactory, id), actor = pic.createActor(idlFactory, id);
  admin.setPrincipal(ctx.sender);
  actor.setPrincipal(alice);
  const balance = owner => admin.icrc1_balance_of(account(owner));
  assert.equal(await balance(canisterId), 0n);
  assert.equal(await admin.icrc1_fee(), fee);
  return {id, fee, balance,
    async fund(amount, expires, block = 0n) {
      await admin.mint(account(alice), amount + 2n * fee);
      const approval = await actor.icrc2_approve({
        spender: account(canisterId), amount: amount + fee, expected_allowance: [0n],
        expires_at: [expires], from_subaccount: [], memo: [], fee: [fee], created_at_time: [],
      });
      assert.deepEqual(approval, {Ok: block});
    },
    history: () => admin.icrc3_get_blocks([{start: 0n, length: 32n}]),
  };
}

function approval(id, fees, i = 0) {
  return {...fees, id: BigInt(id), op: 5, position: BigInt(i + 1), lower: 0, upper: 0, desired0: 0n, desired1: 0n,
    liquidity: [], minimum0: 0n, minimum1: 0n, other: bytes(id % 2 ? guest : bob),
    limit: 0, order: 0n, subaccount: []};
}
const changedApproval = (last, fees) => ({...approval(last + 1, fees), id: BigInt(last + 2)});

// Ingress ordering is unspecified. Each owner submits only one request in a
// round. The barrier keeps the next request number from overtaking it.
async function load({pic, baseline, canisterId}, fees) {
  const method = baseline.wire.liquidity;
  const start = performance.now();
  for (let first = setupRows + 1, step = 1; first <= dose; first += batch, step++) {
    const tickets = [];
    for (let i = 0; i < batch && first + i <= dose; i++) {
      const payload = method.encodeRequest([approval((i ? 0 : setupRows) + step, fees, i)]);
      tickets.push(await pic.client.submitCall({canisterId, sender: owners[i], method: method.methodName, payload}));
    }
    // Read every ingress reply without advancing a round for every ticket.
    const last = await pic.client.awaitCall(tickets.at(-1));
    for (const [i, ticket] of tickets.entries()) {
      const effective = {CanisterId: Buffer.from(bytes(canisterId)).toString('base64')};
      const reply = i + 1 === tickets.length ? last : await pic.client.ingressStatus({
        messageId: {effective_principal: effective, message_id: ticket.messageId},
      }) ?? await pic.client.awaitCall(ticket);
      assert.ok(reply?.body, 'missing reply for ' + (first + i));
      assert.equal(method.decodeResponse(new Uint8Array(reply.body)), 0, 'admission ' + (first + i));
    }
    const accepted = first + tickets.length - 1;
    if (step === 1 || accepted % 1024 < batch || accepted === dose) {
      const ms = performance.now() - start;
      console.error('continued', {accepted, seconds: ms / 1000, perSecond: (accepted - setupRows) * 1000 / ms});
    }
  }
}

function ownerSteps(i) {
  return Math.floor((dose - setupRows + batch - 1 - i) / batch);
}

async function drained(admin, admissions, records, fills = 0n) {
  const h = await admin('operator_health');
  assert.deepEqual([h.admissions, h.records, h.users, h.unconfirmed_fills], [admissions, records, batch, fills]);
  assert.deepEqual([h.workflow_pending, h.logical_calls, h.physical_calls, h.pending_operations,
    h.reactor_outgoing, h.totals], [0, 0, 0, 0, 0n, []]);
  assert.deepEqual(await admin('open_obligations', 0, 16), []);
  return h;
}

async function samples(admin, end) {
  const samples = [];
  for (const start of [0n, end / 2n, end - 8n]) {
    const page = (await admin('history_page', start, 8)).ok;
    assert.ok(page.log_length >= end);
    assert.deepEqual(page.blocks.map(b => b.id), Array.from({length: 8}, (_, i) => start + BigInt(i)));
    samples.push(page.blocks);
  }
  return samples;
}

async function snapshot(ctx, image, ledgers) {
  const desk = as(ctx, image, alice), admin = as(ctx, image, ctx.sender);
  const meta = await desk('metadata');
  const {remaining, ...terms} = await desk('pool_terms');
  const rows = [];
  let count = 0n;
  for (const [i, owner] of owners.entries()) {
    const user = as(ctx, image, owner);
    const pos = await user('position', BigInt(i + 1));
    const steps = ownerSteps(i);
    const high = BigInt((i ? 0 : setupRows) + steps);
    assert.deepEqual(pos.owner, bytes(owner));
    assert.deepEqual(pos.approved, approval(Number(high), {}, i).other);
    assert.equal(pos.approval_version, BigInt(steps + (i ? 1 : 0)));
    const balance = await user('balances');
    assert.deepEqual([balance.high, balance.available0, balance.available1, balance.reserved0, balance.reserved1],
      [high, i ? 0n : 4000n, i ? 0n : 4000n, 0n, 0n]);
    const entry = (await user('operation_page', high - 1n, 1)).rows[0];
    assert.deepEqual([entry.op, entry.position, entry.status.id, entry.status.settled],
      [5, pos.id, high, true]);
    rows.push({pos, balance, entry});
    count += high;
  }
  assert.equal(count, BigInt(dose));
  const custody = [];
  for (const [i, token] of ledgers.entries()) {
    const vault = await token.balance(ctx.canisterId);
    assert.equal(vault, 100000n);
    assert.equal(vault, meta['inventory' + i] + rows[0].balance['available' + i]);
    const history = await token.history();
    assert.equal(history.log_length, 2n);
    custody.push({vault, history});
  }
  return {meta, terms, rows, custody, ticks: await desk('tick_infos', -887273, 8),
    deposits: [await desk('operation', 1n), await desk('operation', 2n)],
    history: await samples(admin, meta.records), activity: await desk('activity_status')};
}

async function replay(desk, fees, mint, last) {
  const auth = approval(last, fees);
  assert.equal(await desk('liquidity', mint), 0);
  assert.equal(await desk('liquidity', auth), 0);
  assert.equal(await desk('liquidity', {...auth, other: bytes(last % 2 ? bob : guest)}), 2);
  assert.equal(await desk('submit', intent(1, 4, 100000n, fees)), 0);
}

export async function seed(ctx) {
  const {pic, baseline, sender} = ctx;
  assert.equal(baseline.wire.configure, undefined, 'baseline must be unseeded');
  assert.ok(Number.isInteger(dose) && dose >= setupRows + batch && dose <= boundary);
  const wasm = await readFile(new URL('../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm', import.meta.url));
  const ledgers = [await ledger(ctx, wasm, 2n), await ledger(ctx, wasm, 3n)]
    .sort((a, b) => a.id.toText() < b.id.toText() ? -1 : 1);
  const [left, right] = ledgers;
  const desk = as(ctx, baseline, alice), admin = as(ctx, baseline, sender);
  const manager = as(ctx, baseline, factory);
  assert.equal(await admin('authorize_registry', bytes(factory)), true);
  assert.equal(await manager('activate_pool', 1n, bytes(alice), bytes(left.id), bytes(right.id),
    left.fee, right.fee, 3000, 60, [0n, 1n << 32n, 0n]), true);
  assert.equal(await admin('set_mode', 0), true);
  const fees = {fee0: left.fee, fee1: right.fee, expires: await deadline(pic)};
  for (const [i, token] of ledgers.entries()) {
    await token.fund(100000n, fees.expires);
    const request = intent(i + 1, 4, 100000n, {...fees, zero_for_one: i === 0});
    assert.equal(await desk('submit', request), 0);
    assert.equal((await waitFor(pic, desk, request.id)).funding.block.some, 1n);
    assert.equal(await token.balance(alice), 0n);
  }
  const mint = {...approval(3, fees), op: 1, position: 0n, lower: -60, upper: 60, desired0: 3000n, desired1: 3000n};
  assert.equal(await desk('liquidity', mint), 0);
  for (let i = 1; i < batch; i++) {
    assert.equal(await desk('liquidity', {...mint, id: BigInt(2 + 2 * i)}), 0);
    const transfer = {...approval(3 + 2 * i, fees, i), op: 6, other: bytes(owners[i])};
    assert.equal(await desk('liquidity', transfer), 0);
  }
  const initial = await desk('metadata');
  await load(ctx, fees);
  const records = initial.records + BigInt(dose - setupRows);
  const health = await drained(admin, dose, records);
  assert.equal(health.ordinary_remaining, boundary - dose);
  assert.equal((await desk('pool_terms')).remaining, BigInt(boundary - dose));
  assert.deepEqual({...await desk('metadata')}, {...initial, records});
  const last = setupRows + ownerSteps(0);
  const sale = intent(last + 1, 0, 1000, {...fees, minimum: 996n});
  await replay(desk, fees, mint, last);
  if (dose === boundary) {
    const quote = await desk('quote', true, 1000n);
    assert.deepEqual([quote.used, quote.gross, quote.fee], [1000n, 996n, 3n]);
    assert.equal(await desk('submit', sale), 4, 'old ordinary swap must be refused');
    assert.equal(await desk('liquidity', changedApproval(last, fees)), 4, 'old approval must be refused');
    assert.equal(await desk('submit', intent(last + 3, 5, 100n, fees)), 4, 'partial exit must be refused');
    assert.equal((await desk('operation', sale.id)).id, 0n);
  }
  await drained(admin, dose, records);
  assert.equal(await admin('set_mode', 2), true);
  assert.equal(await pocket(ctx).pause(ctx.canisterId.toText(), true), true);
  const before = await snapshot(ctx, baseline, ledgers);
  await drained(admin, dose, records + 1n);
  console.error('continued control', {dose, records: before.meta.records, last, remaining: health.ordinary_remaining});
  return {ledgers, fees, mint, last, sale, before};
}

async function capacity(ctx, admissions, records, fills) {
  const admin = as(ctx, ctx.current, ctx.sender), desk = as(ctx, ctx.current, alice);
  const h = await drained(admin, admissions, records, fills);
  const terms = await desk('pool_terms');
  assert.equal(terms.remaining, BigInt(h.ordinary_remaining));
  assert.ok(terms.remaining > 0n);
  if (!ctx.current.wire.admission_capacity) {
    assert.ok(admissions < boundary, 'the full KEEP test requires the successor capacity query');
    return;
  }
  const room = await desk('admission_capacity');
  assert.deepEqual([room.admissions, room.records, room.record_limit, room.ordinary_remaining],
    [admissions, records, h.max_records, h.ordinary_remaining]);
  assert.deepEqual([room.pending, room.extended, room.exit_attempts0, room.exit_attempts1],
    [0, admissions >= boundary, 8, 8]);
}

async function diagnostics(ctx, records, expected) {
  if (!ctx.current.wire.debug_log) return;
  const desk = as(ctx, ctx.current, alice), admin = as(ctx, ctx.current, ctx.sender);
  const count = {some: expected.length};
  await assert.rejects(desk('debug_log', count, null, 8), /controller required/);
  const {ok: page} = await admin('debug_log', count, null, 8);
  assert.equal(page.revision, records);
  assert.deepEqual(page.entries.map(e => e.tag), expected);
  assert.equal(page.entries.at(-1).index, records - 1n);
  assert.deepEqual(page.entries.at(-1).hash, page.tip.some);
  assert.equal(page.next, null);
}

export async function verify(ctx) {
  const {baseline, current, sender, canisterId, pic} = ctx;
  const {ledgers, fees, mint, last, sale, before} = ctx.state;
  const [left, right] = ledgers;
  const desk = as(ctx, baseline, alice), admin = as(ctx, baseline, sender);
  const target = canisterId.toText();
  const island = pocket(ctx);
  assert.equal(current.wire.configure, undefined, 'successor must be unseeded');
  assert.equal((await island.status(target)).digest, current.wasmSha256);
  assert.equal(await island.dispatchPaused(target, true), false);
  for (const image of [baseline, current]) assert.deepEqual(await snapshot(ctx, image, ledgers), before);
  let records = before.meta.records;
  let admissions = dose;
  await replay(desk, fees, mint, last);
  await capacity(ctx, admissions, records, 0n);
  await diagnostics(ctx, records, [...Array(7).fill('liquidity'), 'mode']);
  assert.equal(await admin('set_mode', 0), true);
  records++;

  // Use only the original client for every update. The three ordinary
  // requests refused at the cutoff now have exactly the original terms.
  assert.equal(await desk('submit', sale), 0);
  assert.equal(await desk('submit', sale), 0);
  assert.equal(await desk('submit', {...sale, amount: 999n}), 2);
  const trade = await desk('operation', sale.id);
  assert.deepEqual([trade.used, trade.gross, trade.fee, trade.settled], [1000n, 996n, 3n, true]);
  const next = changedApproval(last, fees);
  assert.equal(await desk('liquidity', next), 0);
  assert.equal(await desk('liquidity', next), 0);
  const changed = await desk('position', 1n);
  assert.equal(changed.approval_version, before.rows[0].pos.approval_version + 1n);
  assert.deepEqual(changed.approved, next.other);
  admissions += 2;
  records += 2n;
  await capacity(ctx, admissions, records, 1n);
  await diagnostics(ctx, records, ['admitted', 'liquidity']);

  // Nine partial withdrawals exceed the eight protected attempts per asset.
  // Their fees, blocks and balances provide independent checks of dispatch.
  for (let n = 0; n < 9; n++) {
    const request = intent(last + 3 + n, 5, 100n, fees);
    assert.equal(await desk('submit', request), 0);
    const op = await waitFor(pic, desk, request.id);
    assert.deepEqual([op.output.state, op.output.gross, op.output.fee, op.output.block.some],
      [4, 100n, left.fee, BigInt(n + 2)]);
    assert.equal(await desk('submit', request), 0);
    records += 4n;
    await capacity(ctx, ++admissions, records, 1n);
  }
  await diagnostics(ctx, records, ['admitted', 'assigned', 'send_recorded', 'receipt_recorded']);
  const deposit = intent(last + 12, 4, 100n, {...fees, zero_for_one: false});
  await right.fund(deposit.amount, fees.expires, 2n);
  assert.equal(await desk('submit', deposit), 0);
  const pending = await admin('operator_health');
  assert.deepEqual([pending.admissions, pending.records, pending.pending_operations], [admissions + 1, records + 1n, 1]);
  if (current.wire.admission_capacity) {
    const mine = await as(ctx, current, alice)('admission_capacity');
    const other = await as(ctx, current, owners[1])('admission_capacity');
    assert.deepEqual([mine.pending, other.pending, mine.exit_attempts0, mine.exit_attempts1], [1, 0, 8, 8]);
  }
  const funded = await waitFor(pic, desk, deposit.id);
  assert.deepEqual([funded.decision, funded.funding.state, funded.funding.block.some], [5, 4, 3n]);
  assert.equal(await desk('submit', deposit), 0);
  records += 3n;
  await capacity(ctx, ++admissions, records, 1n);
  await diagnostics(ctx, records, ['admitted', 'send_recorded', 'receipt_recorded']);

  const meta = await desk('metadata'), balances = await desk('balances');
  assert.deepEqual([meta.inventory0, meta.inventory1, meta.fee0, meta.fee1],
    [97000n, 95004n, left.fee, right.fee]);
  assert.deepEqual([balances.available0, balances.available1, balances.reserved0, balances.reserved1, balances.high],
    [2100n, 5096n, 0n, 0n, deposit.id]);
  assert.equal(await left.balance(canisterId), meta.inventory0 + balances.available0);
  assert.equal(await right.balance(canisterId), meta.inventory1 + balances.available1);
  assert.equal(await left.balance(alice), 9n * (100n - left.fee));
  assert.equal(await right.balance(alice), 0n);
  for (const [i, token] of ledgers.entries()) {
    const history = await token.history();
    assert.equal(history.log_length, i ? 4n : 11n);
    assert.deepEqual(history.blocks.slice(0, 2), before.custody[i].history.blocks);
  }
  for (const image of [baseline, current]) {
    const user = as(ctx, image, alice);
    assert.deepEqual(await user('metadata'), meta);
    assert.deepEqual(await user('balances'), balances);
    assert.deepEqual(await user('operation', deposit.id), funded);
    assert.deepEqual(await user('operation', 1n), before.deposits[0]);
    assert.deepEqual(await samples(as(ctx, image, sender), before.meta.records), before.history);
  }
  return 'KEEP preserved ' + dose + ' operations across ' + batch + ' owners. Old client reached '
    + admissions + ' admissions and ' + records + ' Rechain records with nine paid withdrawals.';
}
