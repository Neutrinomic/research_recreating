import {open, readFile, rename, unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {certifiedTip, check, decimal, hex, scan, u64} from './certified.mjs';
export {icrc3Reader} from './certified.mjs';

const same = (v, bytes) => v?.Blob instanceof Uint8Array && Buffer.from(v.Blob).equals(bytes);
const maxHints = 32;

// Preselect possible transfers using public fields. The pool alone has the
// authoritative slot, attempt, creation time, fee, amount and saved accounts.
function selector({pool, owner, id, leg}) {
  const vault = pool.toUint8Array(), wallet = owner.toUint8Array();
  const staged = new Uint8Array(32);
  staged[0] = wallet.length;
  staged.set(wallet, 1);
  const main = (a, who) => a?.Array?.length === 1 && same(a.Array[0], who);
  return fields => {
    if (!fields.tx?.Map) return false;
    const tx = Object.fromEntries(fields.tx.Map);
    if (tx.op?.Text !== 'xfer' || tx.memo?.Blob?.length !== 24) return false;
    const memo = Buffer.from(tx.memo.Blob);
    if (!memo.subarray(0, 8).equals(Buffer.from('rsxswap1')) ||
        memo.readBigUInt64BE(8) !== id || memo[18] !== leg) return false;
    if (leg !== 0) return !tx.spender && main(tx.from, vault) && same(tx.to?.Array?.[0], wallet);
    if (!main(tx.to, vault)) return false;
    if (tx.spender) return main(tx.spender, vault) && main(tx.from, wallet);
    const from = tx.from?.Array;
    return from?.length === 2 && same(from[0], vault) && same(from[1], staged);
  };
}

async function load(file, key) {
  let data;
  try {
    data = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  const state = JSON.parse(data);
  check(state.version === 1 && state.key === key && state.tip && Array.isArray(state.hints) &&
    state.hints.length <= maxHints, 'wrong or damaged receipt checkpoint');
  let last = -1n;
  for (const value of state.hints) {
    const index = decimal(value);
    check(last < index && index <= decimal(state.tip.index), 'invalid saved receipt index');
    last = index;
  }
  return state;
}

// The file lives in a trusted, private directory. An exclusive temporary file
// serializes scans. A crash before rename leaves the last checkpoint intact.
async function update(config, beforeSubmit) {
  const {file, pool, owner, id, leg} = config;
  check(u64(id) && [0, 1, 2].includes(leg) && !owner.isAnonymous(), 'invalid receipt request');
  const key = [pool.toText(), owner.toText(), id, leg].join('/');
  const lock = file + '.pending';
  const writer = await open(lock, 'wx', 0o600);
  let committed = false;
  try {
    const prior = await load(file, key);
    check(!beforeSubmit || !prior, 'receipt checkpoint exists');
    const {tip, matches} = beforeSubmit
      ? {tip: await certifiedTip(config), matches: []}
      : await scan(config, prior?.tip, selector(config));
    const hints = [...(prior?.hints ?? []), ...matches.reverse().map(String)];
    check(hints.length <= maxHints, 'too many receipt candidates');
    const next = {version: 1, key, tip, hints};
    await writer.writeFile(JSON.stringify(next) + '\n');
    await writer.sync();
    await rename(lock, file);
    committed = true;
    const dir = await open(dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
    return {tip, candidates: hints.map(BigInt)};
  } finally {
    await writer.close();
    if (!committed) await unlink(lock);
  }
}

// Optional, only before the request can have produced any transfers. This
// anchors a new operation at a certified tip even on a long-running ledger.
export const startBeforeSubmit = config => update(config, true);
export const sync = config => update(config, false);

// Use the owner's IC agent and the generated RSX codec for this pool. Only
// the block number is sent as evidence. A failed or interrupted submission
// does not discard the candidate, so the owner can verify it again.
export async function reconcile(config, signer, wire) {
  const {pool, owner, id, leg, rootKey} = config;
  check(signer.rootKey && hex(signer.rootKey) === hex(rootKey), 'wrong signing network');
  check((await signer.getPrincipal()).toText() === owner.toText(), 'wrong signing owner');
  const call = async (methodName, index) => {
    const method = wire[methodName];
    check(method.mode === 'update' && method.methodName === methodName, 'wrong RSX codec');
    const arg = method.encodeRequest([id, leg, index]);
    const {reply} = await signer.update(pool, {methodName, arg});
    return method.decodeResponse(reply);
  };
  const {candidates} = await sync(config);
  const matches = [];
  for (const index of candidates) {
    if (await call('verify_receipt', index)) matches.push(index);
  }
  check(matches.length <= 1, 'ambiguous receipt');
  if (matches.length === 0) return {index: null, applied: false};
  const [index] = matches;
  return {index, applied: await call('reconcile_at', index)};
}
