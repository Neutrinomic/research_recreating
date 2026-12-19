// Fresh-install boundary test. No successor module, registry or funded
// trading operations are required to exercise the exact coordinator gate.
import assert from 'node:assert/strict';
import {setup} from '../../test/rehearse.mjs';
import {pocket} from './pocket.mjs';
import {preflightBudget} from './coordinator.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const f = await setup(ctx);
  const target = f.canisterId.toText();
  const island = pocket(ctx);
  const read = () => f.admin('operator_limits');
  await assert.rejects(f.desk('operator_limits'), /controller required/);
  assert.deepEqual(await preflightBudget(island, target), {modes: 0, canRestore: true});
  for (let count = 1; count <= 252; ++count) {
    await island.setMode(target, count % 2);
    if (count === 250) assert.equal((await preflightBudget(island, target)).modes, count);
  }
  const ceiling = await read();
  assert.deepEqual([ceiling.mode, ceiling.modes, ceiling.max_modes], [0, 252, 255]);
  // Explicit fixture data can never override an actual refusal.
  await assert.rejects(preflightBudget(island, target, 0), /insufficient mode/);
  assert.equal((await read()).modes, 252);
  assert.equal(await island.dispatchPaused(target, false), false);
  assert.deepEqual(await island.backups(target), []);
  await island.setMode(target, 1);
  assert.equal((await preflightBudget(island, target)).modes, 253);
  await island.setMode(target, 2);
  await island.setMode(target, 1);
  await assert.rejects(preflightBudget(island, target), /insufficient mode/);
  assert.equal((await read()).modes, 255);
  assert.equal(await island.mode(target), 1);
  return 'Normal operation blocked for maintenance at 252. Final exit-only pause and restore succeeded at 253.';
}
