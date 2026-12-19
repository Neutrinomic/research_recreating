// Frozen from Civic 9b555cb006ec12931b85c0c65963300587d61486c9a7880c65194819ba1740d9.
// Only the transport and local key come from the new harness. Keep the
// descriptor, frame limits, runtime and request encoders of the old client.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as wire from './client-original/civic.wire.ts';
import {createPayloadCodec} from './client-original/civic.wire.runtime.mjs';
import {verifier} from './cert/history.mjs';

export async function originalClient(env) {
  const local = file => new URL('./client-original/' + file, import.meta.url);
  const receipts = (await readFile(local('SHA256SUMS'), 'utf8')).trim().split('\n');
  assert.equal(receipts.length, 4);
  for (const receipt of receipts) {
    const [sha, file] = receipt.split(/\s+/);
    const bytes = await readFile(local(file.split('/').at(-1)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha);
  }
  const descriptor = JSON.parse(await readFile(local('civic.wire.json')));
  const {pic, config: {governance: canisterId}} = env;
  async function send(sender, name, ...args) {
    const m = wire[name];
    const request = {sender, canisterId, method: m.methodName, arg: m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  }
  async function checkCouncil() {
    const read = (...a) => send(env.sender, ...a);
    const blocks = [];
    const size = (await read('history_capacity', 1)).some.written;
    assert.ok(size >= 16n);
    while (BigInt(blocks.length) < size) {
      const page = (await read('history_page', 1, BigInt(blocks.length), 16)).ok;
      assert.equal(page.log_length, size);
      assert.equal(page.blocks.length, Math.min(Number(size) - blocks.length, 16));
      for (const {id, block} of page.blocks) {
        assert.equal(id, BigInt(blocks.length));
        blocks.push(block);
      }
    }
    const proof = (await read('certified_tip', 1)).ok.some;
    const verify = await verifier(env, {descriptor, createPayloadCodec}, 'governance', 1);
    await verify(blocks, proof);
    return blocks.length;
  }
  return {send, checkCouncil};
}
