// One private database per creator, registry, manager and network. Keep the
// signed Wire argument and the two local review fields needed to reconstruct
// the original exit display. Never persist a signer or a replay capability.
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, lstatSync, openSync, realpathSync} from 'node:fs';
import {dirname, isAbsolute, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual as same} from 'node:util';
import {hashValue} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';

const PROTECTED = 16, SHARED = 5600, MAX = (1n << 64n) - 1n;
const check = (v,reason) => { if (!v) throw Error(reason); };
const word = n => typeof n === 'bigint' && n >= 0n && n <= MAX;
const valid = n => Number.isInteger(n) && n > 0 && n <= PROTECTED + SHARED;
const privateMode = st => st.uid === process.getuid() && !(st.mode & 0o077);

function identity(p) {
  const text = p.toText(), id = Principal.fromText(text);
  check(id.toText() === text && !id.isAnonymous() && id.toUint8Array().length,
    'Invalid exit principal');
  return text;
}

function fileState(path,create=false) {
  check(isAbsolute(path) && resolve(path) === path && realpathSync(dirname(path)) === dirname(path),
    'Choose a canonical absolute journal path');
  const dir = lstatSync(dirname(path));
  check(dir.isDirectory() && privateMode(dir),'Use a private journal directory');
  for (const suffix of ['-journal','-wal','-shm']) {
    const side = lstatSync(path+suffix,{throwIfNoEntry:false});
    if (side) check(!create && suffix === '-journal' && side.isFile() && side.nlink === 1 &&
      privateMode(side),'Unexpected SQLite side file');
  }
  if (create) closeSync(openSync(path,'wx',0o600));
  const file = lstatSync(path);
  check(file.isFile() && file.nlink === 1 && privateMode(file),'Use a private regular journal file');
  return file;
}

export function exitJournal({file,owner,registry,manager,rootKey,registryWire,create=false}) {
  check(rootKey instanceof Uint8Array && rootKey.length,'Trusted network root required');
  check(typeof create === 'boolean','Invalid journal creation flag');
  const scope = Object.freeze({network:Buffer.from(hashValue(rootKey)).toString('hex'),
    owner:identity(owner),registry:identity(registry),manager:identity(manager)});
  check(new Set([scope.owner,scope.manager,scope.registry]).size === 3,'Overlapping exit principals');
  const {methodName,mode,encodeRequest,decodeRequest} = registryWire?.withdraw_exit ?? {};
  check(methodName === 'withdraw_exit' && mode === 'update' &&
    typeof encodeRequest === 'function' && typeof decodeRequest === 'function',
    'Pin the registry withdraw_exit Wire codec');
  const binding = JSON.stringify({version:1,kind:'withdraw-exit',...scope});
  const prefix = scope.registry+'/'+scope.owner+'/withdraw-exit/';
  function sequenceOf(key) {
    check(typeof key === 'string' && key.startsWith(prefix),'Wrong exit scope');
    const seq = Number(key.slice(prefix.length));
    check(valid(seq) && key === prefix+seq,'Invalid exit sequence key');
    return seq;
  }
  // The local checksum detects damage. A trusted wallet directory and backup
  // policy are still needed to prevent the database from being rolled back.
  const digest = (sequence,high,shared,permit,arg) => createHash('sha256')
    .update(JSON.stringify([binding,sequence,high,shared,permit])).update(arg).digest();

  function display(sequence,high,shared,arg) {
    check(valid(sequence) && word(high) && high > 0n && arg.length > 0 && arg.length <= 256,
      'Invalid exit request');
    const values = decodeRequest(arg);
    const [wallet,seq,bank,gross,fee,revision,anchor,expires] = values;
    check(values.length === 8 && same(encodeRequest(values),arg) && seq === sequence &&
      Principal.fromUint8Array(wallet).toText() === scope.owner &&
      Principal.fromUint8Array(bank).toText() === scope.manager,'Wrong exit Wire terms');
    const reserved = Math.max(0,PROTECTED+1-sequence), remaining = reserved+shared;
    check(Number.isInteger(shared) && shared >= 0 && shared <= SHARED &&
      remaining > 0 && sequence-1+remaining <= PROTECTED+SHARED,'Invalid exit capacity');
    const delay = sequence === 1 ? 60n : reserved ? 900n : 86400n;
    check(word(gross) && word(fee) && gross > fee && word(anchor) && word(expires) &&
      Number.isInteger(revision) && revision > 0 && revision <= 65535,'Invalid exit terms');
    const retryAfter = anchor + delay*1_000_000_000n;
    check(expires > retryAfter,'Exit expires before eligibility');
    return Object.freeze({registry:scope.registry,owner:scope.owner,ledger:scope.manager,
      method:methodName,sequence,high,destination:scope.owner,gross,fee,net:gross-fee,
      revision,anchor,retryAfter,expires,
      quota:Object.freeze({protected:reserved,shared,remaining}),arg:Object.freeze([...arg])});
  }

  const original = fileState(file,create);
  const db = new DatabaseSync(file,{allowExtension:false});
  const releases = new WeakMap();
  function active() {
    check(db.isOpen,'Exit journal closed');
    const st = fileState(file);
    check(st.dev === original.dev && st.ino === original.ino,'Journal file changed');
  }
  function write(fn) {
    active();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=EXTRA;');
    check(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode==='delete','SQLite journal unavailable');
    if (create) write(()=>{
      db.exec(
        'CREATE TABLE exit_profile(id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL, '+
          'entries INTEGER NOT NULL CHECK(entries BETWEEN 0 AND 5616)) STRICT;'+
        'CREATE TABLE exit_intents(sequence INTEGER PRIMARY KEY CHECK(sequence BETWEEN 1 AND 5616), '+
          'high TEXT NOT NULL CHECK(length(high) BETWEEN 1 AND 20), shared INTEGER NOT NULL, '+
          'permit TEXT NOT NULL, arg BLOB NOT NULL CHECK(length(arg) BETWEEN 1 AND 256), '+
          'checksum BLOB NOT NULL CHECK(length(checksum)=32)) STRICT;');
      db.prepare('INSERT INTO exit_profile VALUES(1,?,0)').run(binding);
    });
    const profile = db.prepare('SELECT binding,entries,(SELECT count(*) FROM exit_intents) AS saved '+
      'FROM exit_profile WHERE id=1');
    function inspect() {
      active();
      const p = profile.get();
      check(p?.binding === binding,'Wrong network, owner, registry or manager');
      check(p.saved === p.entries,'Incomplete exit journal');
    }
    inspect();
    const find = db.prepare('SELECT * FROM exit_intents WHERE sequence=?');
    const add = db.prepare('INSERT INTO exit_intents VALUES(?,?,?,?,?,?) ON CONFLICT(sequence) DO NOTHING');
    const remove = db.prepare('DELETE FROM exit_intents WHERE sequence=? AND permit=? AND checksum=?');
    const update = db.prepare('UPDATE exit_profile SET entries=entries+? WHERE id=1 AND binding=?');
    function intent(sequence) {
      check(valid(sequence),'Invalid exit sequence');
      inspect();
      const row = find.get(sequence);
      if (!row) return null;
      const {high,shared,permit,arg,checksum} = row;
      check(/^[1-9][0-9]{0,19}$/.test(high) && digest(sequence,high,shared,permit,arg).equals(checksum),
        'Damaged exit intent');
      return display(sequence,BigInt(high),shared,arg);
    }
    function insert(key,plan) {
      const sequence = sequenceOf(key);
      if (releases.has(plan)) return false;
      check(Array.isArray(plan.arg) && plan.arg.length <= 256,'Invalid exit argument');
      const arg = Uint8Array.from(plan.arg), shared = plan.quota.shared;
      const saved = display(sequence,plan.high,shared,arg);
      check(same(saved,plan),'Exit approval and Wire argument differ');
      // The highest ordinary request is an unsigned u64. SQLite integers
      // are signed, so store its canonical decimal representation.
      const high = String(saved.high), permit = randomUUID();
      const checksum = digest(sequence,high,shared,permit,arg);
      const ok = write(()=>{
        inspect();
        if (!add.run(sequence,high,shared,permit,arg,checksum).changes) return false;
        check(update.run(1,binding).changes === 1,'Failed to advance exit journal');
        return true;
      });
      if (ok) releases.set(plan,{saved,permit,checksum});
      return ok;
    }
    function discard(key,plan) {
      const sequence = sequenceOf(key), grant = releases.get(plan);
      if (!grant || grant.saved.sequence !== sequence || !same(grant.saved,plan)) return false;
      const removed = write(()=>{
        if (!same(intent(sequence),grant.saved)) return false;
        if (!remove.run(sequence,grant.permit,grant.checksum).changes) return false;
        check(update.run(-1,binding).changes === 1,'Failed to release exit intent');
        return true;
      });
      if (removed) releases.set(plan,null);
      return removed;
    }
    function close() { if (db.isOpen) db.close(); }
    return Object.freeze({scope,insert,discard,read:key=>intent(sequenceOf(key)),intent,close});
  } catch (error) {
    db.close();
    throw error;
  }
}
