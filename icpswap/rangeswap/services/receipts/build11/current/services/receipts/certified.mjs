import {Actor, Cbor, Certificate, hashValue, lookup_path, lookupResultToBuffer, reconstruct} from '@icp-sdk/core/agent';
import {lebDecode, lebEncode, PipeArrayBuffer, slebEncode} from '@icp-sdk/core/candid';

export function check(ok, message) {
  if (!ok) throw new Error(message);
}
export const hex = bytes => Buffer.from(bytes).toString('hex');
const isBytes = (v, n) => v instanceof Uint8Array && v.length === n;
export const u64 = n => typeof n === 'bigint' && n >= 0n && n < (1n << 64n);
const method = 'icrc3_get_blocks';

// A read-only IDL. Archive callbacks may select a principal, never a method
// or a transport. Use an anonymous query agent separate from the pool signer.
function icrc3({IDL}) {
  const blob = IDL.Vec(IDL.Nat8);
  const proof = IDL.Record({certificate: blob, hash_tree: blob});
  const value = IDL.Rec(), page = IDL.Rec();
  value.fill(IDL.Variant({
    Nat: IDL.Nat, Int: IDL.Int, Text: IDL.Text, Blob: blob, Array: IDL.Vec(value),
    Map: IDL.Vec(IDL.Tuple(IDL.Text, value)),
  }));
  const ranges = IDL.Vec(IDL.Record({start: IDL.Nat, length: IDL.Nat}));
  const query = IDL.Func([ranges], [page], ['query']);
  page.fill(IDL.Record({
    log_length: IDL.Nat,
    blocks: IDL.Vec(IDL.Record({id: IDL.Nat, block: value})),
    archived_blocks: IDL.Vec(IDL.Record({args: ranges, callback: query})),
  }));
  return IDL.Service({
    icrc3_get_tip_certificate: IDL.Func([], [IDL.Opt(proof)], ['query']),
    [method]: query,
  });
}

export function icrc3Reader(agent) {
  check(typeof agent?.query === 'function', 'IC query agent required');
  const actor = async canisterId => {
    check((await agent.getPrincipal()).isAnonymous(), 'use an anonymous IC query agent');
    return Actor.createActor(icrc3, {agent, canisterId});
  };
  return {
    tip: async id => (await actor(id)).icrc3_get_tip_certificate(),
    blocks: async (id, range) => (await actor(id)).icrc3_get_blocks([range]),
  };
}

function readNat(bytes) {
  check(bytes && bytes.length > 0 && bytes.length <= 10, 'missing or oversized certified integer');
  const n = lebDecode(new PipeArrayBuffer(bytes));
  check(u64(n) && Buffer.from(bytes).equals(lebEncode(n)), 'invalid certified integer');
  return n;
}

export async function certifiedTip({reader, ledger, rootKey}) {
  check(rootKey instanceof Uint8Array && rootKey.length > 0, 'trusted root key required');
  const tips = await reader.tip(ledger);
  check(tips.length === 1, 'no certified ledger tip');
  const [{certificate, hash_tree}] = tips;
  const cert = await Certificate.create({
    certificate, rootKey, principal: {canisterId: ledger}, maxAgeInMinutes: 5,
  });
  const lookup = (...path) => lookupResultToBuffer(cert.lookup_path(path));
  const data = lookup('canister', ledger.toUint8Array(), 'certified_data');
  const tree = Cbor.decode(hash_tree);
  check(isBytes(data, 32) && Buffer.from(data).equals(await reconstruct(tree)), 'wrong ledger or tip witness');
  const leaf = key => lookupResultToBuffer(lookup_path([key], tree));
  const hash = leaf('last_block_hash');
  check(isBytes(hash, 32), 'missing certified tip hash');
  return {
    ledger: ledger.toText(), root: hex(hashValue(rootKey)),
    index: String(readNat(leaf('last_block_index'))), hash: hex(hash),
    time: String(readNat(lookup('time'))),
  };
}

// Convert ICRC-3's typed Value to the IC SDK's representation-independent
// hash input. Preserve the signed LEB128 representation even for positive Int.
function hashInput(v, depth = 0) {
  check(depth <= 32 && Object.keys(v).length === 1, 'malformed ICRC-3 value');
  const next = entry => hashInput(entry, depth + 1);
  if (Object.hasOwn(v, 'Nat') && typeof v.Nat === 'bigint' && v.Nat >= 0n) return v.Nat;
  if (Object.hasOwn(v, 'Int') && typeof v.Int === 'bigint') return slebEncode(v.Int);
  if (Object.hasOwn(v, 'Blob') && v.Blob instanceof Uint8Array) return v.Blob;
  if (Object.hasOwn(v, 'Text') && typeof v.Text === 'string') return v.Text;
  if (Array.isArray(v.Array)) return v.Array.map(next);
  check(Array.isArray(v.Map), 'unsupported ICRC-3 value');
  const result = Object.create(null);
  for (const [k, item] of v.Map) {
    check(typeof k === 'string' && k !== '_isPrincipal' && !Object.hasOwn(result, k), 'unsupported or duplicate map key');
    result[k] = next(item);
  }
  return result;
}

export const blockHash = block => hex(hashValue(hashInput(block)));

async function page({reader, ledger, pool}, start, length, tipLength) {
  const end = start + length;
  const reply = await reader.blocks(ledger, {start, length});
  check(reply.log_length >= tipLength, 'short ledger log');
  const entries = new Map();
  function add({id, block}) {
    check(u64(id) && id >= start && id < end && !entries.has(id), 'duplicate or unexpected block');
    entries.set(id, block);
  }
  for (const block of reply.blocks) add(block);
  for (const {args, callback: [peer, name]} of reply.archived_blocks) {
    check(name === method && args.length === 1 && peer.toUint8Array().length > 0 &&
      !peer.isAnonymous() && peer.toText() !== ledger.toText() && peer.toText() !== pool.toText(),
      'invalid archive callback');
    const [range] = args;
    const stop = range.start + range.length;
    check(range.start >= start && range.length > 0n && stop <= end, 'invalid archive range');
    for (let id = range.start; id < stop; ++id) check(!entries.has(id), 'overlapping archive range');
    const archive = await reader.blocks(peer, range);
    check(!archive.archived_blocks.length && BigInt(archive.blocks.length) === range.length, 'incomplete archive page');
    for (const block of archive.blocks) {
      check(block.id >= range.start && block.id < stop, 'wrong archive block');
      add(block);
    }
  }
  check(BigInt(entries.size) === length, 'missing ledger block');
  return entries;
}

export function decimal(s) {
  check(typeof s === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(s) && u64(BigInt(s)), 'invalid checkpoint number');
  return BigInt(s);
}

// Move backwards from a signed tip. The selection predicate must be pure.
// Return results only after checking the previous checkpoint (or genesis).
export async function scan(config, previous, select) {
  const {pageSize = 100, maxBlocks = 100_000} = config;
  check(Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= 1000 &&
    Number.isSafeInteger(maxBlocks) && maxBlocks >= 0, 'invalid scan limits');
  const tip = await certifiedTip(config);
  const height = BigInt(tip.index);
  let stop = -1n;
  if (previous !== undefined) {
    check(previous.ledger === tip.ledger && previous.root === tip.root, 'wrong checkpoint network or ledger');
    stop = decimal(previous.index);
    check(height >= stop && BigInt(tip.time) >= decimal(previous.time), 'certified tip rolled back');
  }
  check(height - stop <= BigInt(maxBlocks), 'scan exceeds block budget');
  let expected = tip.hash;
  const matches = [];
  for (let end = height + 1n; end > stop + 1n;) {
    const start = end - BigInt(pageSize) > stop ? end - BigInt(pageSize) : stop + 1n;
    const blocks = await page(config, start, end - start, height + 1n);
    while (end > start) {
      const id = --end, block = blocks.get(id);
      check(Array.isArray(block.Map) && blockHash(block) === expected, 'ICRC-3 block hash mismatch');
      const fields = Object.fromEntries(block.Map);
      if (id > 0n) {
        check(isBytes(fields.phash?.Blob, 32), 'missing parent hash');
        expected = hex(fields.phash.Blob);
      } else {
        check(!Object.hasOwn(fields, 'phash'), 'unexpected genesis parent');
      }
      if (select(fields)) matches.push(id);
    }
  }
  if (previous !== undefined) check(expected === previous.hash, 'checkpoint hash mismatch');
  return {tip, matches};
}
