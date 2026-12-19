// Durable implementation of the guarded V5 creator client's journal contract.
// Only the inserting prompt may discard its intent. A reconnected reader can
// inspect it and request the registry's receipt, never recover write authority.
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, lstatSync, openSync, realpathSync} from 'node:fs';
import {dirname, isAbsolute, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual as same} from 'node:util';
import {hashValue} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';
import {initialPrice, pair} from '../../../test/wallet/prices.mjs';

const MAX = (1n << 64n) - 1n, MAX_BYTES = 16_384;
const check = (v,reason = 'Invalid creator intent') => { if (!v) throw Error(reason); };
const nat = n => typeof n === 'bigint' && n >= 0n;
const word = n => nat(n) && n <= MAX;
const positive = n => word(n) && n > 0n;
const count = (n,max=0xffffffff) => Number.isInteger(n) && n >= 0 && n <= max;
const ordinal = id => String(id).padStart(20,'0'); // SQLite integers are signed.
const fields = (obj,keys) => check(same(Object.keys(obj).sort(),keys.split(' ').sort()),
  'Unexpected creator intent fields');
function immutable(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
}
function identity(text) {
  const p = Principal.fromText(text);
  check(p.toText() === text && !p.isAnonymous() && p.toUint8Array().length, 'Invalid creator principal');
  return p;
}

function launch(p) {
  check(typeof p.hash === 'string' && /^[a-f0-9]{64}$/.test(p.hash) && !/^0+$/.test(p.hash));
  check(count(p.candidates,255) && p.candidates && count(p.revision,65535));
  check(Array.isArray(p.tokenFees) && p.tokenFees.length === 2 && p.tokenFees.every(word));
  const price = p.initial;
  fields(price,'base quote baseDecimals quoteDecimals quotePerBase tick sqrt');
  const base = {ledger:identity(price.base),decimals:price.baseDecimals};
  const quote = {ledger:identity(price.quote),decimals:price.quoteDecimals};
  const market = pair(base,quote,p.tier);
  const {tick,sqrt} = initialPrice(market,price.quotePerBase);
  check(market.key === p.key && price.tick === tick && same(price.sqrt,sqrt),'Incorrect launch price');
}

function funding(p) {
  check(p.balance + p.net === p.currentPrice && p.amount <= 1_000_000_000_000n);
  const t = p.target;
  // Published ledgers expose arbitrary Nat balances and allowances. Only
  // command amounts and timestamps are restricted to the registry u64.
  if (p.kind === 1) {
    fields(t,'method owner subaccount existing amount externalFee minimumBalance');
    const address = identity(p.owner).toUint8Array();
    const sub = new Uint8Array(32);
    sub[0] = address.length;
    sub.set(address,1);
    check(p.amount === p.gross && t.method === 'icrc1_transfer' && t.owner === p.registry &&
      same(t.subaccount,[...sub]) && nat(t.existing) && t.existing >= p.gross &&
      t.amount === 0n && t.externalFee === 0n && t.minimumBalance === 0n);
  } else {
    fields(t,'method spender subaccount amount expectedAllowance currentExpiry expires needsApproval externalFee balance minimumBalance');
    check(p.amount === p.net && t.method === 'icrc2_approve' && t.spender === p.registry &&
      t.subaccount === null && t.amount === p.gross && nat(t.expectedAllowance) && t.expectedAllowance >= p.gross &&
      (t.currentExpiry === null || (word(t.currentExpiry) && t.currentExpiry >= p.expires)) &&
      t.expires === p.expires && t.needsApproval === false && t.externalFee === 0n &&
      nat(t.balance) && t.balance >= p.gross && t.minimumBalance === p.gross);
  }
}

function validate(p,scope,id) {
  check(p.id === id && positive(id) && p.owner === scope.owner && p.registry === scope.registry &&
    p.manager === scope.manager && p.status === 'review', 'Wrong creator request or journal');
  const kinds = [null,'fund','fund','withdraw','issue','return','create'];
  check(count(p.kind,6) && p.kind > 0 && kinds[p.kind] === p.action);
  const opens = [1,2,4,6].includes(p.kind);
  let keys = 'owner registry manager key ledger0 ledger1 tier spacing action ownerReview balance currentPrice managerFee id expires link fee status kind amount';
  if (opens) keys += ' initial tokenFees hash candidates revision';
  if (p.kind !== 6) keys += ' gross net';
  if (p.kind <= 2) keys += ' target';
  if (p.kind === 3) keys += ' destination';
  if (p.kind >= 5) keys += ' issuance originalPrice';
  fields(p,keys);
  const market = pair({ledger:identity(p.ledger0),decimals:0},{ledger:identity(p.ledger1),decimals:0},p.tier);
  check(market.forward && market.key === p.key && market.spacing === p.spacing &&
    ![p.ledger0,p.ledger1].includes(p.registry));
  check(positive(p.amount) && positive(p.currentPrice) && positive(p.expires) &&
    word(p.balance) && word(p.managerFee) && p.fee === (p.kind <= 3 ? p.managerFee : 0n));
  const r = p.ownerReview;
  fields(r,'high rights matching pending funding protectedExit exitAttempts');
  check(r.high === id-1n && count(r.rights) && count(r.pending) && count(r.exitAttempts,255) &&
    [r.matching,r.funding,r.protectedExit].every(flag=>typeof flag === 'boolean') &&
    (!r.funding || r.pending > 0) && (!r.matching || r.rights > 0) && (p.kind === 3 || r.matching === (p.kind >= 5)) &&
    BigInt(r.rights+r.exitAttempts) <= MAX-r.high);
  if (opens) {
    check(!r.protectedExit);
    launch(p);
  }
  if (p.kind >= 5) {
    check(r.rights > 0 && positive(p.issuance) && p.issuance < id &&
      positive(p.link) && p.originalPrice === p.amount);
  } else check(p.link === 0n);
  if (p.kind !== 6) check(positive(p.gross) && positive(p.net) && p.gross === p.net+p.fee);
  if (p.kind <= 2) {
    check(!r.funding);
    funding(p);
  } else if (p.kind === 3) {
    check(p.destination === p.owner && p.amount === p.gross && p.gross <= p.balance);
    if (r.protectedExit) check(p.gross === p.balance && !r.pending && !r.rights && r.exitAttempts > 0);
  } else if (p.kind === 4) {
    check(p.amount === p.currentPrice && p.gross === p.amount && p.balance >= p.amount);
  } else if (p.kind === 5) check(p.gross === p.amount);
}

// Require an exact, lossless round trip. Unexpected fields (including any
// supplied credentials) are never written. The checksum detects local damage,
// not rollback by another party with write access to this trusted directory.
function encode(plan) {
  const blob = Buffer.from(JSON.stringify(plan,(_,v) => {
    if (typeof v === 'bigint') return {$nat:String(v)};
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]]));
    }
    return v;
  }));
  check(blob.length <= MAX_BYTES,'Oversized creator intent');
  return blob;
}
function decode(blob,scope,id) {
  const plan = JSON.parse(Buffer.from(blob).toString('utf8'),(_,v) =>
    v && typeof v === 'object' && Object.hasOwn(v,'$nat') ? BigInt(v.$nat) : v);
  check(encode(plan).equals(blob),'Noncanonical creator intent');
  validate(plan,scope,id);
  return immutable(plan);
}

const privateMode = st => st.uid === process.getuid() && !(st.mode & 0o077);
function fileState(path,create=false) {
  check(isAbsolute(path) && resolve(path) === path && realpathSync(dirname(path)) === dirname(path),
    'Choose a canonical absolute journal path');
  const dir = lstatSync(dirname(path));
  check(dir.isDirectory() && privateMode(dir),'Use a private journal directory');
  for (const suffix of ['-journal','-wal','-shm']) {
    const peer = lstatSync(path+suffix,{throwIfNoEntry:false});
    if (peer) check(!create && suffix === '-journal' && peer.isFile() && peer.nlink === 1 &&
      privateMode(peer),'Unexpected SQLite side file');
  }
  if (create) closeSync(openSync(path,'wx',0o600));
  const file = lstatSync(path);
  check(file.isFile() && file.nlink === 1 && privateMode(file),'Use a private regular journal file');
  return file;
}

export function creatorJournal({file,owner,registry,manager,rootKey,create=false}) {
  check(rootKey instanceof Uint8Array && rootKey.length > 0,'Trusted network root required');
  check(typeof create === 'boolean','Invalid journal creation flag');
  const scope = Object.freeze({network:Buffer.from(hashValue(rootKey)).toString('hex'),
    owner:identity(owner.toText()).toText(),registry:identity(registry.toText()).toText(),
    manager:identity(manager.toText()).toText()});
  check(new Set([scope.owner,scope.manager,scope.registry]).size === 3,'Overlapping creator principals');
  const binding = JSON.stringify({version:1,...scope});
  const prefix = scope.registry+'/'+scope.owner+'/';
  function request(key) {
    check(typeof key === 'string' && key.startsWith(prefix), 'Wrong creator scope');
    const text = key.slice(prefix.length);
    check(/^[1-9][0-9]{0,19}$/.test(text) && positive(BigInt(text)),'Invalid creator request number');
    return BigInt(text);
  }
  const checksum = (key,permit,blob) => createHash('sha256')
    .update(binding).update(key).update(permit).update(blob).digest();
  const original = fileState(file,create);
  const db = new DatabaseSync(file,{allowExtension:false});
  const releases = new WeakMap();
  function active() {
    check(db.isOpen,'Creator journal closed');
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
        'CREATE TABLE profile(id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL, entries INTEGER NOT NULL CHECK(entries>=0)) STRICT;'+
        'CREATE TABLE intents(ordinal TEXT PRIMARY KEY CHECK(length(ordinal)=20), permit TEXT NOT NULL, '+
        'body BLOB NOT NULL CHECK(length(body)<=16384), checksum BLOB NOT NULL) STRICT;');
      db.prepare('INSERT INTO profile VALUES(1,?,0)').run(binding);
    });
    const profile = db.prepare('SELECT binding,entries FROM profile WHERE id=1');
    function inspect() {
      active();
      const p = profile.get();
      check(p?.binding === binding,'Wrong network, owner, registry or manager');
      return p;
    }
    write(()=>{
      check(inspect().entries === db.prepare('SELECT count(*) AS n FROM intents').get().n,'Incomplete journal');
    });
    const byId = db.prepare('SELECT * FROM intents WHERE ordinal=?');
    const range = db.prepare('SELECT * FROM intents WHERE ordinal>? ORDER BY ordinal LIMIT ?');
    const add = db.prepare('INSERT INTO intents VALUES(?,?,?,?) ON CONFLICT(ordinal) DO NOTHING');
    const remove = db.prepare('DELETE FROM intents WHERE ordinal=? AND permit=? AND body=?');
    const update = db.prepare('UPDATE profile SET entries=entries+? WHERE id=1 AND binding=?');
    function parse(row) {
      if (!row) return null;
      const {ordinal:key,permit,body} = row;
      check(/^[0-9]{20}$/.test(key) && checksum(key,permit,body).equals(row.checksum),'Damaged creator intent');
      return decode(body,scope,BigInt(key));
    }
    function intent(id) {
      check(positive(id),'Invalid creator request number');
      inspect();
      return parse(byId.get(ordinal(id)));
    }
    function insert(key,plan) {
      const id = request(key), number = ordinal(id);
      validate(plan,scope,id);
      const body = encode(plan);
      check(same(decode(body,scope,id),plan),'Lossy creator intent');
      if (releases.has(plan)) return false;
      const permit = randomUUID();
      const ok = write(()=>{
        inspect();
        if (!add.run(number,permit,body,checksum(number,permit,body)).changes) return false;
        check(update.run(1,binding).changes === 1,'Failed to advance creator journal');
        return true;
      });
      if (ok) releases.set(plan,permit);
      return ok;
    }
    function discard(key,plan) {
      const id = request(key), permit = releases.get(plan);
      if (!permit || plan.id !== id) return false;
      const removed = write(()=>{
        inspect();
        if (!remove.run(ordinal(id),permit,encode(plan)).changes) return false;
        check(update.run(-1,binding).changes === 1,'Failed to release creator intent');
        return true;
      });
      if (removed) releases.set(plan,null);
      return removed;
    }
    function page({after=0n,limit=16}={}) {
      check(word(after) && count(limit,32) && limit > 0,'Invalid creator history page');
      inspect();
      const rows = range.all(ordinal(after),limit+1);
      const items = rows.slice(0,limit).map(parse);
      return immutable({items,next:rows.length > limit ? items.at(-1).id : null});
    }
    function close() { if (db.isOpen) db.close(); }
    return Object.freeze({scope,insert,discard,read:key=>intent(request(key)),intent,page,close});
  } catch (error) {
    db.close();
    throw error;
  }
}
