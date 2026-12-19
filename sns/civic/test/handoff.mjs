// Disposable PocketIC only. The named custodians are simulated principals.
// Threshold governance and live key custody require separate verification.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {enableChunkedInstall} from './chunks.mjs';
import {fixture} from './fixture/load.mjs';
import {UNIT, DAY, launchArgs, fixtureOrigins} from './harness.mjs';
import {balance, images, indexHash, installLedgers, transfer} from './ledgers.mjs';
import {waitForSettlements} from './launch.mjs';

const identity = name => Principal.selfAuthenticating(new TextEncoder().encode(name));
const custody = identity('civic-local-service-custody');
const ledgerCustody = identity('civic-local-ledger-custody');
const expectedMint = identity('civic-local-unused-mint');
const fixed = {
  round_duration_seconds: DAY, reward_rate_transition_duration_seconds: 0n,
  initial_reward_rate_basis_points: 0n, final_reward_rate_basis_points: 0n,
};
const declining = {
  ...fixed, reward_rate_transition_duration_seconds: 4n * DAY,
  initial_reward_rate_basis_points: 700n, final_reward_rate_basis_points: 300n,
};
const visitor = identity('civic-local-visitor');
const buyers = [1, 2, 3, 4].map(n => identity('civic-local-bidder-' + n));
const roles = ['governance', 'swap', 'root'];
const ids = [...roles, 'icp', 'token'];
const bytes = p => p.toUint8Array();
const text = p => p.toText();
const Account = IDL.Record({owner: IDL.Principal, subaccount: IDL.Opt(IDL.Vec(IDL.Nat8))});
const Status = IDL.Record({
  status: IDL.Variant({running: IDL.Null, stopping: IDL.Null, stopped: IDL.Null}),
  module_hash: IDL.Opt(IDL.Vec(IDL.Nat8)),
  settings: IDL.Record({controllers: IDL.Vec(IDL.Principal)}),
});
let c;

function configDto(config) {
  const {index,...base} = config;
  return {...base, ...Object.fromEntries(ids.map(k => [k, bytes(config[k])])),
    apps: config.apps.map(bytes)};
}

async function create({pic, sender}) {
  return pic.createCanister({sender, controllers: [sender], cycles: 100_000_000_000_000n});
}

export async function args(ctx) {
  enableChunkedInstall(ctx.pic, ctx.baseline);
  const opens = BigInt(Math.floor(await ctx.pic.getTime() / 1000)) + DAY;
  c = {
    governance: ctx.canisterId, swap: await create(ctx), root: await create(ctx),
    token: await create(ctx), icp: await create(ctx), apps: [await create(ctx)],
    opens, closes: opens + 7n * DAY, pool: 1_000_000n * UNIT, reserve: 250_000n * UNIT,
    min_raise: 3n * UNIT, min_buyers: 3n, min_bid: UNIT / 5n, max_bid: 3n * UNIT,
    cap: 12n * UNIT, icp_fee: 10_000n, token_fee: 10_000n,
  };
  if (ctx.baseline.wire.token_index) c.index = await create(ctx);
  return launchArgs(ctx.image, c, null, fixtureOrigins(c, ctx.sender, (await fixture()).wasm));
}

async function checkStatus(pic, canisterId, sender, expectedHash) {
  const reply = await pic.client.updateCall({
    canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
    method: 'canister_status',
    payload: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [status] = IDL.decode([Status], reply.body);
  assert.ok('running' in status.status);
  assert.deepEqual(status.settings.controllers.map(text), [text(sender)], 'unexpected controller set');
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'), expectedHash, 'wrong module');
  const snapshots = await pic.client.updateCall({
    canisterId: Principal.managementCanister(), effectivePrincipal: {canisterId}, sender,
    method: 'list_canister_snapshots',
    payload: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  assert.deepEqual(IDL.decode([IDL.Vec(IDL.Reserved)], snapshots.body)[0], [], 'bootstrap snapshots remain');
}

async function read(pic, canisterId, method, result) {
  const reply = await pic.queryCall({canisterId, method, arg: IDL.encode([], [])});
  return IDL.decode([result], reply)[0];
}

async function checkIssuance(pic, config, mint = expectedMint) {
  const civ = (method, result) => read(pic, config.token, 'icrc1_' + method, result);
  const [account] = await civ('minting_account', IDL.Opt(Account));
  assert.equal(account?.owner.toText(), text(mint), 'wrong CIV mint authority');
  assert.deepEqual(account.subaccount, [], 'wrong CIV mint authority');
  assert.equal(await civ('symbol', IDL.Text), 'CIV');
  assert.equal(await civ('name', IDL.Text), 'Civic');
  assert.equal(await civ('decimals', IDL.Nat8), 8);
  assert.equal(await civ('fee', IDL.Nat), config.token_fee);
  assert.equal(await civ('total_supply', IDL.Nat), config.pool + config.reserve, 'wrong CIV supply');
  assert.equal(await balance(pic, config.token, config.swap), config.pool, 'wrong CIV inventory');
  assert.equal(await balance(pic, config.token, config.governance), config.reserve);
}

export async function seed(ctx) {
  const {pic, sender, baseline} = ctx;
  const [app] = c.apps;
  const principals = [...(c.index?[c.index]:[]), sender, custody, ledgerCustody, expectedMint, visitor, ...buyers, app,
    ...ids.map(role => c[role])];
  assert.equal(new Set(principals.map(text)).size, principals.length);
  assert.ok(!baseline.wire.seed_neurons);
  const assign = (canisterId, controllers, actor = sender) =>
    pic.updateCanisterSettings({canisterId, sender: actor, controllers});
  const {wasm, arg} = await fixture();
  const pins = config => fixtureOrigins(config, sender, wasm);
  const launch = launchArgs(baseline, c, null, pins(c))[0];
  const supportsRewards = 'rewards' in launch;
  const supportsCustody = 'origins' in launch;
  const install = (canisterId, config, rewards = null, origins = pins(config)) => pic.installCode({
    sender, canisterId, wasm: baseline.wasm,
    arg: baseline.constructor.encode(launchArgs(baseline, config, rewards, origins)),
  });
  async function call(canisterId, actor, method, ...values) {
    const m = baseline.wire[method];
    const request = {sender: actor, canisterId, method: m.methodName, arg: m.encodeRequest(values)};
    const reply = m.decodeResponse(await (m.mode === 'update' ? pic.updateCall(request) : pic.queryCall(request)));
    if (reply && typeof reply === 'object') {
      if ('err' in reply) throw new Error(method + ' refused: ' + reply.err);
      if ('ok' in reply) return reply.ok;
    }
    return reply;
  }
  const swap = (...args) => call(c.swap, visitor, ...args);
  const gov = (...args) => call(c.governance, visitor, ...args);
  const checkConfig = async (id, expected, rewards = null, origins = pins(expected)) => {
    const current = await call(id, visitor, 'config');
    assert.deepEqual({...current}, configDto(expected), 'different immutable launch config');
    if (expected.index) assert.deepEqual((await call(id,visitor,'token_index')).some, bytes(expected.index));
    if (supportsRewards) {
      const actual = await call(id, visitor, 'reward_parameters');
      assert.deepEqual({...actual}, rewards ?? fixed, 'different immutable rewards');
    }
    if (supportsCustody) {
      const actual = (await call(id, visitor, 'custody_origins')).some;
      assert.deepEqual(actual.map(o => ({...o})), origins.map(o => ({
        app: bytes(o.app), controllers: o.controllers.map(bytes), wasm_hash: o.wasm_hash,
      })), 'different immutable controller or app terms');
    }
  };
  const funding = [...buyers, visitor];
  const installAssets = async (config, {civMint, archive = false, ...bindings} = {}) => {
    // The local ICP stand-in and CIV use a separate custodian. Install under
    // this identity so their archive configuration never names the bootstrap sender.
    for (const id of [config.icp, config.token, config.index].filter(Boolean)) await assign(id, [ledgerCustody]);
    await installLedgers(pic, ledgerCustody, config, funding, {civMint, archive, ...bindings});
  };

  // Invalid constructors must leave the empty canister usable.
  await assert.rejects(install(c.swap, {...c, token: visitor}), /configured peer is not a canister ID/);
  await assert.rejects(install(c.swap, {...c, root: c.swap}), /must be unique/);
  if (supportsRewards) {
    const ceiling = ((1n << 64n) - 1n) / 3n;
    await assert.rejects(install(c.swap, {...c, reserve: ceiling - c.pool}, declining),
      /insufficient issuance headroom/);
    for (const period of [0n, 31_557_601n]) {
      await assert.rejects(install(c.swap, c, {...declining, round_duration_seconds: period}),
        /reward round must be between/);
    }
    for (const initial of [299n, 10_000n]) {
      await assert.rejects(install(c.swap, c, {...declining, initial_reward_rate_basis_points: initial}),
        /reward rates must be nonincreasing/);
    }
  }
  if (supportsCustody) {
    const [origin] = pins(c);
    await assert.rejects(install(c.swap, c, null, []), /every registered app/);
    await assert.rejects(install(c.swap, c, null, [{...origin, app: c.swap}]), /app order/);
    await assert.rejects(install(c.swap, c, null, [{...origin, wasm_hash: [1]}]), /module hash/);
    const descending = [sender, visitor].sort((a,b) => Buffer.compare(bytes(b), bytes(a)));
    for (const controllers of [[], [sender,sender], descending, [Principal.anonymous()],
      [Principal.managementCanister()], [app], ...ids.map(role => [c[role]]),
      Array.from({length:11}, (_,i) => identity('controller'+i))
        .sort((a,b) => Buffer.compare(bytes(a),bytes(b)))]) {
      await assert.rejects(install(c.swap, c, null, [{...origin, controllers}]), /original controllers/);
    }
  }
  if (c.index) {
    await assert.rejects(install(c.swap,{...c,index:null}), /CIV index is required/);
    await assert.rejects(install(c.swap,{...c,index:visitor}), /not a canister ID/);
    for (const index of [app,...ids.map(role=>c[role])]) {
      await assert.rejects(install(c.swap,{...c,index}), /must be unique/);
    }
    await assert.rejects(install(c.swap,c,null,[{...pins(c)[0],controllers:[c.index]}]), /original controllers/);
  }
  await install(c.swap, c);
  await install(c.root, c);
  await installAssets(c, {archive: true});
  const appHash = createHash('sha256').update(wasm).digest('hex');
  await pic.installCode({sender, canisterId: app, wasm, arg});
  await assert.rejects(swap('open_sale'), /scheduled interval/);
  const secure = async config => {
    const [target] = config.apps;
    await call(config.root, sender, 'prepare_app', bytes(target));
    await assign(target, [config.root]);
    await call(config.root, visitor, 'confirm_app', bytes(target));
    const status = (await call(config.root, visitor, 'app_custody', bytes(target))).some;
    assert.equal(status.status, 'Secured');
    await checkStatus(pic, target, config.root, appHash);
    await assert.rejects(assign(target, [sender]), /CanisterInvalidController|Only the controllers/);
    await assert.rejects(assign(target, [custody], custody), /CanisterInvalidController|Only the controllers/);
  };

  // The new controller can inspect status while the installer still has
  // authority. The preflight must refuse that intermediate state.
  await assign(c.root, [sender, custody]);
  await assert.rejects(checkStatus(pic, c.root, custody, baseline.wasmSha256), /unexpected controller set/);
  for (const role of roles) {
    await assign(c[role], [custody]);
    await checkStatus(pic, c[role], custody, baseline.wasmSha256);
    await checkConfig(c[role], c);
    for (const actor of [visitor, sender]) {
      await assert.rejects(call(c[role], actor, 'set_dispatch_paused', true), /controller required/);
    }
    assert.equal((await call(c[role], custody, 'set_dispatch_paused', false)).paused, false);
  }
  for (const id of [...roles.map(role => c[role]), c.token, c.icp]) {
    await assert.rejects(assign(id, [sender]), /CanisterInvalidController|Only the controllers/);
  }
  if (c.index) await checkStatus(pic,c.index,ledgerCustody,indexHash);
  await checkStatus(pic, c.icp, ledgerCustody, images['ledger-canister.wasm.gz']);
  await checkStatus(pic, c.token, ledgerCustody, images['ic-icrc1-ledger.wasm.gz']);
  await checkStatus(pic, app, sender, appHash);
  if (supportsCustody) await secure(c);
  await assert.rejects(checkStatus(pic, c.governance, custody, appHash), /wrong module/);
  await assert.rejects(checkIssuance(pic, c, sender), /wrong CIV mint authority/);

  // A transfer with the mint fee from an unfunded outsider or controller
  // must fail. A regular-fee transfer from the same empty account also fails.
  for (const actor of [visitor, sender, custody, ledgerCustody]) {
    await assert.rejects(transfer(pic, c.token, actor, buyers[0], [], UNIT, 0n), /BadFee/);
    await assert.rejects(transfer(pic, c.token, actor, buyers[0], [], UNIT, c.token_fee), /InsufficientFunds/);
  }
  assert.equal(await balance(pic, c.token, buyers[0]), 0n);
  await checkIssuance(pic, c);
  assert.equal(await read(pic, c.icp, 'icrc1_fee', IDL.Nat), c.icp_fee);
  assert.equal(await read(pic, c.icp, 'icrc1_decimals', IDL.Nat8), 8);
  assert.equal(await balance(pic, c.icp, c.governance), 0n);
  assert.equal((await swap('sale')).phase, 'Pending');
  assert.equal((await gov('stats')).live, false);
  assert.ok(BigInt(Math.floor(await pic.getTime() / 1000)) < c.opens);

  await pic.setTime(Number(c.opens) * 1000);
  await pic.tick();
  // Each negative control has fresh immutable roles and both ledger Wasms.
  // Change exactly one release assumption. The sale must not record a bid.
  async function rejected({mismatch, civMint, shift = 0n, extra = false, fee,
    rewards = null, rewardMismatch, governanceMint, originMismatch, peerIndex, wrongIndex, wrongLedger, stopped}, reason) {
    const bad = {...c, apps: []};
    if (extra || originMismatch) {
      bad.apps = [await create(ctx)];
      await pic.installCode({sender, canisterId: bad.apps[0], wasm, arg});
    }
    for (const role of ids) bad[role] = await create(ctx);
    if (c.index) bad.index = await create(ctx);
    if (governanceMint) {
      civMint = {owner: bad.governance, subaccount: new Uint8Array(32).fill(governanceMint)};
    }
    for (const role of roles) {
      const actual = role === peerIndex ? {...bad,index:c.index} : role === mismatch ? {...bad, min_raise: bad.min_raise + 1n} : bad;
      const profile = role === rewardMismatch ? declining : rewards;
      const origins = pins(actual);
      if (role === originMismatch) origins[0].wasm_hash[0] ^= 1;
      await install(bad[role], actual, profile, origins);
      await assign(bad[role], [custody]);
      await checkStatus(pic, bad[role], custody, baseline.wasmSha256);
      await checkConfig(bad[role], actual, profile, origins);
      if (role === mismatch) {
        await assert.rejects(checkConfig(bad[role], bad), /different immutable launch config/);
      }
    }
    if (supportsCustody && bad.apps.length && originMismatch !== 'root') await secure(bad);
    const issued = {...bad, pool: bad.pool + shift, reserve: bad.reserve - shift};
    if (fee) issued[fee] += 1n;
    await installAssets(issued, {civMint,ledgerIndex:wrongIndex==='none'?null:wrongIndex?c.index:bad.index,
      indexLedger:wrongLedger?c.token:bad.token});
    if (stopped) await pic.stopCanister({canisterId:bad.index,sender:ledgerCustody});
    if (fee) {
      const ledger = fee === 'token_fee' ? bad.token : bad.icp;
      assert.equal(await read(pic, ledger, 'icrc1_fee', IDL.Nat), bad[fee] + 1n);
    } else if (extra) {
      // PocketIC can simulate the authorized mint. Both opening balances
      // still match, but the ledger now has an unapproved token in circulation.
      await transfer(pic, bad.token, expectedMint, visitor, [], UNIT, 0n);
      assert.equal(await balance(pic, bad.token, bad.swap), bad.pool);
      assert.equal(await balance(pic, bad.token, bad.governance), bad.reserve);
      await assert.rejects(checkIssuance(pic, bad), /wrong CIV supply/);
    } else if (shift) {
      await assert.rejects(checkIssuance(pic, bad), /wrong CIV inventory/);
    } else if (civMint) {
      await assert.rejects(checkIssuance(pic, bad), /wrong CIV mint authority/);
    } else {
      await checkIssuance(pic, bad);
    }
    const invalid = (...args) => call(bad.swap, visitor, ...args);
    const prior = await invalid('sale');
    assert.equal(prior.phase, 'Pending');
    await assert.rejects(invalid('open_sale'), reason);
    assert.deepEqual(await invalid('sale'), prior);
    await assert.rejects(invalid('confirm_bid'), /not open/);
    assert.equal((await call(bad.governance, visitor, 'stats')).live, false);
    return bad;
  }
  if (c.index) {
    for (const peerIndex of ['governance','root']) await rejected({peerIndex},/inconsistent Civic index/);
    for (const wrongIndex of ['none','other']) await rejected({wrongIndex},/does not name the configured/);
    await rejected({wrongLedger:true},/names a different ledger/);
    await rejected({stopped:true},/ledger call unavailable/);
  }
  await rejected({fee: 'icp_fee'}, /ledger decimals or fee disagree/);
  await rejected({fee: 'token_fee'}, /ledger decimals or fee disagree/);
  await rejected({mismatch: 'governance'}, /inconsistent Civic configuration/);
  await rejected({mismatch: 'root'}, /inconsistent Civic configuration/);
  await rejected({civMint: {owner: identity('unexpected-mint')}}, /unexpected CIV minting account/);
  await rejected({civMint: {owner: expectedMint, subaccount: new Uint8Array(32).fill(1)}},
    /unexpected CIV minting account/);
  if (supportsRewards) {
    for (const rewardMismatch of ['governance', 'root']) {
      await rejected({rewardMismatch}, /inconsistent Civic reward parameters/);
    }
    // Both directions must fail closed. Even governance needs the dedicated
    // subaccount on an enabled launch. Fixed issuance grants no mint rights.
    await rejected({governanceMint: 0x52}, /unexpected CIV minting account/);
    await rejected({rewards: declining}, /unexpected CIV minting account/);
    await rejected({rewards: declining, governanceMint: 0x53}, /unexpected CIV minting account/);
  }
  if (supportsCustody) {
    for (const originMismatch of ['governance','root']) {
      await rejected({originMismatch}, /inconsistent Civic .*origin|inconsistent .*custody/i);
    }
  }
  const blocked = await rejected({extra: true}, /unexpected CIV supply/);
  const inactive = (...args) => call(blocked.swap, visitor, ...args);
  const sub = await inactive('deposit_subaccount', bytes(visitor));
  await transfer(pic, blocked.icp, visitor, blocked.swap, sub, UNIT, blocked.icp_fee);
  await assert.rejects(inactive('confirm_bid'), /not open/);
  await assert.rejects(inactive('refund'), /pending sale/);
  await rejected({shift: -1n}, /insufficient sale or treasury inventory/);
  await rejected({shift: 1n}, /insufficient sale or treasury inventory/);

  await swap('open_sale');
  for (const owner of buyers) {
    const sub = await swap('deposit_subaccount', bytes(owner));
    await transfer(pic, c.icp, owner, c.swap, sub, c.max_bid, c.icp_fee);
    assert.equal(await call(c.swap, owner, 'confirm_bid'), c.max_bid);
  }
  assert.equal(await swap('close_sale'), 'Committed');
  const executions = [];
  for (const owner of buyers) executions.push(await swap('settle_buyer', bytes(owner)));
  await waitForSettlements(pic, swap, buyers, executions);
  assert.equal((await gov('stats')).live, false);
  await checkStatus(pic, app, supportsCustody ? c.root : sender, appHash);
  assert.equal(await swap('launch'), null);
  const stats = await gov('stats');
  assert.equal(stats.live, true);
  assert.equal(stats.neurons, BigInt(buyers.length));
  assert.equal((await swap('sale')).phase, 'Live');
  if (!supportsCustody) await assign(app, [c.root]);
  await checkStatus(pic, app, c.root, appHash);
  await assert.rejects(assign(app, [sender]), /CanisterInvalidController|Only the controllers/);
  await assert.rejects(assign(app, [custody], custody), /CanisterInvalidController|Only the controllers/);

  const n = BigInt(buyers.length);
  const proceeds = c.cap - n * c.icp_fee;
  assert.equal(stats.icp_treasury, proceeds);
  assert.equal(await balance(pic, c.icp, c.governance), proceeds);
  assert.equal(await balance(pic, c.token, c.swap), 0n);
  assert.equal(await balance(pic, c.token, c.governance), c.reserve);
  for (const owner of buyers) {
    const sub = await gov('staking_account', bytes(owner));
    assert.equal(await balance(pic, c.token, c.governance, sub), c.pool / n - c.token_fee);
  }
  assert.equal(await read(pic, c.token, 'icrc1_total_supply', IDL.Nat), c.pool + c.reserve - n * c.token_fee);
  // The ledgers have separate ways to list their automatically created
  // archives. Exercise both, then read the actual management controllers.
  const list = IDL.Vec(IDL.Record({canister_id: IDL.Principal}));
  const icp = await read(pic, c.icp, 'archives', IDL.Record({archives: list}));
  const token = await read(pic, c.token, 'archives', list);
  assert.ok(icp.archives.length > 0 && token.length > 0, 'archive coverage missing');
  for (const {canister_id: id} of [...icp.archives, ...token]) {
    assert.deepEqual((await pic.getControllers(id)).map(text), [text(ledgerCustody)]);
    await assert.rejects(assign(id, [sender]), /CanisterInvalidController|Only the controllers/);
  }
  for (const role of roles) await checkStatus(pic, c[role], custody, baseline.wasmSha256);

  // Even an unopened sale can receive a transfer. The failed issuance gate
  // must still let this depositor recover ICP once the sale period expires.
  await pic.setTime(Number(blocked.closes) * 1000);
  await pic.tick();
  assert.equal(await inactive('close_sale'), 'Aborted');
  const before = await balance(pic, blocked.icp, visitor);
  const id = await inactive('refund');
  for (let round = 0; round < 100; round++) {
    await pic.tick();
    const row = (await inactive('payment_status', id)).some;
    if (row.status !== 'Pending') break;
  }
  assert.equal((await inactive('payment_status', id)).some.status, 'Confirmed');
  assert.equal(await balance(pic, blocked.icp, visitor), before + UNIT - blocked.icp_fee);
  assert.equal(await balance(pic, blocked.icp, blocked.swap, sub), 0n);
  assert.equal(await balance(pic, blocked.icp, blocked.governance), 0n);
  assert.equal((await call(blocked.governance, visitor, 'stats')).live, false);
  if (supportsCustody) {
    const target = bytes(blocked.apps[0]);
    let status;
    for (let i=0; i<10; i++) {
      await pic.advanceTime(61_000);
      await pic.tick(40);
      status = (await call(blocked.root, visitor, 'app_custody', target)).some.status;
      if (status === 'Returned') break;
    }
    assert.equal(status, 'Returned', 'cancelled sale left its app in custody');
    await checkStatus(pic, app, c.root, appHash);
  }
  await checkStatus(pic, blocked.apps[0], sender, appHash);
}
