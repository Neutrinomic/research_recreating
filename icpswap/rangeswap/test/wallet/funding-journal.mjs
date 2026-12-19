import {openSync, closeSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// Keep mutation methods private to the wallet. Callers hold a close handle.
const databases = new WeakMap();
const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? {$nat: String(v)} : v);
const decode = value => JSON.parse(value, (_, v) => v?.$nat === undefined ? v : BigInt(v.$nat));

export function openFundingJournal(path, {create = false} = {}) {
  if (!isAbsolute(path)) throw new Error('Use an absolute path to a private funding journal');
  // Never silently initialize an empty journal after a missing file or reset.
  if (create) closeSync(openSync(path, 'wx', 0o600));
  if (!statSync(path).isFile()) throw new Error('Expected a funding journal file');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
    if (create) db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE funding (
        seq INTEGER PRIMARY KEY,
        scope TEXT NOT NULL,
        request TEXT NOT NULL,
        terms TEXT NOT NULL,
        receipt TEXT UNIQUE,
        result TEXT,
        UNIQUE (scope, request)
      ) STRICT;
      CREATE UNIQUE INDEX unresolved ON funding(scope) WHERE result IS NULL;
      PRAGMA user_version=1;
      COMMIT;
    `);
    if (db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('Unknown funding journal');
    db.prepare('SELECT seq, scope, request, terms, receipt, result FROM funding LIMIT 0');
    const handle = Object.freeze({close() { databases.delete(handle); db.close(); }});
    databases.set(handle, db);
    return handle;
  } catch (error) {
    db.close();
    throw error;
  }
}

function entry(row) {
  if (!row) return null;
  const result = row.result ? decode(row.result) : {state: 'uncertain', block: null};
  return {...decode(row.terms), sequence: BigInt(row.seq), ...result};
}

export function bindJournal(handle, identity) {
  const db = databases.get(handle);
  if (!db) throw new Error('Open the trusted funding journal first');
  const scope = encode(identity);
  const get = id => entry(db.prepare('SELECT * FROM funding WHERE scope=? AND request=?').get(scope, String(id)));
  const pending = () => entry(db.prepare('SELECT * FROM funding WHERE scope=? AND result IS NULL').get(scope));
  function revision() {
    const latest = db.prepare('SELECT seq, result FROM funding WHERE scope=? ORDER BY seq DESC LIMIT 1').get(scope);
    if (latest?.result === null) throw new Error('Resolve the pending wallet funding first');
    return latest?.seq ?? 0;
  }
  function reserve(epoch, terms) {
    // The writer lock covers both the preview revision check and the insert.
    // The external ledger call can begin only after COMMIT has succeeded.
    db.exec('BEGIN IMMEDIATE');
    try {
      if (revision() !== epoch) throw new Error('Funding changed since preview');
      if (get(terms.id)) throw new Error('Funding request already recorded');
      db.prepare('INSERT INTO funding(scope, request, terms) VALUES (?, ?, ?)')
        .run(scope, String(terms.id), encode(terms));
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  function finish(id, result) {
    const row = get(id);
    const receipt = result.state === 'confirmed' ? encode([row.network, row.ledger, result.block]) : null;
    db.prepare('UPDATE funding SET result=?, receipt=? WHERE scope=? AND request=? AND result IS NULL')
      .run(encode(result), receipt, scope, String(id));
    const saved = get(id);
    if (saved.state !== result.state || saved.block !== result.block) throw new Error('Funding result conflict');
    return saved;
  }
  function history(after, limit) {
    return db.prepare('SELECT * FROM funding WHERE scope=? AND seq>? ORDER BY seq LIMIT ?')
      .all(scope, after, limit).map(entry);
  }
  return {get, pending, revision, reserve, finish, history};
}
