// The publisher may save another batch even when its source is stopped.
// Verify that a real cursor advance prevents installation on every retry.
import {Assert} from 'node:assert';
import {closeSync,fsyncSync,openSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bytes} from '../registry/test/wallet.mjs';
import {coordinator} from './coordinator.mjs';
import {local,selection} from './local.mjs';
import {releases,V5} from './images.mjs';
import {prepare} from './connect-scene.mjs';
import {inspectDelivery,validateDelivery} from './connect.mjs';
import {assertCatalog,V2} from './connect-catalog.mjs';
export {args} from './fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});

async function controls(ctx,images,{host,f,t,catalog,connection}) {
  const pool=t.id.toText();
  const view=await host.observe(pool,false,true);
  const external=await inspectDelivery(ctx,images,t);
  assert.deepEqual(view.custody,await host.custody(pool));
  assert.equal(view.business.decisions.length,9);
  validateDelivery(external,t,view,true);
  const rejected=[];
  const wrong=(label,edit,reason)=>{
    const a=structuredClone(external), b=structuredClone(view);
    edit(a.catalog,b,a);
    assert.throws(()=>validateDelivery(a,t,b,true),reason);
    rejected.push(label);
  };
  wrong('receiverLength',(_,b)=>{b.business.activity.confirmed='3';},/unconfirmed receiver/);
  wrong('receiverFill',(_,b)=>{b.custody.delivery.fills[1].gross='0';},/receiver and producer/);
  wrong('creation',c=>{c.display.creation++;},/publication/);
  wrong('registry',c=>{c.registry=bytes(t.id);},/catalog source/);
  wrong('position',c=>{c.owners.find(o=>o.positions.length).positions.pop();},/positions or visibility/);
  wrong('dirty',c=>{c.display.dirty=true;},/publication/);
  wrong('revision',c=>{c.display.records--;},/stale catalog/);
  wrong('gap',c=>{c.activity[1].sequence++;},/catalog fill/);
  wrong('changed',c=>{c.activity[0].fill.gross++;},/catalog fill/);
  wrong('fees',c=>{c.totals.fees1[1]++;},/directional totals/);
  wrong('truncated',c=>{c.pending.pop();},/pending prefix/);
  wrong('overAck',c=>{c.totals.saved=c.totals.count+1n;},/prefix bounds/);
  wrong('capacity',c=>{c.capacity.remaining++;},/V2 capacity/);
  assert.throws(()=>assertCatalog(ctx,{...catalog}),/catalog/i);
  const copied=target=>local(ctx,images,{...f,targets:[target]}).observe(pool,false,true);
  await assert.rejects(copied({...t}),/missing enrollment/);
  await assert.rejects(copied({...t,connection}),/missing enrollment/);
  return [...rejected,'catalogCopy','missingPeer','copiedPeer'];
}

export async function seed(ctx) {
  const root=mkdtempSync(join(tmpdir(),'rangeswap-catalog-drift-'));
  try { return await exercise(ctx,root); }
  finally { rmSync(root,{recursive:true,force:true}); }
}

async function exercise(ctx,root) {
  const images=await releases();
  const prepared=await prepare(ctx,images,root);
  const {f,t,host,catalog,connection}=prepared;
  const refused=await controls(ctx,images,prepared);
  const pool=t.id.toText(), source=bytes(t.id);
  const directory=join(root,'journal');
  mkdirSync(directory,{mode:0o700});
  const id='external';
  let approval, backup, installs=0;
  {
    const original=await host.custody(pool);
    const open=()=>coordinator(directory,{
      ...local(ctx,images,f),
      async backup(target) {
        assert.equal(target,pool);
        assert.equal(backup,undefined);
        backup=await host.backup(target);
        assert.equal((await host.status(target)).state,'stopped');
        const [row]=await catalog.controller('pending',source,null);
        assert.equal(row.sequence,2n);
        const file=join(root,'second.json');
        const saved=JSON.stringify({pool,creation:String(t.creation),row},
          (k,v)=>typeof v==='bigint'?String(v):v);
        writeFileSync(file,saved,{flag:'wx',flush:true,mode:0o600});
        const fd=openSync(root,'r');
        try {fsyncSync(fd);} finally {closeSync(fd);}
        assert.equal(readFileSync(file,'utf8'),saved);
        assert.equal(await catalog.controller('acknowledge',source,row.sequence),true);
        return backup;
      },
      async install(){ installs++; throw Error('unexpected install'); },
    },key=>key===id?approval:null);
    approval=await open().review(id,selection(f,images.source));
    const admission=await open().admit(id);
    assert.equal(admission.tasks[0].stage,'Admitted');
    const attempts=[];
    for(const run of [()=>open().run(id),()=>open().retryAll(id)]) {
      const result=await run();
      const [row]=result.tasks;
      assert.equal(row.stage,'Ready',JSON.stringify(result));
      assert.equal(row.action,'reviewAndRetry');
      assert.equal(row.error,'ledger or connected service changed while stopped');
      assert.equal(row.snapshot,backup.id);
      assert.equal(result.confirmed,0);
      assert.equal(installs,0);
      assert.deepEqual(await host.backups(pool),[backup]);
      const state=await host.status(pool);
      assert.equal(state.state,'stopped');
      assert.equal(state.digest,images.source.wasmSha256);
      assert.equal((await f.govern('metadata')).changes,f.revision);
      const frozen=await host.custody(pool);
      assert.deepEqual(frozen.ledgers,original.ledgers);
      assert.deepEqual(frozen.delivery.activity,original.delivery.activity);
      assert.deepEqual(frozen.delivery.fills,original.delivery.fills);
      assert.equal(frozen.delivery.catalog.totals.saved,'2');
      assert.equal(original.delivery.catalog.totals.saved,'1');
      assert.equal((await connection.peer('activity_status')).count,2n);
      attempts.push([row.attempts,row.stage,result.confirmed]);
    }
    console.log('UPGRADE14_DRIFT '+JSON.stringify({registry:V5,from:images.source.wasmSha256,
      catalogImage:V2,pool,creation:String(t.creation),start:f.revision,end:(await f.govern('metadata')).changes,
      refused,attempts,installs,snapshots:(await host.backups(pool)).length,
      saved:[1,2],confirmed:2,imported:3,observed:9}));
  }
}
