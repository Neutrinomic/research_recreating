// A foreign ledger can change while the paired pool is stopped. Even a
// restored fee and an unchanged block height cannot erase that change.
import {Assert} from 'node:assert';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pocket} from '../upgrades/pocket.mjs';
import {coordinator} from './coordinator.mjs';
import {operator} from './operator.mjs';
import {local,selection} from './local.mjs';
import {releases,V5} from './images.mjs';
import {bindReturns} from './return-pin.mjs';
import {prepareReturns} from './return-scene.mjs';
export {args} from './fixture.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const id='return-change';

export async function seed(ctx) {
  const images=await releases();
  const {t,f,tokens,foreign,entries,host}=await prepareReturns(ctx,images);
  const management=pocket(ctx);
  const pool=t.id.toText(), ledger=foreign.id.toText();
  const position=await host.observe(pool,false,true);
  const custody=await host.custody(pool);
  assert.deepEqual(position.custody,custody);
  assert.equal(position.business.recovery.rows.filter(r=>r.status.state===2).length,3);
  assert.deepEqual(position.business.recovery.proofs.map(row=>row.block),['4',null,'11',null,'2','3']);
  const copied=s=>local(ctx,images,{...f,targets:[s]}).observe(pool,false,true);
  await assert.rejects(copied({...t}),/empty recovery lanes/);
  await assert.rejects(copied({...t,returns:t.returns}),/missing trusted return enrollment/);
  await assert.rejects(bindReturns(ctx,images,f,t,foreign,entries),/fresh return rehearsal/);
  // The host retains private copies of the enrolled terms.
  const fee=entries[0].status.fee;
  entries[0].status.fee=fee+1n;
  try { assert.deepEqual(await host.observe(pool,false,true),position); }
  finally { entries[0].status.fee=fee; }
  const heights=()=>Promise.all(tokens.map(async l=>(await l.admin.icrc3_get_blocks([])).log_length));
  const baseline=await heights();
  const before=await management.status(ledger);
  const directory=mkdtempSync(join(tmpdir(),'rangeswap-change-'));
  let approval, backup, installs=0;
  try {
    const open=()=>coordinator(directory,{
      ...local(ctx,images,f),
      async backup(target) {
        assert.equal(target,pool);
        assert.equal(backup,undefined);
        backup=await host.backup(target);
        assert.equal((await host.status(pool)).state,'stopped');
        for(const price of [5n,4n]) {
          await foreign.admin.set_fee(price);
          assert.equal(await foreign.admin.icrc1_fee(),price);
        }
        return backup;
      },
      async install(){ installs++; throw Error('unexpected installation'); },
    },key=>key===id?approval:null);
    approval=await open().review(id,selection(f,images.source));
    const admission=await open().admit(id);
    assert.equal(admission.tasks[0].stage,'Admitted');
    const attempts=[];
    for(const run of [()=>open().run(id),()=>open().retryAll(id)]) {
      const result=await run();
      const [row]=result.tasks;
      assert.equal(row.stage,'Ready',JSON.stringify(result));
      assert.equal(row.error,'return ledger version changed');
      assert.equal(row.snapshot,backup.id);
      assert.equal(result.confirmed,0);
      assert.equal(installs,0);
      assert.deepEqual(await host.backups(pool),[backup]);
      const state=await host.status(pool);
      assert.equal(state.state,'stopped');
      assert.equal(state.digest,images.source.wasmSha256);
      assert.equal((await f.govern('metadata')).changes,f.revision);
      const current=await management.status(ledger);
      assert.deepEqual(current,{...before,version:String(BigInt(before.version)+2n)});
      assert.deepEqual(await heights(),baseline);
      assert.equal(await foreign.balance(t.id),2996n);
      const guidance=operator(directory).task(id,row.id);
      assert.match(guidance.guidance,/foreign ledger/);
      assert.match(guidance.ownerMessage,/original request/);
      assert.doesNotMatch(guidance.ownerMessage,/ledger version|snapshot|return-change/);
      attempts.push([row.attempts,row.stage,result.confirmed]);
    }
    console.log('UPGRADE14_RETURN_DRIFT '+JSON.stringify({registry:V5,from:images.source.wasmSha256,
      pool,ledger,creation:String(t.creation),start:f.revision,end:(await f.govern('metadata')).changes,
      attempts,installs,snapshots:(await host.backups(pool)).length,
      fees:[4,5,4],heights:baseline.map(String),changes:2,unknown:3}));
  } finally { rmSync(directory,{recursive:true,force:true}); }
  return 'The stopped snapshot survived a fee change and reversal on the foreign ledger.';
}
