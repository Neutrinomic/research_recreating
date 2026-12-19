// Real C13 admissions on a registered local pool. The original LP and
// trader's BadFee hold must survive both the pressure run and the KEEP.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {deadline, intent, named, waitFor} from '../../../test/rehearse.mjs';
import {bytes, client} from '../../registry/test/wallet.mjs';
import {pull} from '../fixture.mjs';

const assert = new Assert({strict:true, skipPrototype:true});
const MAX = (1n << 64n) - 1n, GROSS = 4000n, PREFIX = 32768;
const anonymous = Principal.anonymous();
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;
const credit = (high, available0, available1) => ({high, available0, available1, reserved0:0n, reserved1:0n});

function local(pic) {
  const url = new URL(pic.client.serverClient.baseUrl);
  assert.ok(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    && url.port && /^\/instances\/\d+$/.test(pic.client.instancePath), 'loopback PocketIC required');
}

// One outstanding ingress per independent LP, with a separate request
// sequence for each one. Every actual response must decode to success.
async function fill(pic, wire, t, maker, owners, fees) {
  const lp = client(pic, t.id, wire, maker);
  const base = {...fees, position:0n, lower:0, upper:0, desired0:0n, desired1:0n, liquidity:[],
    minimum0:0n, minimum1:0n, other:bytes(anonymous), limit:0, order:0n, subaccount:[]};
  for (const [i, owner] of owners.entries()) {
    const id = 3n + 2n * BigInt(i), position = BigInt(i + 2);
    assert.equal(await lp('liquidity', {...base, id, op:1, lower:-60, upper:60,
      desired0:3000n, desired1:3000n}), 0);
    assert.equal((await lp('liquidity_receipt', id)).position, position);
    assert.equal(await lp('liquidity', {...base, id:id+1n, op:6, position, other:bytes(owner)}), 0);
  }
  const method = wire.liquidity, service = Buffer.from(bytes(t.id)).toString('base64');
  const last = owners.map(() => 0n);
  const approval = id => bytes(id % 2n ? maker : anonymous);
  let total = 5 + 4 + 2 * owners.length;
  assert.equal((await lp('admission_capacity')).admissions, total);
  for (let milestone = 4096; milestone <= PREFIX; milestone += 4096) {
    while (total < milestone) {
      const tickets = [];
      for (let i = 0; i < owners.length && total + tickets.length < milestone; ++i) {
        const id = ++last[i];
        const args = {...base, id, op:5, position:BigInt(i+2), other:approval(id)};
        tickets.push(await pic.client.submitCall({canisterId:t.id, sender:owners[i],
          method:method.methodName, payload:method.encodeRequest([args])}));
      }
      const final = await pic.client.awaitCall(tickets.at(-1));
      for (const [i, ticket] of tickets.entries()) {
        const result = i === tickets.length - 1 ? final : await pic.client.ingressStatus({
          messageId:{effective_principal:{CanisterId:service}, message_id:ticket.messageId},
        }) ?? await pic.client.awaitCall(ticket);
        assert.equal(method.decodeResponse(new Uint8Array(result.body)), 0);
      }
      total += tickets.length;
    }
    assert.equal((await lp('admission_capacity')).admissions, milestone);
    console.log('RENEWED_PREFIX', milestone);
  }
  for (const [i, owner] of owners.entries()) {
    const p = await lp('position', BigInt(i+2));
    assert.deepEqual([p.owner, p.approved, p.approval_version],
      [bytes(owner), approval(last[i]), 1n + last[i]]);
    assert.deepEqual(await client(pic, t.id, wire, owner)('balances'), credit(last[i], 0n, 0n));
  }
}

async function retained(pic, wire, f, admissions) {
  const [t] = f.targets;
  const admin = client(pic, t.id, wire, f.gov);
  const trader = client(pic, t.id, wire, t.trader);
  assert.deepEqual(await client(pic, t.id, wire, t.lp)('position', 1n), t.position);
  assert.deepEqual(await trader('operation', t.hold.id), t.pending);
  assert.deepEqual(await trader('balances'), t.credit);
  assert.equal(await t.ledgers[1].balance(t.trader), 0n);
  const h = await admin('operator_health');
  assert.deepEqual([h.mode, h.admissions, h.users, h.pending_operations,
    h.workflow_pending, h.logical_calls, h.physical_calls], [0, admissions, 36, 1, 0, 0, 0]);
  const s = await admin('get_swap_record_state');
  assert.equal(s.scanned, s.legacy_end);
  assert.deepEqual([s.completed, s.visible, s.pending, s.acknowledged],
    [admissions-1, admissions-1, admissions-1, 0]);
  const page = await admin('get_pending_sync_data', null);
  assert.deepEqual(page.state, s);
  assert.equal(page.rows.length, 100);
}

async function vaults(t, alice, paid0, paid1) {
  // 33 LP deposits per ledger plus the original trader's token 1 credit.
  for (const [i, paid] of [paid0, paid1].entries()) {
    const token = t.ledgers[i];
    assert.equal(await token.balance(t.id), 99000n + (i ? 500n : 0n) + (paid ? 0n : GROSS));
    assert.equal(await token.balance(alice), paid ? GROSS - token.fee : 0n);
  }
}

function checkStatus(s, request, block) {
  const {id, zero_for_one, expires, fee0, fee1} = request;
  assert.deepEqual([s.id, s.route, s.zero_for_one, s.expires, s.requested, s.settled],
    [id, 7, zero_for_one, expires, GROSS, true]);
  assert.deepEqual([s.output.state, s.output.gross, s.output.fee, s.output.block],
    [block === null ? 5 : 4, GROSS, zero_for_one ? fee0 : fee1, block === null ? null : {some:block}]);
}

async function renew(pic, read, t, zero, id, refuse) {
  const [a, b] = t.ledgers, token = zero ? a : b;
  const q = await read('renewal_capacity', zero);
  assert.deepEqual([q.reason, q.next, q.available, q.reserved, q.attempts, q.ledger, q.fee0, q.fee1],
    ['ready', id, GROSS, 0n, 0, bytes(token.id), a.fee, b.fee]);
  const expires = (BigInt(Math.floor(await pic.getTime())) + 180000n) * 1000000n;
  const request = {id, zero_for_one:zero, amount:GROSS, ledger:q.ledger,
    fee0:q.fee0, fee1:q.fee1, epoch:q.epoch, expires};
  const tip = await height(token), block = refuse ? null : tip;
  if (refuse) await token.admin.set_fault(1);
  assert.deepEqual(await read('renew_withdrawal', request), {id, code:0, reason:'accepted'});
  for (let turn = 0; turn < 80; ++turn) {
    const s = await read('renewal_status', zero, id);
    if (s.id === id && s.settled) {
      checkStatus(s, request, block);
      assert.equal(await height(token), refuse ? tip : tip+1n);
      if (!refuse) assert.equal(await read('verify_renewal_receipt', zero, id, block), true);
      return {request, block};
    }
    await pic.tick(2);
  }
  assert.fail('Renewal still pending for request ' + id);
}

export async function pressure({pic}, {source:{wire}}, f) {
  local(pic);
  const [t] = f.targets, [a, b] = t.ledgers;
  assert.deepEqual(t.owners, [t.lp, t.trader]);
  assert.ok(t.pending?.output.state === 7 && !t.pending.settled);
  const alice = named('renewed/alice'), maker = named('renewed/maker');
  const owners = Array.from({length:32}, (_, i) => named('renewed/lp/' + i));
  t.owners.push(alice, maker, ...owners);
  const read = client(pic, t.id, wire, alice);
  const fees = {fee0:a.fee, fee1:b.fee, expires:await deadline(pic)};
  await pull(pic, wire, t.id, alice, a, fees, 0, 1n, GROSS);
  await pull(pic, wire, t.id, alice, b, fees, 1, 42n, GROSS);
  for (const [i, token] of t.ledgers.entries()) {
    await pull(pic, wire, t.id, maker, token, fees, i, BigInt(i+1), 96000n);
  }
  await fill(pic, wire, t, maker, owners, fees);
  await vaults(t, alice, false, false);
  assert.deepEqual(await read('balances'), credit(42n, GROSS, GROSS));

  // The last sixteen ordinary IDs have room only for protected exits.
  // A definite refusal restores the gross and does not append a block.
  const start = [await height(a), await height(b)];
  const expires = await deadline(pic);
  for (let i = 0; i < 16; ++i) {
    const zero = i < 8, token = zero ? a : b;
    const id = MAX - 15n + BigInt(i);
    await token.admin.set_fault(1);
    assert.equal(await read('submit', intent(id, 5, GROSS, {...fees, expires, zero_for_one:zero})), 0);
    const s = await waitFor(pic, read, id);
    assert.deepEqual([s.route, s.zero_for_one, s.output.state, s.output.gross, s.output.fee, s.output.block],
      [5, zero, 5, GROSS, token.fee, null]);
    assert.deepEqual(await read('balances'), credit(id, GROSS, GROSS));
  }
  const cap = await read('admission_capacity');
  assert.deepEqual([cap.admissions, cap.exit_attempts0, cap.exit_attempts1], [PREFIX+16, 0, 0]);
  assert.deepEqual([await height(a), await height(b)], start);
  await vaults(t, alice, false, false);
  const left = await renew(pic, read, t, true, 1n, false);
  const right = await renew(pic, read, t, false, 1n, true);
  await pic.tick(12);
  assert.deepEqual(await read('balances'), credit(MAX, 0n, GROSS));
  assert.deepEqual([await height(a), await height(b)], [start[0]+1n, start[1]]);
  assert.equal((await read('renewal_capacity', false)).reason, 'cooldown');
  await vaults(t, alice, true, false);
  await retained(pic, wire, f, PREFIX+18);
  return {alice, requests:[left.request, right.request], blocks:[left.block, right.block]};
}

async function replay(read, requests, blocks) {
  const ordinary = await read('operation', 1n);
  assert.deepEqual([ordinary.id, ordinary.route, ordinary.zero_for_one, ordinary.funding.state,
    ordinary.requested, ordinary.settled], [1n, 4, true, 4, GROSS, true]);
  const receipts = [ordinary];
  for (const [i, request] of requests.entries()) {
    const {id, zero_for_one:zero} = request;
    const s = await read('renewal_status', zero, id);
    checkStatus(s, request, blocks[i]);
    assert.deepEqual(await read('renew_withdrawal', request), {id, code:0, reason:'replayed'});
    assert.deepEqual(await read('renewal_status', zero, id), s);
    if (blocks[i] !== null) assert.equal(await read('verify_renewal_receipt', zero, id, blocks[i]), true);
    receipts.push(s);
  }
  assert.deepEqual(await read('operation', 1n), ordinary);
  return receipts;
}

// Leave the trader's unrelated fee hold for the coordinator to resume.
export async function finish({pic}, {source, destination}, f, {alice, requests, blocks}) {
  local(pic);
  const [t] = f.targets, [a, b] = t.ledgers;
  const old = client(pic, t.id, source.wire, alice);
  const current = client(pic, t.id, destination.wire, alice);
  const before = [await height(a), await height(b)];
  assert.deepEqual(requests.map(r => [r.id, r.zero_for_one]), [[1n, true], [1n, false]]);
  assert.deepEqual(blocks, [before[0]-1n, null]);
  const receipts = await replay(old, requests, blocks);
  assert.deepEqual(await replay(current, requests, blocks), receipts);
  await pic.tick(12);
  for (const read of [old, current]) assert.deepEqual(await read('balances'), credit(MAX, 0n, GROSS));
  assert.deepEqual([await height(a), await height(b)], before);
  await vaults(t, alice, true, false);
  await retained(pic, destination.wire, f, PREFIX+18);

  await pic.advanceTime(901000);
  await pic.tick(2);
  const final = await renew(pic, old, t, false, 2n, false);
  assert.equal(final.block, before[1]);
  const terms = [...requests, final.request], paid = [...blocks, final.block];
  const fresh = await replay(current, terms, paid);
  assert.deepEqual(fresh.slice(0, 3), receipts);
  assert.deepEqual(await replay(old, terms, paid), fresh);
  await pic.tick(12);
  for (const read of [old, current]) {
    assert.deepEqual(await read('balances'), credit(MAX, 0n, 0n));
    const q = await read('renewal_capacity', false);
    assert.deepEqual([q.next, q.reason], [3n, 'below_fee']);
  }
  assert.deepEqual([await height(a), await height(b)], [before[0], before[1]+1n]);
  await vaults(t, alice, true, true);
  await retained(pic, destination.wire, f, PREFIX+19);
  return final.block;
}
