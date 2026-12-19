// Local C11 → C12 KEEP. Reuse the complete terminal population and recovery
// assertions. Surround selected calls with ICRC-21 previews, forwarding the
// original caller, actual image, method, and untouched arguments exactly once.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob} from '../rehearse.mjs';
import {pocket, sha} from '../../services/upgrades/pocket.mjs';
import {seed as terminal} from './terminal.mjs';
import {verify as recover} from './recovery.mjs';
export {args} from './terminal.mjs';

const C11 = '688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0';
const C12 = 'e8152a649ca122a5501923fff552b51d773d3de4432feface2b7ac38c0775f25';
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const anonymous = Principal.anonymous();
const renew = 'renew_withdrawal';
const resume = 'resume_renewal';
const verifyReceipt = 'verify_renewal_receipt';
const settle = 'reconcile_renewal_at';
const methods = new Set([renew, resume, verifyReceipt, settle]);
const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
const display = IDL.Variant({GenericDisplay: IDL.Null, FieldsDisplay: IDL.Null});
const request = IDL.Record({
  method: IDL.Text, arg: IDL.Vec(IDL.Nat8),
  user_preferences: IDL.Record({metadata, device_spec: IDL.Opt(display)}),
});
const field = IDL.Tuple(IDL.Text, IDL.Variant({Text: IDL.Record({content: IDL.Text})}));
const response = IDL.Variant({
  Ok: IDL.Record({metadata, consent_message: IDL.Variant({
    GenericDisplayMessage: IDL.Text,
    FieldsDisplayMessage: IDL.Record({intent: IDL.Text, fields: IDL.Vec(field)}),
  })}),
  Err: IDL.Reserved,
});

async function pin(ctx, image, expected) {
  const local = pocket(ctx);
  assert.equal(image.wasmSha256, expected);
  assert.equal(sha(image.wasm), expected);
  assert.equal((await local.status(ctx.canisterId.toText())).digest, expected);
}

export async function seed(ctx) {
  await pin(ctx, ctx.baseline, C11);
  const state = await terminal(ctx);
  for (const token of state.ledgers) assert.equal((await pocket(ctx).status(token.id.toText())).digest, LEDGER);
  return state;
}

async function preview(ctx, sender, method, params, generic = false) {
  const arg = params instanceof Uint8Array ? params : ctx.current.wire[method].encodeRequest(params);
  const user_preferences = {metadata: {language: 'en', utc_offset_minutes: []},
    device_spec: [generic ? {GenericDisplay: null} : {FieldsDisplay: null}]};
  const reply = await ctx.pic.updateCall({
    canisterId: ctx.canisterId, sender, method: 'icrc21_canister_call_consent_message',
    arg: IDL.encode([request], [{method, arg, user_preferences}]),
  });
  const result = IDL.decode([response], reply)[0];
  if ('Err' in result) return null;
  assert.equal(result.Ok.metadata.language, 'en');
  const message = result.Ok.consent_message;
  if (generic) return message.GenericDisplayMessage;
  const {intent, fields} = message.FieldsDisplayMessage;
  const entries = Object.fromEntries(fields.map(([k, v]) => [k, v.Text.content]));
  assert.equal(Object.keys(entries).length, fields.length, 'ambiguous repeated field');
  return {intent, ...entries};
}

function payment(ctx, fields, t, room) {
  const asset = t.zero_for_one ? 0 : 1;
  const fee = asset === 0 ? t.fee0 : t.fee1;
  assert.equal(fields.Account, alice.toText());
  assert.equal(fields.Pool, ctx.canisterId.toText());
  assert.equal(fields.Request, String(t.id));
  assert.equal(fields['Selected ledger'], ctx.state.ledgers[asset].id.toText());
  for (const i of [0,1]) {
    assert.equal(fields['Token ' + i], ctx.state.ledgers[i].id.toText() +
      ' (transfer fee ' + t['fee' + i] + ' atoms)');
  }
  assert.ok(fields['Renewal sequence'].includes('Number ' + t.id + ' for token ' + asset));
  assert.equal(fields['Gross withdrawal'], t.amount + ' atoms of token ' + asset);
  assert.equal(fields['Transfer fee'], fee + ' atoms');
  assert.equal(fields['Net receipt if delivered'], (t.amount - fee) + ' atoms of token ' + asset);
  assert.equal(fields['Current pool fee'], room['fee' + asset] + ' atoms of token ' + asset);
  assert.equal(fields['Expires at (Unix nanoseconds)'], String(t.expires));
  assert.equal(fields.Recipient, 'Signing wallet, default account');
}

export async function verify(ctx) {
  await pin(ctx, ctx.current, C12);
  const {current, state} = ctx;
  const desk = (...args) => ctx.callAs(alice, current, ...args);
  const stored = new Map();
  const key = (side, id) => String(side) + '/' + id;
  const stats = {fresh:0, shared:0, replay:0, repriced:0, refused:0, resume:0, verify:0, reconcile:0};
  const rejected = async (who, method, args) => {
    assert.equal(await preview(ctx, who, method, args), null, method + ' unexpectedly disclosed a preview');
    stats.refused++;
  };
  async function snapshot(side, id) {
    const ledger = state.ledgers[side ? 0 : 1];
    return {room: await desk('renewal_capacity', side), op: await desk('renewal_status', side, id),
      balances: await desk('balances'), metadata: await desk('metadata'), original: await desk('operation', 1n),
      history: await ledger.history(), vault: await ledger.balance(ctx.canisterId), wallet: await ledger.balance(alice)};
  }

  async function callAs(who, image, method, ...params) {
    if (image !== current || !methods.has(method)) return ctx.callAs(who, image, method, ...params);
    const freshCall = method === renew;
    const side = freshCall ? params[0].zero_for_one : params[0];
    const id = freshCall ? params[0].id : params[1];
    const before = await snapshot(side, id);
    const {room, op, history} = before;
    const fields = await preview(ctx, who, method, params);
    const owner = who.toText() === alice.toText();
    const recorded = stored.get(key(side, id));
    if (!owner || (!freshCall && !recorded)) assert.equal(fields, null);
    if (fields) {
      const t = freshCall ? params[0] : recorded;
      payment(ctx, fields, t, room);
      if (freshCall && !recorded) {
        assert.equal(room.reason, 'ready');
        assert.equal(fields['Exact replay'], undefined);
        assert.equal(fields['Policy epoch for fresh admission'], String(t.epoch));
        assert.equal(fields['Protected renewals remaining before this request'], String(room.protected_remaining));
        assert.equal(fields['Shared renewals remaining across the pool'], String(room.shared_remaining));
        assert.match(fields.Cooldown, /900 seconds/);
        assert.match(fields.Admission, /300 seconds/);
        assert.match(fields['Exhaustion risk'], /uses one attempt/);
        if (!room.protected_remaining) {
          stats.shared++;
          assert.match(fields['Shared capacity'], /shared slot/);
        }
        if (room.protected_remaining === 1) assert.ok(fields['Last protected renewal']);
        if (id === 1n) {
          const generic = await preview(ctx, alice, method, params, true);
          assert.ok(generic.includes(fields['Net receipt if delivered']) && generic.includes(alice.toText()));
          const raw = image.wire[method].encodeRequest(params);
          await rejected(alice, method, raw.slice(0, -1));
          await rejected(alice, method, Uint8Array.from([...raw, 1]));
          await rejected(alice, method, [{...t, id:0n}]);
          await rejected(alice, method, [{...t, amount: t.amount - 1n}]);
          await rejected(alice, method, [{...t, epoch: t.epoch + 1n}]);
          await rejected(alice, method, [{...t, ledger:state.ledgers[side ? 1 : 0].id.toUint8Array()}]);
          await rejected(alice, resume, [side, id]);
          await rejected(alice, verifyReceipt, [side, id, 1n]);
          await rejected(alice, settle, [side, id, 1n]);
        }
        stats.fresh++;
      } else if (freshCall) {
        assert.ok(fields['Exact replay']);
        assert.deepEqual(t, recorded);
        if (t.fee0 !== room.fee0) stats.repriced++;
        stats.replay++;
      } else {
        assert.equal(fields['Payment leg'], '1');
        await rejected(bob, method, params);
        await rejected(anonymous, method, params);
        await rejected(alice, method, [side, 0n, ...params.slice(2)]);
        if (method === resume) {
          assert.match(fields.Effect, /recipient stay fixed/);
          stats.resume++;
        } else {
          assert.equal(fields['Ledger block to check'], String(params[2]));
          assert.match(fields['Receipt rule'], /only a hint/);
          if (method === verifyReceipt) {
            assert.match(fields.Effect, /cannot settle/);
            stats.verify++;
          } else {
            assert.match(fields.Effect, /settle an uncertain payout/);
            if (op.output.state === 3 && params[2] === 2n) stats.reconcile++;
          }
          if ([3,4].includes(op.output.state)) {
            const receipt = history.blocks.find(b => b.id === 2n);
            const tx = Object.fromEntries(Object.fromEntries(receipt.block.Map).tx.Map);
            assert.equal(fields['Original memo'], '0x' + Buffer.from(tx.memo.Blob).toString('hex'));
            assert.equal(fields['Original send time (Unix nanoseconds)'], String(tx.ts.Nat));
          }
        }
      }
    } else {
      stats.refused++;
    }
    assert.deepEqual(await snapshot(side, id), before, 'a preview changed the pool or the ledger');
    const result = await ctx.callAs(who, image, method, ...params);
    if (freshCall) {
      assert.equal(result.code === 0, Boolean(fields), result.reason);
      if (result.code === 0 && !recorded) stored.set(key(side, id), params[0]);
    }
    return result;
  }

  const summary = await recover({...ctx, callAs});
  assert.equal(stats.fresh, 11);
  assert.equal(stats.shared, 2);
  assert.ok(stats.replay >= 11 && stats.repriced > 0);
  assert.ok(stats.resume >= 10 && stats.verify >= 3 && stats.reconcile === 1);
  assert.ok(stats.refused >= 40);
  console.error('Authenticated renewal previews', stats);
  return summary + ' ICRC-21 preflight checks ' + JSON.stringify(stats);
}
