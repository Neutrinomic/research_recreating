import {constants} from 'node:fs';
import {lstat, open, rename, unlink} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {check, decimal} from '../certified.mjs';

// A complete scan returns matches newest first, strictly above the
// checkpoint. Two matches suffice to rule out a unique candidate forever.
export function appendMatches(hints, matches) {
  return [...hints,...matches.slice(-2).reverse().map(String)].slice(0,2);
}

export const encode = value => JSON.stringify(value, (_,v) => typeof v === 'bigint' ? String(v) : v);
const max = 4096;
const privatePath = st => st.uid === process.getuid() && !(st.mode & 0o077);

function validate(record, key, scope) {
  const {version, binding, tip, terms, hints, revision, intent} = record;
  check(version === 1 && key === binding && tip?.ledger === scope.ledger && tip.root === scope.network &&
    typeof tip.hash === 'string' && /^[a-f0-9]{64}$/.test(tip.hash) &&
    Array.isArray(hints) && hints.length <= 2 && Number.isSafeInteger(revision) &&
    revision >= 0 && revision < Number.MAX_SAFE_INTEGER, 'Wrong or damaged receipt checkpoint');
  decimal(tip.time);
  let previous = -1n;
  const height = decimal(tip.index);
  for (const hint of hints) {
    const index = decimal(hint);
    check(previous < index && index <= height, 'Invalid checkpoint candidate');
    previous = index;
  }
  check(terms === null ? (!hints.length && !revision) : typeof terms === 'string' && terms.length > 0,
    'Missing checkpoint terms');
  check(revision === 0 ? intent === null : (hints[0] === intent?.block && hints.length &&
    (intent.action === 'reconcile' || (intent.action === 'verify' && scope.kind === 'renewal'))),
    'Invalid evidence journal');
}

async function load(path, key, scope) {
  let reader;
  try {
    reader = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const stat = await reader.stat();
    check(privatePath(stat) && stat.isFile() && stat.nlink === 1 && stat.size <= max,
      'Expected a private checkpoint file');
    const data = await reader.readFile('utf8');
    const prior = JSON.parse(data);
    check(data === encode(prior) + '\n','Malformed receipt checkpoint');
    validate(prior,key,scope);
    return prior;
  } finally { await reader.close(); }
}

// A stale lock is operationally visible. Never break it on behalf of another
// process. A failure before commit leaves the prior prefix and hints together.
export async function checkpoint(file, scope, prepare) {
  const path = resolve(file), dir = dirname(path), pending = path + '.pending';
  const folder = await lstat(dir);
  check(privatePath(folder) && folder.isDirectory(), 'Expected a private checkpoint directory');
  const binding = encode(scope);
  const writer = await open(pending,'wx',0o600);
  let committed = false;
  try {
    const prior = await load(path,binding,scope);
    const {record,result} = await prepare(prior);
    if (!record) return result;
    const complete = {version:1,binding,...record};
    validate(complete,binding,scope);
    const data = encode(complete) + '\n';
    check(Buffer.byteLength(data) <= max,'Oversized receipt checkpoint');
    await writer.writeFile(data);
    await writer.sync();
    await rename(pending,path);
    committed = true;
    const directory = await open(dir,'r');
    try { await directory.sync(); } finally { await directory.close(); }
    return result;
  } finally {
    try { await writer.close(); } finally { if (!committed) await unlink(pending); }
  }
}
