// Run through return-fault.sh. On the disposable image both controller
// updates succeed at the replica, then the root's callbacks trap.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {keepImage} from './chunks.mjs';
import {setup, UNIT} from './harness.mjs';
export {args} from './harness.mjs';

export async function seed(ctx) {
  const {sender, pic} = ctx;
  const apps = [];
  for (let i = 0; i < 2; i++) {
    apps.push(await pic.createCanister({sender, controllers:[sender], cycles:100_000_000_000_000n}));
  }
  const [clean, changed] = apps;
  const {config:c, call, outsider, buyers:[buyer], transfer, balance} = await setup(ctx, {count:3, apps});
  const root = (...args) => call('root', outsider, ...args);
  const swap = (...args) => call('swap', outsider, ...args);
  const custody = async app => (await root('app_custody', app)).some;
  const resume = app => root('resume_return', app);
  const owns = async (app, controller) =>
    assert.deepEqual((await pic.getControllers(app)).map(p=>p.toText()), [controller.toText()]);
  const history = async () => {
    const {written, reserved} = (await root('history_capacity', 5)).some;
    return [written, reserved];
  };
  await swap('open_sale');
  const account = await swap('deposit_subaccount', buyer);
  await transfer(c.icp, buyer, c.swap, account, UNIT);
  assert.equal(await call('swap', buyer, 'confirm_bid'), UNIT);
  const before = await balance(c.icp, buyer);
  for (const app of apps) await owns(app, c.root);
  await pic.setTime(Number(c.closes + 1n)*1000);
  await pic.tick(80);
  assert.equal((await swap('sale')).phase, 'Aborted');
  for (const app of apps) {
    if (!(await custody(app)).execution) await resume(app);
  }
  await pic.tick(80);

  const first = await custody(clean);
  const second = await custody(changed);
  assert.equal(first.status, 'Blocked');
  assert.equal(second.status, 'Blocked');
  assert.notEqual(first.execution.some, second.execution.some);
  for (const app of apps) await owns(app, sender);
  assert.deepEqual(await history(), [7n, 2n]); // two prepares, two confirmations, abort, two starts
  assert.equal(await balance(c.icp, buyer), before + UNIT - c.icp_fee);
  assert.equal(await balance(c.icp, c.swap, account), 0n);
  console.log('Both settings callbacks trapped. The original owner controls both apps and the buyer was refunded.');

  // Even with no live callback, a blocked return owns a Takt slot. A
  // rejected KEEP must leave the exact reservation and controller proof.
  const pause = async value => {
    const status = await call('root',sender,'set_dispatch_paused',value);
    assert.deepEqual({...status},{paused:value,pending_call_callbacks:0n,pending_timer_callbacks:0});
  };
  const stable = async () => createHash('sha256').update(await pic.getStableMemory(c.root)).digest('hex');
  await pause(true);
  const old = await stable();
  await assert.rejects(keepImage(pic, sender, c.root, ctx.baseline), /unfinished workflows or calls/);
  assert.equal(await stable(),old);
  assert.deepEqual(await custody(clean),first);
  assert.deepEqual(await custody(changed),second);
  assert.deepEqual(await history(), [7n,2n]);
  await pause(false);
  console.log('Blocked return refused KEEP without changing stable bytes or either execution.');

  // The restored owner independently changes one app before root can
  // observe it. That uncertainty must not stall the other app.
  await pic.updateCanisterSettings({sender,canisterId:changed,controllers:[outsider]});
  await assert.rejects(resume(changed), /evidence/);
  await pic.advanceTime(121_000);
  await pic.tick(80);
  const saved = await custody(clean);
  assert.equal(saved.status, 'Returned');
  assert.equal(saved.execution.some, first.execution.some);
  assert.deepEqual(await custody(changed), second);
  await owns(clean, sender);
  await owns(changed, outsider);
  assert.deepEqual(await history(), [8n, 1n]);

  // Even the original set at a later change number is a different history.
  await pic.updateCanisterSettings({sender:outsider,canisterId:changed,controllers:[sender]});
  await assert.rejects(resume(changed), /evidence/);
  await resume(clean);
  await pic.advanceTime(121_000);
  await pic.tick(50);
  assert.deepEqual(await custody(clean), saved);
  assert.deepEqual(await custody(changed), second);
  for (const app of apps) await owns(app, sender);
  assert.deepEqual(await history(), [8n, 1n]);
  assert.equal(await balance(c.icp, buyer), before + UNIT - c.icp_fee);
  console.log('The timer recovered one execution. Changed ownership stayed blocked through helper retries and a second timer.');
}
