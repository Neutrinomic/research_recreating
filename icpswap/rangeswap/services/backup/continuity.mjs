// A private history copy, independent of the management snapshot workflow.
// No canister writes, timer control, archival acknowledgement or restoration.
import {certifiedTip, decoder, pageVerifier, requireThat, sha} from './verify.mjs';

const tag = 'rangeswap/retained-history/v1';
const pageSize = 8;
const sameTip = (a, b) => a.revision === b.revision && a.tip === b.tip;
const format = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const idOf = p => sha(JSON.stringify([tag, p.scope, p.revision, p.tip, p.at, p.certificate]));
const key = (pin, name) => tag + '/' + pin.id + '/' + name;

export function continuity({source, image, rootKey, vault, clock}) {
  const moduleHash = sha(image.wasm);
  requireThat(moduleHash === image.wasmSha256, 'unverified module');
  const decode = decoder(image);
  const trust = {source, rootKey: Uint8Array.from(rootKey), decode};
  const scope = sha(JSON.stringify([tag, source.toText(), moduleHash, sha(trust.rootKey)]));
  const checkPage = pageVerifier(image, source, decode);

  // The caller must retain this receipt outside the object store. Copy its
  // scalar fields before awaiting I/O to avoid following a changed target.
  function checked(receipt) {
    const p = Object.freeze({...receipt});
    requireThat(p.scope === scope && p.id === idOf(p) && format(p.tip) && format(p.certificate) &&
      Number.isSafeInteger(p.revision) && p.revision > 0 && Number.isSafeInteger(p.at), 'wrong receipt scope');
    return p;
  }

  async function storeOnce(path, bytes) {
    await vault.create(path, Uint8Array.from(bytes));
    const saved = await vault.get(path);
    requireThat(saved instanceof Uint8Array && Buffer.from(bytes).equals(saved), 'write mismatch');
  }

  async function live(peer) {
    requireThat(peer.source.toText() === source.toText(), 'wrong peer');
    requireThat(await peer.moduleHash() === moduleHash, 'module changed');
    const bytes = Uint8Array.from(await peer.query('certified_tip'));
    const at = await clock();
    const tip = await certifiedTip(trust, bytes, at);
    const meta = decode('metadata', await peer.query('metadata'));
    requireThat(meta.records === BigInt(tip.revision), 'tip not current');
    return {tip, at, bytes};
  }

  async function pin(peer) {
    const {tip, at, bytes} = await live(peer);
    const fields = {scope, ...tip, at, certificate: sha(bytes)};
    const receipt = Object.freeze({...fields, id: idOf(fields)});
    await storeOnce(key(receipt, 'proof'), bytes);
    return receipt;
  }

  async function scan(receipt, peer, ancestor) {
    const p = checked(receipt);
    const proof = await vault.get(key(p, 'proof'));
    requireThat(proof instanceof Uint8Array && sha(proof) === p.certificate, 'missing or changed proof');
    requireThat(sameTip(await certifiedTip(trust, proof, p.at), p), 'certificate mismatch');
    const seal = key(p, 'complete');
    const marker = Buffer.from(p.id, 'hex');
    const prior = await vault.get(seal);
    if (!peer || prior !== null) {
      requireThat(prior instanceof Uint8Array && marker.equals(prior), 'unsealed history');
    }
    const current = async () => requireThat(sameTip((await live(peer)).tip, p), 'revision changed');
    if (peer) await current();

    let end = p.revision;
    let expected = Buffer.from(p.tip, 'hex');
    let fetched = 0;
    while (end > 0) {
      const start = Math.max(0, end - pageSize);
      const path = key(p, 'page/' + start);
      const saved = await vault.get(path);
      let bytes = saved;
      if (saved === null) {
        requireThat(peer && prior === null, 'missing stored page');
        bytes = Uint8Array.from(await peer.query('history_page', BigInt(start), end - start));
      }
      expected = checkPage(bytes, p.revision, start, end, expected, ancestor);
      if (saved === null) {
        await storeOnce(path, bytes);
        ++fetched;
      }
      end = start;
    }
    requireThat(expected === null, 'missing genesis');
    if (peer) {
      await current();
      if (prior === null) await storeOnce(seal, marker);
    }
    return Object.freeze({records: p.revision, pages: Math.ceil(p.revision / pageSize), fetched});
  }

  return Object.freeze({
    pin,
    resume(receipt, peer) {
      requireThat(peer, 'live peer required');
      return scan(receipt, peer);
    },
    verify(receipt) {
      return scan(receipt, null);
    },
    async verifyExtension(previous, next) {
      const a = checked(previous);
      const b = checked(next);
      requireThat(a.revision < b.revision, 'revision did not advance');
      await scan(a, null);
      return scan(b, null, a);
    },
  });
}
