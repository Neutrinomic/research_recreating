// PocketIC only. The registry fixture controller observes the registry module.
// Pool maintenance and V5 registration both use the same governance principal.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {bytes, client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {V5, describePair} from './images.mjs';
import {observe,independentCustody} from './observe.mjs';

const principal = raw => Principal.fromUint8Array(Uint8Array.from(raw)).toText();
const hex = raw => Buffer.from(raw).toString('hex');
function entry(row) {
  assert.equal(row?.phase, 3, 'inactive registry entry');
  return {
    pool:principal(row.id), creation:String(row.creation), creator:principal(row.creator),
    ledger0:principal(row.ledger0), ledger1:principal(row.ledger1),
    tier:row.tier, spacing:row.spacing, hash:hex(row.hash),
  };
}
export function selection(fixture, release) {
  return fixture.targets.map(({id,creation}) => ({
    pool:id.toText(), creation:String(creation), version:release.version, digest:release.wasmSha256,
  }));
}
export function local(ctx, images, fixture) {
  assert.equal(ctx.baseline.wasmSha256, V5);
  const {pic,canisterId,sender} = ctx;
  const {source,destination} = images;
  const registry = canisterId.toText(), gov = fixture.gov;
  const targets = new Map(fixture.targets.map(t => [t.id.toText(),t]));
  assert.equal(targets.size, fixture.targets.length);
  const control = pocket({pic, sender, baseline:source, current:destination});
  const pools = pocket({pic, sender:gov, baseline:source, current:destination});
  const govern = client(pic,canisterId,ctx.baseline.wire,gov);
  const identity = () => ({registry, governance:gov.toText(), registryImage:V5, ...describePair(images)});
  const get = (pool, creation) => {
    const t = targets.get(pool);
    assert.ok(t && String(t.creation) === creation, 'unknown creation');
    return t;
  };
  return {
    ...pools,
    package:identity,
    async registry(pool, creation) {
      const t = get(pool,creation);
      const status = await control.status(registry);
      assert.equal(status.digest, V5, 'registry image changed');
      assert.deepEqual(status.controllers, [sender.toText()], 'registry controller changed');
      assert.equal(status.state, 'running');
      const meta = await govern('metadata');
      assert.equal(principal(meta.governance), gov.toText(), 'unexpected governance');
      const row = (await govern('pool_by_creation', t.creation))?.some;
      const member = entry(row);
      assert.equal(member.pool, pool);
      assert.equal(member.creation, creation);
      assert.deepEqual(member,entry({...t.entry,hash:row.hash}),'initial membership changed');
      assert.deepEqual([member.ledger0,member.ledger1],t.ledgers.map(l=>l.id.toText()));
      const lookup = (await govern('get_pool',row.ledger1,row.ledger0,row.tier))?.some;
      assert.deepEqual(entry(lookup),member,'pair resolves to a different generation');
      // V5 allocates governance batch IDs consecutively and never reuses a slot.
      for (let id=1n; id<=16n; id++) {
        const batch = (await govern('batch_status',id))?.some;
        if (!batch) break;
        assert.equal(batch.id,id);
        assert.equal(batch.targets.length,batch.states.length);
        const i = batch.targets.indexOf(t.creation);
        if (i !== -1) assert.ok([3,4,5].includes(batch.states[i]), 'registry batch still owns this target');
      }
      const after = await govern('metadata');
      assert.deepEqual(after,meta,'registry changed during observation');
      return {revision:meta.changes, approved:hex(meta.hash), member};
    },
    async profile(pool,creation) {
      const t = get(pool,creation);
      const p = (await govern('pool_profile',t.creation))?.some;
      assert.ok(p && p.cycles>0n, 'active registry profile missing');
      return {pool:principal(p.pool), creation:String(p.creation), digest:hex(p.hash), version:String(p.version)};
    },
    custody:pool=>independentCustody(targets.get(pool),ctx,images),
    async observe(pool,successor,initial=false) {
      const t = targets.get(pool);
      assert.ok(t, 'missing local inventory');
      const wire = successor ? destination.wire : source.wire;
      const terms = await client(pic,t.id,wire,gov)('pool_terms');
      assert.equal(principal(terms.registry),registry);
      assert.equal(terms.creation,t.creation);
      assert.equal(terms.retired,false);
      assert.equal(principal(terms.creator),principal(t.entry.creator),'creator mismatch');
      assert.equal(terms.fee_ppm,t.entry.tier,'fee tier mismatch');
      assert.equal(terms.spacing,t.entry.spacing,'tick spacing mismatch');
      return observe({pic,wire,pool:t.id,gov,ledgers:t.ledgers,owners:t.owners,roles:t.roles,
        target:t,ctx,images,initial});
    },
    async record(pool,creation,revision) {
      const t = get(pool,creation);
      return govern('record_pool_upgrade',t.creation,bytes(t.id),source.hash,destination.hash,revision);
    },
  };
}
