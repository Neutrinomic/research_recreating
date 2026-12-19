// From multidex/ with Node >=24, cdk-rsx 0.1.5 and POCKET_IC_BIN set to an
// absolute executable path. Use a new output directory for each report.
//   npm ci --ignore-scripts --prefix test
//   cdk-rsx build --locked
//   cdk-rsx test --artifact artifacts/multidex.manifest.json \
//     --scenario test/domains.mjs --output "$(mktemp -d)/domains.json"
// For a focused run, prefix the last command with MDX_DOMAINS=funding,oracle.
// The default requires every module. A missing scenario always fails its run.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';

const domains = ['funding', 'insurance', 'vault', 'margin', 'swap', 'oracle', 'market', 'activity'];
const unit = 100_000_000n;
const player = id => Principal.selfAuthenticating(Uint8Array.of(id));

export function args() {
  return [null];
}

function selectedDomains() {
  const selection = process.env.MDX_DOMAINS?.split(',').map(name => name.trim()) ?? domains;
  for (const name of selection) {
    assert.ok(domains.includes(name), `Unknown MDX_DOMAINS entry "${name}". Choose from ${domains.join(', ')}`);
  }
  assert.equal(new Set(selection).size, selection.length, 'duplicate domain selection');
  return selection;
}

// The SDK installs and verifies the primary canister. Each additional journey
// gets a new installation of that same verified image, with its own IC state.
async function installCopy({pic, sender, baseline}) {
  const canisterId = await pic.createCanister({sender, controllers: [sender], cycles: 100_000_000_000_000n});
  await pic.installCode({
    sender, canisterId, wasm: baseline.wasm, arg: baseline.constructor.encode(args()),
  });
  const reply = await pic.updateCall({
    canisterId: Principal.managementCanister(), sender, method: 'canister_status',
    targetSubnetId: await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id: IDL.Principal})], [{canister_id: canisterId}]),
  });
  const [{module_hash: [hash]}] = IDL.decode(
    [IDL.Record({module_hash: IDL.Opt(IDL.Vec(IDL.Nat8))})], new Uint8Array(reply),
  );
  assert.equal(Buffer.from(hash).toString('hex'), baseline.wasmSha256, 'installed domain image');
  return canisterId;
}

// callAs always targets the primary image. Bind the generated methods to the
// selected canister ID for both reads and writes, including Takt polling.
function client({pic, sender, baseline}, canisterId) {
  const users = {alice: player(2), bo: player(3), cy: player(4), admin: sender};
  assert.equal(new Set(Object.values(users).map(p => p.toText())).size, 4);
  const call = async (actor, name, ...values) => {
    const method = baseline.wire[name];
    assert.ok(method?.encodeRequest, `missing generated Wire method ${name}`);
    const request = {canisterId, sender: actor, method: method.methodName, arg: method.encodeRequest(values)};
    const reply = method.mode === 'query' ? await pic.queryCall(request) : await pic.updateCall(request);
    return method.decodeResponse(new Uint8Array(reply));
  };
  const advance = async seconds => {
    const milliseconds = Number(seconds) * 1000;
    assert.ok(Number.isSafeInteger(milliseconds) && milliseconds >= 0, 'invalid PocketIC clock advance');
    await pic.advanceTime(milliseconds);
    await pic.tick();
  };
  return {call, query: call, advance, users};
}

async function prepare(pic, {call, query, users: {alice, bo, cy}}) {
  for (const actor of [alice, bo]) {
    const handle = await call(actor, 'claim_open');
    assert.ok(handle > 0n, 'open-play grant admitted');
    let status = 1;
    for (let i = 0; status === 1 && i < 30; i++) {
      await pic.tick(2);
      status = await query(actor, 'claim_status', handle);
    }
    assert.equal(status, 2, 'Takt grant completed');
  }
  for (const actor of [alice, bo]) {
    const s = await query(actor, 'state', 0);
    assert.deepEqual([s.member, s.cash, s.sol, s.held_cash, s.held_sol, s.mark],
      [true, 250n * unit, 0n, 0n, 0n, 100n * unit]);
    assert.deepEqual([s.orders.length, s.book.length, s.trades.length], [0, 0, 0]);
  }
  assert.equal((await query(cy, 'state', 0)).member, false, 'Cy starts without a grant');
}

export async function seed(ctx) {
  const selected = selectedDomains();
  const installed = new Set();
  for (const name of selected) {
    console.log(`Starting ${name} journey`);
    const scenario = await import(`./${name}.mjs`);
    assert.equal(typeof scenario[name], 'function', `expected export ${name} in test/${name}.mjs`);
    const canisterId = installed.size ? await installCopy(ctx) : ctx.canisterId;
    assert.ok(!installed.has(canisterId.toText()), 'each journey requires a fresh canister');
    installed.add(canisterId.toText());
    const api = client(ctx, canisterId);
    await prepare(ctx.pic, api);
    await scenario[name](api);
    console.log(JSON.stringify({journey: name, canister: canisterId.toText(), status: 'PASS'}));
  }
  return {domains: selected, installations: installed.size};
}
