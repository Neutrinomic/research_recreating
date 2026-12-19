// Genuine local failure boundaries. Each retry discards the coordinator and
// its clients. Only the reviewed plan, management evidence and journal survive.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pocket} from '../upgrades/pocket.mjs';
import {bytes, client} from '../registry/test/wallet.mjs';
import {coordinator} from './coordinator.mjs';
import {operator} from './operator.mjs';
import {fixture, settleHold} from './fixture.mjs';
import {releases,V5} from './images.mjs';
import {local,selection} from './local.mjs';
export {args} from './fixture.mjs';

const id='rehearsal';
async function rehearse(ctx, directory, images, f, scenario) {
  const {pic,canisterId,baseline}=ctx;
  const [a,b]=f.targets, first=a.id.toText(), second=b?.id.toText();
  const events=[];
  const base=()=>local(ctx,images,f);
  const management=base();
  const selected=selection(f,images.source);
  const unreachable = 'simulated missing response';
  let approval;
  const open=()=>{
    const real=base();
    const host={
      ...real,
      async record(pool, creation, revision) {
        events.push([pool,'registration',revision]);
        if (scenario!=='lost' || pool!==first) return real.record(pool,creation,revision);
        assert.equal(creation,String(a.creation));
        assert.equal(revision,f.revision);
        const wire=baseline.wire.record_pool_upgrade;
        const payload=wire.encodeRequest([a.creation,bytes(a.id),images.source.hash,images.destination.hash,revision]);
        // Discard the ticket. No awaitCall, ingress status poll or result decoding.
        await pic.client.submitCall({canisterId,sender:f.gov,method:wire.methodName,payload});
        await pic.tick(12);
        throw Error(unreachable);
      },
      async setMode(pool,mode) {
        events.push([pool,'mode',mode]);
        await real.setMode(pool,mode);
        if (pool===first && mode!==2) throw Error(unreachable);
      },
      async backup(pool) {
        const saved=await real.backup(pool);
        if (scenario==='stopped') {
          assert.equal((await real.status(pool)).state,'stopped');
          await a.ledgers[0].mint(a.id,1n);
        }
        return saved;
      },
      async install(pool) {
        events.push([pool,'install']);
        await real.install(pool);
        if (pool===second) throw Error(unreachable);
      },
      async remove(pool,backup) {
        events.push([pool,'remove',backup.id]);
        await real.remove(pool,backup);
        if (pool===first) throw Error(unreachable);
      },
    };
    return coordinator(directory,host,key=>key===id ? structuredClone(approval) : null);
  };
  const last = state => {
    assert.deepEqual(open().status(id),state);
    return state.tasks[0];
  };
  const actions=[];
  const expect = (result,...stages)=>{
    assert.deepEqual(result.tasks.map(t=>t.stage),stages,JSON.stringify(result));
    actions.push(stages);
    return last(result);
  };
  const latest = async ()=> (await f.govern('metadata')).changes;
  const task=id+'/'+first;
  const sameHashEdit = async ()=>{
    assert.equal(await f.govern('approve_hash',images.destination.hash),0);
    assert.equal(await latest(),f.revision+1);
  };
  const retry=()=>open().retry(id,task);
  const saved=await management.status(first);
  approval=await open().review(id,selected);
  if (scenario==='edit') {
    // At admission the selected target has to match the reviewed inventory.
    const expected=structuredClone(approval);
    approval.targets[0].initial.business='0'.repeat(64);
    await assert.rejects(open().admit(id),/stale/);
    assert.deepEqual(open().read(),[]);
    approval=expected;
  }
  await open().admit(id);
  if (scenario==='edit') {
    await sameHashEdit();
    for (const attempt of [()=>open().run(id),retry]) {
      const result=await attempt();
      const row=expect(result,'Admitted');
      assert.match(row.error,/registry/);
      assert.equal(result.confirmed,0);
    }
    assert.deepEqual(await management.status(first),saved);
    assert.deepEqual(await management.backups(first),[]);
    assert.deepEqual(events,[]);
  } else if (scenario==='stopped') {
    for (const attempt of [()=>open().run(id),retry]) {
      const row=expect(await attempt(),'Ready');
      assert.equal(row.error,'ledger changed while stopped');
      const status=await management.status(first);
      assert.equal(status.state,'stopped');
      assert.equal(status.digest,images.source.wasmSha256);
      assert.equal((await management.backups(first))[0].id,row.snapshot);
      assert.deepEqual(events,[[first,'mode',2]]);
      assert.equal(await latest(),f.revision);
    }
  } else if (scenario==='custody') {
    const row=expect(await open().run(id),'Restoring');
    assert.equal(row.possibleOpen,true);
    const warning=operator(directory).task(id,task);
    assert.ok(warning.possibleOpen);
    assert.match(warning.ownerMessage,/may already be open/);
    assert.equal(await management.mode(first),0);
    const [backup]=await management.backups(first);
    assert.equal(backup.id,row.snapshot);
    const [token]=a.ledgers;
    const before=await token.balance(a.id);
    // A real change on a separate local ledger, invisible in pool metadata.
    await token.mint(a.id,1n);
    assert.equal(await token.balance(a.id),before+1n);
    const count=events.length;
    const held=expect(await retry(),'Restoring');
    assert.equal(held.action,'verifyLiveState');
    assert.match(held.error,/vault differs/);
    assert.equal(events.length,count);
    assert.deepEqual(await management.backups(first),[backup]);
    assert.equal(await latest(),f.revision+1);
    const read=client(pic,a.id,images.destination.wire,a.trader);
    assert.deepEqual(await read('operation',a.hold.id),a.pending);
    assert.equal((await read('balances')).reserved1,100n);
  } else {
    const other=await management.status(second);
    const waiting=await open().run(id);
    const pending=expect(waiting,'Confirming','Admitted');
    assert.equal(pending.error,unreachable);
    assert.equal(waiting.waitingFor,task);
    const view=operator(directory).batch(id);
    assert.equal(view.unresolvedRevision,f.revision+1);
    assert.equal(view.retryAllEligible,false);
    assert.equal(view.tasks[1].blockedBy,task);
    assert.equal(view.tasks[1].action,'waitForRegistration');
    assert.ok(view.tasks[1].ownerMessage.includes(String(f.revision+1)));
    assert.equal(waiting.confirmed,0);
    assert.equal(await latest(),f.revision+1);
    assert.equal(await management.mode(first),2);
    assert.equal(await management.dispatchPaused(first,true),true);
    assert.equal((await management.backups(first))[0].id,pending.snapshot);
    assert.deepEqual(await open().run(id),waiting);
    assert.deepEqual(await management.status(second),other);
    await assert.rejects(open().retryAll(id),/pending/);
    const restored=expect(await retry(),'Restoring','Admitted');
    assert.equal(restored.possibleOpen,true);
    assert.equal(restored.revision,f.revision+1);
    assert.equal(await management.mode(first),0);
    assert.equal(await management.dispatchPaused(first,true),false);
    const next=await open().run(id);
    const interrupted=next.tasks[1];
    expect(next,'Restoring','Installing');
    assert.equal(interrupted.error,unreachable);
    assert.equal((await management.status(second)).state,'stopped');
    assert.equal((await management.backups(second))[0].id,interrupted.snapshot);
    const removed=expect(await open().retryAll(id),'Removing','Done');
    assert.equal(removed.error,unreachable);
    assert.deepEqual(await management.backups(first),[]);
    assert.deepEqual(await management.backups(second),[]);
    const done=await retry();
    expect(done,'Done','Done');
    assert.equal(done.confirmed,2);
    assert.deepEqual(await open().run(id),done);
    assert.deepEqual(events.filter(e=>e[1]==='registration'),
      [[first,'registration',f.revision],[second,'registration',f.revision+1]]);
    for (const t of f.targets) {
      const actions=events.filter(e=>e[0]===t.id.toText());
      assert.deepEqual(actions.map(e=>e[1]),['mode','install','registration','mode','remove']);
      assert.deepEqual(actions.filter(e=>e[1]==='mode').map(e=>e[2]),[2,t.mode]);
    }
    const paid=await settleHold(ctx,images,f);
    assert.equal(paid.output.gross-paid.output.fee,98n);
  }
  const state=open().status(id);
  const facts={scenario,start:f.revision,end:await latest(),confirmed:state.confirmed,
    actions,events,possibleOpen:state.tasks[0].possibleOpen};
  console.log('UPGRADE14_INTERRUPTION',JSON.stringify(facts));
  return 'Verified registered upgrade interruption '+scenario;
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const scenario=process.env.RANGESWAP_INTERRUPT;
  assert.ok(['edit','lost','custody','stopped'].includes(scenario));
  const images=await releases();
  const f=await fixture(ctx,images,{count:scenario==='lost'?2:1});
  const directory=mkdtempSync(join(tmpdir(),'upgrade14-interrupt-'));
  try { return await rehearse(ctx,directory,images,f,scenario); }
  finally { rmSync(directory,{recursive:true,force:true}); }
}
