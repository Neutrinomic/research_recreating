// Read-only construction and revalidation of a V5 maintenance plan.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {V5} from './images.mjs';
import {digest} from './journal.mjs';

const unique = items => assert.equal(new Set(items).size, items.length, 'duplicate identity');
const hash = text => assert.match(text,/^[0-9a-f]{64}$/);
export function natural(text) {
  assert.match(text,/^(0|[1-9][0-9]{0,19})$/);
  assert.ok(BigInt(text) < (1n << 64n));
}
function identity(text) {
  const value = Principal.fromText(text);
  assert.ok(!value.isAnonymous() && value.toUint8Array().length > 0);
  assert.equal(value.toText(), text, 'noncanonical principal');
}

function checkPackage(host) {
  const pkg = structuredClone(host.package());
  const {registry,governance,registryImage,path,source,destination} = pkg;
  [registry,governance].forEach(identity);
  assert.notEqual(registry, governance);
  assert.equal(host.actor, governance);
  assert.equal(registryImage, V5);
  assert.ok(['direct','single','linked','series','chain'].includes(path));
  assert.equal(source.version, 13);
  assert.equal(destination.version, 14);
  assert.notEqual(source.digest, destination.digest);
  for (const image of [source,destination]) {
    [image.digest,image.manifest,image.constructorDigest].forEach(hash);
  }
  return pkg;
}
export function summarize(view) {
  const {mode,modes,epoch,records,paused,tip,parentTip,lastTag,canRestore,access,business,custody}=view;
  assert.ok([0,1,2].includes(mode) && Number.isInteger(modes) && modes >= 0 && modes <= 255);
  [epoch, records].forEach(natural);
  [tip,parentTip].forEach(hash);
  assert.equal(typeof paused,'boolean');
  assert.equal(typeof lastTag,'string');
  assert.equal(typeof canRestore,'boolean');
  assert.ok(Array.isArray(access) && access.length && business && custody, 'missing observation');
  return {mode,modes,epoch,records,paused,tip,parentTip,lastTag,canRestore,
    access:digest(access), business:digest(business), custody:digest(custody)};
}

// A numeric return to mode 1 does not necessarily restore the creator or allowlist.
export function restorable({mode,modes,paused,canRestore}) {
  return !paused && canRestore && (mode === 2 || (modes < 252 && (mode !== 1 || modes > 0)));
}

export function unchanged(host, pkg) {
  assert.deepEqual(checkPackage(host),pkg,'authority or release changed');
}
export async function verify(host, pkg, target, revision, installed, pinned, state) {
  const {pool,creation,member}=target;
  const {registry,governance,destination}=pkg;
  const row = {revision,approved:destination.digest,member:{...member,hash:pinned}};
  assert.deepEqual(await host.registry(pool,creation),row,'registry evidence changed');
  const status = await host.status(pool);
  const {version}=status;
  natural(version);
  assert.deepEqual(status,{version,digest:installed,controllers:[registry,governance].sort(),state},
    'management evidence changed');
  if (state === 'running' && installed === pinned) {
    assert.deepEqual(await host.profile(pool,creation),{pool,creation,version,digest:pinned},
      'active profile changed');
  }
  assert.deepEqual(await host.status(pool),status,'status changed during review');
  assert.deepEqual(await host.registry(pool,creation),row,'registry changed during review');
  unchanged(host,pkg);
  return version;
}

export async function review(host, id, selection) {
  assert.match(id,/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
  assert.ok(Array.isArray(selection) && selection.length > 0 && selection.length <= 128,'batch size');
  const items = structuredClone(selection);
  const pkg = checkPackage(host);
  unique([pkg.registry,pkg.governance,...items.map(x=>x.pool)]);
  unique(items.map(x=>x.creation));
  let revision, edits=0;
  const targets=[];
  for (const item of items) {
    const {pool,creation,version,digest:wasm} = item;
    assert.deepEqual(item,{pool,creation,version,digest:wasm});
    identity(pool);
    natural(creation);
    assert.notEqual(creation,'0');
    hash(wasm);
    assert.ok(Number.isSafeInteger(version) && version >= 13);
    if (version === 13) {
      assert.equal(wasm,pkg.source.digest);
      edits++;
    } else if (version === 14) assert.equal(wasm,pkg.destination.digest);
    else assert.ok(![pkg.source.digest,pkg.destination.digest].includes(wasm),'conflicting release label');
    const entry = await host.registry(pool,creation);
    const {member} = entry;
    revision ??= entry.revision;
    assert.ok(Number.isInteger(revision) && revision > 0 && revision + edits <= 4096,
      'insufficient registry revisions');
    assert.equal(member.pool,pool);
    assert.equal(member.creation,creation);
    assert.equal(member.hash,wasm);
    [member.ledger0,member.ledger1,member.creator].forEach(identity);
    unique([pool,pkg.registry,member.ledger0,member.ledger1]);
    for (const n of [member.tier,member.spacing]) assert.ok(Number.isSafeInteger(n) && n > 0);
    const target = {id:id+'/'+pool,...item,member:structuredClone(member)};
    target.management = await verify(host,pkg,target,revision,wasm,wasm,'running');
    if (version === 13) {
      target.initial = summarize(await host.observe(pool,false,true));
      assert.ok(restorable(target.initial),'cannot preserve mode and access');
      assert.deepEqual(await host.backups(pool),[],'existing snapshot');
      assert.equal(await verify(host,pkg,target,revision,wasm,wasm,'running'),target.management,
        'pool changed during review');
    }
    targets.push(target);
  }
  return {id,package:pkg,revision,targets};
}
