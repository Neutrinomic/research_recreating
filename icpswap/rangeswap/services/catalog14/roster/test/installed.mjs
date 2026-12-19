// The frozen scenario creates a paid replacement at the original fee tier.
// The roster itself receives only anonymous public query access.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {install,named} from '../../../../test/rehearse.mjs';
import {bytes,client,digest} from '../../../registry/test/wallet.mjs';
import {image} from '../../../index/test/rehearse.mjs';
import {verify as continuity} from '../../continuity/scenario.mjs';
import {createCatalogRoster} from '../reader.mjs';
export {args,seed} from '../../continuity/scenario.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const guest = Principal.anonymous();
const v1 = 'ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2';
const v2 = '4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161';

// For these two generations each phase fits in a single registry page.
// Check every destination and request before handing it to PocketIC.
function probes(ctx,active,retired) {
  const {pic,current,state:s} = ctx;
  const registry = bytes(s.registry.canisterId), registryWire = s.registry.baseline.wire;
  return async ({approved,catalogId=ctx.canisterId,catalogWire=current.wire,misroute,pause}) => {
    const catalog = bytes(catalogId), pages = [], lookedUp = [];
    let observations = 0;
    async function query(target,method,arg) {
      const peer = Buffer.from(target).equals(registry);
      assert.deepEqual(target,peer ? registry : catalog);
      const binding = (peer ? registryWire : catalogWire)[method];
      assert.equal(binding.mode,'query');
      if (!peer) {
        assert.equal(method,'metadata');
        const [pool] = binding.decodeRequest(arg);
        assert.ok([active,retired].some(e=>Buffer.from(e.id).equals(pool)));
        lookedUp.push(pool);
        // Simulate receiving the replacement's valid reply for its predecessor.
        if (misroute && Buffer.from(pool).equals(retired.id)) arg = binding.encodeRequest([active.id]);
      } else if (method==='pools') {
        const [phase,after,limit] = binding.decodeRequest(arg);
        assert.deepEqual([after,limit],[0n,32]);
        pages.push(phase);
      } else {
        assert.equal(method,'growth_capacity');
        if (++observations===2 && pause) await pause();
      }
      return pic.queryCall({sender:guest,canisterId:peer?s.registry.canisterId:catalogId,method,arg});
    }
    const job = createCatalogRoster({registry,catalog,registryWire,catalogWire,approved,query});
    const result = await job.scan();
    assert.deepEqual([pages,observations],[[3,4,5],2]);
    assert.deepEqual(lookedUp.map(p=>Buffer.from(p).toString('hex')).sort(),
      [active,retired].map(e=>Buffer.from(e.id).toString('hex')).sort());
    return result;
  };
}

export async function verify(ctx) {
  const {current,state:s} = ctx;
  assert.deepEqual([digest(ctx.baseline.wasm),digest(current.wasm)],[v1,v2]);
  await continuity(ctx);
  const watch = client(ctx.pic,s.registry.canisterId,s.registry.baseline.wire,guest);
  const [active] = await watch('pools',3,0n,32), [retired] = await watch('pools',5,0n,32);
  const {found} = s.f;
  assert.deepEqual(retired,{...found,phase:5});
  assert.deepEqual([active.ledger0,active.ledger1,active.tier,active.spacing,active.creator,active.hash],
    [found.ledger0,found.ledger1,found.tier,found.spacing,bytes(named('catalog14-next')),s.release.hash]);
  assert.notDeepEqual(active.id,retired.id);
  assert.ok(active.creation>retired.creation);
  const approved = [found,active], scan = probes(ctx,active,retired);
  const records = (await watch('growth_capacity')).records;
  const expected = {records,examined:2,entries:[],review:[],recovery:[],unapproved:[]};
  const stable = async () => [await s.old('metadata',retired.id),await s.old('metadata',active.id),
    await s.old('admin_changes',0n,8),await s.old('pending',retired.id,null),await s.old('pools',null,64)];
  const before = await stable();
  assert.deepEqual([before[0].some.retired,before[1].some.retired],[true,false]);
  for (const catalogWire of [ctx.baseline.wire,current.wire]) {
    assert.deepEqual(await scan({approved,catalogWire}),{...expected,entries:[active,retired]});
  }
  const blocked = {...expected,entries:[retired],unapproved:[active]};
  const hash = active.hash.slice();
  hash[0] ^= 1;
  for (const pins of [[found],[found,{...active,hash}],[found,{...active,creator:retired.creator}],
    [found,{...active,registry:bytes(ctx.canisterId)}],[found,{...active,creation:active.creation+1n}]]) {
    assert.deepEqual(await scan({approved:pins}),blocked);
  }
  await assert.rejects(scan({approved,misroute:true}),{code:'identity'});

  // An independently installed, empty V2 gives genuine absent metadata for
  // both peers. Scanning cannot enroll either of them.
  const blank = await image('catalog',undefined,'index/catalog-growth-v2/build');
  assert.equal(digest(blank.wasm),v2);
  const catalogId = await install(ctx,blank.wasm,blank.constructor.encode([null]));
  const empty = client(ctx.pic,catalogId,current.wire,guest);
  const missing = {...expected,review:[active],recovery:[retired]};
  assert.deepEqual(await scan({approved,catalogId}),missing);
  assert.deepEqual(await scan({approved:[found],catalogId}),{...missing,unapproved:[active]});
  assert.deepEqual(await empty('pools',null,64),[]);
  assert.equal((await watch('growth_capacity')).records,records);

  // Pause just before the second observation. The fixture governor retires
  // the replacement independently. The entire old observation must fail.
  const arrived = Promise.withResolvers(), resume = Promise.withResolvers();
  const pending = scan({approved,pause:()=>{arrived.resolve(); return resume.promise;}});
  await Promise.race([arrived.promise,pending.then(()=>assert.fail('missing revision check'))]);
  try {
    assert.equal(await s.f.govern('retire',active.creation),true);
  } finally {
    resume.resolve();
  }
  await assert.rejects(pending,{code:'changed'});
  const later = (await watch('growth_capacity')).records;
  assert.ok(later>records);
  const history = [retired,{...active,phase:5}];
  assert.deepEqual(await watch('pools',5,0n,32),history);
  assert.deepEqual(await scan({approved}),{...expected,records:later,entries:history});
  assert.deepEqual(await stable(),before);
  console.log('CATALOG14_ROSTER',JSON.stringify({records:[records,later],active:active.creation,
    predecessor:retired.creation,stale:history.map(e=>e.creation),review:missing.review[0].creation,
    recovery:missing.recovery[0].creation,blocked:['identity','changed']},
    (_,v)=>typeof v==='bigint'?String(v):v));
  return 'Anonymous roster scans retained both generations, separated missing pools and rejected identity and revision conflicts.';
}
