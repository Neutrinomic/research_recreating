// Fresh governance installation with a simulated authorized swap sender.
// The two real ledgers are prefunded independently before governance calls.
// The full multi-canister public sale is exercised separately in launch.mjs.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {enableChunkedInstall} from './chunks.mjs';
import {installLedgers, transfer, balance} from './ledgers.mjs';
import {UNIT, DAY, launchArgs} from './harness.mjs';

const YEAR = 365n * DAY + DAY / 4n;
const STAKE = 10n * UNIT;
const WEIGHT = UNIT * 5n / 4n;
const net = 2n * UNIT - 20_000n;
const [a, b, outsider] = [11, 12, 13].map(n => Principal.selfAuthenticating(Uint8Array.of(n)));
const bytes = id => id.toUint8Array();
const scaled = (n, unit) => { assert.equal(n % unit, 0n); return Number(n / unit); };
let cfg;
export async function args(ctx) {
  enableChunkedInstall(ctx.pic, ctx.baseline);
  const create = () => ctx.pic.createCanister({sender:ctx.sender, controllers:[ctx.sender]});
  const opens = BigInt(Math.floor(await ctx.pic.getTime() / 1000));
  cfg = {
    governance:ctx.canisterId, swap:await create(), root:await create(),
    icp:await create(), token:await create(), apps:[],
    opens, closes:opens + 7n * DAY, pool:2n * (STAKE + 10_000n), reserve:100n * UNIT,
    min_raise:UNIT, min_buyers:2n, min_bid:UNIT, max_bid:UNIT, cap:2n * UNIT,
    icp_fee:10_000n, token_fee:10_000n,
  };
  if (ctx.baseline.wire.token_index) cfg.index = await create();
  return launchArgs(ctx.image, cfg);
}

export async function seed(ctx) {
  const {pic, sender, baseline, callAs, observeGraph} = ctx;
  assert.ok(!baseline.wire.seed_neurons);
  const update = (who, ...args) => callAs(who, baseline, ...args);
  const read = (...args) => update(outsider, ...args);
  await installLedgers(pic, sender, cfg, [a,b]);
  for (const owner of [a,b]) {
    const sub = await read('staking_account', bytes(owner));
    await transfer(pic, cfg.token, cfg.swap, cfg.governance, sub, STAKE, cfg.token_fee);
    await transfer(pic, cfg.icp, owner, cfg.governance, [], UNIT - cfg.icp_fee, cfg.icp_fee);
    assert.equal(await balance(pic, cfg.token, cfg.governance, sub), STAKE);
  }
  assert.equal(await balance(pic, cfg.icp, cfg.governance), net);
  assert.equal(await balance(pic, cfg.token, cfg.swap), 0n);
  const proposal = async () => (await read('proposal', 1n))?.some;
  let registered = 0;
  await observeGraph({
    actions:[3,1,1,2,3,4,12,5,8,6,7,9,10,11,11].map(op => [op]),
    async project() {
      const s = await read('stats');
      const p = await proposal();
      const seats = await read('ballots', 1n, 0n, 2);
      const n = (await read('get_neuron', 1n))?.some;
      const second = (await read('get_neuron', 2n))?.some;
      const {written,reserved} = (await read('history_capacity', 1)).some;
      assert.equal((await read('history_stats', 1)).some.next_index, written);
      for (const neuron of [n,second].filter(Boolean)) assert.equal(neuron.stake, STAKE);
      const stage = p ? ['','Building','Open','Adopted','Rejected','Executed'].indexOf(p.status) : 0;
      assert.ok(stage >= 0);
      if (stage >= 2) {
        assert.equal(seats.length, 2);
        for (const [i, owner] of [a,b].entries()) {
          assert.deepEqual(Uint8Array.from(seats[i].owner), bytes(owner));
          assert.equal(seats[i].power, BigInt(i ? p.title : 9) * WEIGHT);
          assert.equal(seats[i].copied, false);
        }
        assert.equal(seats[0].vote, 1);
      } else assert.equal(seats.length, 0);
      return [s.neurons, s.live, second?.delay === 2n * YEAR, stage, Number(p?.title ?? 0),
        seats[1]?.vote ?? 0, ...['total','yes','no'].map(k => scaled(p?.[k] ?? 0n, WEIGHT)),
        p?.supporters ?? 0, scaled(s.fee, UNIT), s.revision, scaled(n?.held ?? 0n, UNIT),
        scaled(n?.fees ?? 0n, UNIT), written, reserved].map(Number);
    },
    async step([op]) {
      let r;
      switch (op) {
        case 1:
          r = await update(cfg.swap, 'register_sale', bytes([a,b][registered++]), STAKE);
          assert.equal(r.ok, BigInt(registered));
          break;
        case 2:
          r = await update(cfg.swap, 'activate', 2n, net);
          assert.equal(r.ok, net);
          break;
        case 3: {
          const second = (await read('get_neuron', 2n))?.some;
          const title = second?.delay === 2n * YEAR ? '10' : '9';
          r = await update(a, 'propose', title, {tag:'ChangeFee',value:{revision:0n,fee:2n * UNIT}});
          if (registered) assert.equal(r.ok, 1n);
          else assert.match(r.err, /inactive/);
          break;
        }
        case 4: r = await update(b, 'extend_delay', 2n * YEAR); break;
        case 12: r = await update(a, 'continue_roll', 1n, 1n); assert.match(r.err, /stale/); break;
        case 5: r = await update(a, 'continue_roll', 1n, 0n); assert.equal(r.ok, 2n); break;
        case 8: r = await update(outsider, 'vote', 1n, true); assert.match(r.err, /ineligible/); break;
        case 6: r = await update(b, 'vote', 1n, true); break;
        case 7: r = await update(b, 'vote', 1n, false); assert.match(r.err, /already voted/); break;
        case 9:
          await pic.setTime(Number((await proposal()).deadline) * 1000);
          r = await update(a, 'finalize', 1n);
          assert.equal(r.ok, 'Adopted');
          break;
        case 10: r = await update(a, 'execute_fee', 1n); assert.match(r.err, /timelock/); break;
        case 11:
          await pic.setTime(Number((await proposal()).decided + DAY) * 1000 + 1);
          r = await update(a, 'execute_fee', 1n);
          if ('err' in r) assert.match(r.err, /already executed/);
          break;
        default: assert.fail('Unexpected operation');
      }
      const ok = 'ok' in r;
      return {kind:ok ? 'commit' : 'refusal', reply:[Number(ok)]};
    },
  });
}
