// Read-only summary of local cdk-rsx reports, independent comparison and
// refusal controls. No dynamic command or path from a receipt is executed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pins,modes} from './guard.mjs';

const folder = process.argv[2];
const text = path=>readFile(path,'utf8');
const sha = async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const original = '../../target/idle13-options/measured.json';
assert.equal(await sha(original),'06160a706b1a96a2181b9954a7f6c473ac7d78279e82fd14b9bb1e4aa90b1f00');
const reference = JSON.parse(await text(original));
assert.deepEqual([reference.pocketIc,reference.registry,reference.pool],[pins.host,pins.registryWasm,pins.poolWasm]);
const scenario = await sha('scenario.mjs');
const reasons = {extra:'parts',stale:'stale',allocated:'allocated',poolPaused:'paused',
  registryPaused:'registry',changed:'registryVersion',unknown:'unknown'};
const receipts = {}, controls = {};
let measured;
for (const mode of modes) {
  const count = ['retain','release'].includes(mode)?3:1;
  for (let n=1;n<=count;n++) {
    const name=mode+'-'+n;
    const path=join(folder,name);
    const r=JSON.parse(await text(path+'.json'));
    assert.equal(r.status,'PASS');
    assert.equal(r.assertionsPassed,true);
    assert.equal(r.installedWasmSha256,pins.registryWasm);
    assert.equal(r.artifact.sha256,pins.registryManifest);
    assert.equal(r.pocketIc.sha256,pins.host);
    assert.equal(r.scenario.sha256,scenario);
    const tag='INSTALLATION_COST ';
    const lines=(await text(path+'.log')).split('\n').filter(line=>line.startsWith(tag));
    assert.equal(lines.length,1);
    const t=JSON.parse(lines[0].slice(tag.length));
    const {saved,pool,registry,host,image,service,...out}=t;
    assert.deepEqual([host,image,service],[pins.host,pins.poolWasm,pins.registryWasm]);
    const release=['release','overlap'].includes(mode);
    const uncertain=['dropped','missing'].includes(mode);
    const retain=mode==='retain';
    const committed=release||mode==='dropped';
    const expected={mode,state:release?'confirmed':retain?'retained':uncertain?'uncertain':'refused',
      sent:Number(release||uncertain),committed,stored:committed?0:mode==='extra'?9:8,
      activations:Number(release||retain||mode==='allocated')};
    if (reasons[mode]) expected.reason=reasons[mode];
    assert.deepEqual(out,expected);
    if (retain) assert.deepEqual([pool,registry,saved],['0','0','0']);
    if (release) {
      assert.equal(saved,String(reference.reportedDailySaving));
      assert.ok(BigInt(pool)>BigInt(reference.clearOnlyCost) && BigInt(registry)>0n);
      const total=BigInt(pool)+BigInt(registry);
      const sample={pool,registry,total:String(total),dailySaving:saved,
        breakEvenHours:Number(total*2400n/BigInt(saved))/100};
      if (!measured) measured=sample;
      else assert.deepEqual(sample,measured);
    }
    receipts[name]={report:await sha(path+'.json'),log:await sha(path+'.log')};
    controls[mode]=expected;
  }
}
console.log(JSON.stringify({scope:'Single-writer disposable PocketIC. Costs of registry and pool only.',
  pocketIc:pins.host,registry:pins.registryWasm,pool:pins.poolWasm,scenario,driver:await sha('guard.mjs'),
  releasesPerArm:3,reference:await sha(original),savedBytes:reference.savedBytes,
  measured,controls,receipts},null,2));
