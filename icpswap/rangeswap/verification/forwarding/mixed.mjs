// Feed a fill through the pre-batch route in both upgrade orders. Run with
// a verified local-fixtures predecessor and a verified local-fixtures build.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {alice, setup, install, intent, waitFor} from '../../test/rehearse.mjs';
export {args} from '../../test/chunked.mjs';

export async function seed(ctx) {
  const {baseline, pic, sender} = ctx;
  const previous = await readFile(process.env.SINGLETON_WASM);
  const oldHash = createHash('sha256').update(previous).digest('hex');
  assert.equal(oldHash, process.env.SINGLETON_SHA256);
  assert.notEqual(oldHash, baseline.wasmSha256);
  const init = baseline.constructor.encode([null]);
  for (const oldPool of [false, true]) {
    const pool = oldPool ? await install(ctx, previous, init) : ctx.canisterId;
    const peer = await install(ctx, oldPool ? baseline.wasm : previous, init);
    const {admin, desk, token0, expires} = await setup({...ctx, canisterId:pool});
    const consumer = async (name,...args) => {
      const m = baseline.wire[name];
      const q = {sender, canisterId:peer, method:m.methodName, arg:m.encodeRequest(args)};
      return m.decodeResponse(await (m.mode==='query' ? pic.queryCall(q) : pic.updateCall(q)));
    };
    assert.equal(await admin('configure_activity', peer.toUint8Array(), false), true);
    assert.equal(await consumer('configure_activity', pool.toUint8Array(), true), true);
    await token0.mint(alice, 104n);
    await token0.approve(alice, 102n);
    assert.equal(await desk('submit', intent(1,4,100n,{expires})), 0);
    assert.equal((await waitFor(pic,desk,1)).funding.state, 4);
    assert.equal(await desk('submit', intent(2,0,100n,{expires})), 0);
    assert.equal((await waitFor(pic,desk,2)).decision, 2);
    assert.equal(await desk('flush_activity'), true);
    for(let i=0;i<64;i++){
      await pic.tick(3);
      if ((await admin('activity_status')).confirmed === 1n) break;
      assert.ok(i<63,'Missing singleton receipt');
    }
    assert.equal(await desk('flush_activity'), false);
    assert.equal((await consumer('activity_status')).count, 1n);
    assert.deepEqual(await admin('activity_record',1n), await consumer('activity_record',1n));
  }
  console.log('Singleton delivery passed in both directions',oldHash,baseline.wasmSha256);
}
