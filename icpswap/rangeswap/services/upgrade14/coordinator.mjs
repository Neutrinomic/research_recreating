// Local, single-writer rehearsal. No signing, background worker, rollback or deletion of pools.
import assert from 'node:assert/strict';
import {digest, journal, overview, PersistenceFailure, terminal} from './journal.mjs';
import {natural, review, summarize, unchanged, verify} from './plan.mjs';

function entry(task, stage, error) {
  task.stage = stage;
  task.failed = error !== undefined;
  const event = {number:task.events.length+1, attempt:task.attempts, stage};
  if (task.failed) event.error = String(error).split('\n',1)[0].slice(0,200);
  task.events.push(event);
}
function change(from, to, mode, paused) {
  assert.equal(to.business,from.business,'business state changed');
  assert.equal(to.custody,from.custody,'ledger or connected service state changed');
  if (from.mode === mode) {
    assert.deepEqual(to,{...from,paused},'unexpected change without a mode transition');
    return;
  }
  assert.equal(to.mode,mode);
  assert.equal(to.paused,paused);
  assert.equal(to.modes,from.modes+1);
  assert.equal(BigInt(to.epoch),BigInt(from.epoch)+1n);
  assert.equal(BigInt(to.records),BigInt(from.records)+1n);
  assert.equal(to.lastTag,'mode');
  assert.equal(to.parentTip,from.tip,'broken Rechain link');
  assert.notEqual(to.tip,from.tip);
}
function snapshot(row) {
  assert.match(row.id,/^(?:[0-9a-f]{2})+$/);
  natural(row.taken);
  natural(row.size);
  assert.notEqual(row.size,'0');
  return structuredClone(row);
}
const empty = {incoming:'0',outgoing:'0',workflow:0,logical:0,physical:0};
async function drain(host, pool, successor) {
  for (let i=0;i<4;i++) {
    const row = await host.work(pool,successor);
    if (Object.entries(empty).every(([k,v])=>row[k]===v)) {
      assert.deepEqual(row,empty);
      return;
    }
    if (i<3) await host.wait();
  }
  throw Error('drain incomplete');
}

export function coordinator(directory, host, approval) {
  const store = journal(directory);
  const find = (all,id) => {
    const batch = all.find(b=>b.plan.id===id);
    assert.ok(batch,'unknown batch');
    return batch;
  };
  const authorized = batch => {
    unchanged(host,batch.plan.package);
    assert.equal(digest(approval(batch.plan.id)),batch.commitment,'approval changed or missing');
  };
  const admit = id => store.exclusive(async (all,save) => {
    assert.ok(!all.some(b=>b.plan.id===id),'batch ID already used');
    assert.ok(all.every(b=>b.tasks.every(terminal)),'another batch is unresolved');
    const proposed = structuredClone(approval(id));
    assert.equal(proposed?.id,id,'missing approval');
    const items = proposed.targets.map(({pool,creation,version,digest})=>({pool,creation,version,digest}));
    const plan = await review(host,id,items);
    assert.deepEqual(plan,proposed,'approved plan is stale');
    const tasks = plan.targets.map(({id})=>{
      const task={id,events:[],attempts:0};
      entry(task,'Admitted');
      return task;
    });
    const batch = {plan,commitment:digest(plan),tasks};
    authorized(batch);
    all.push(batch);
    save();
    return overview(batch);
  });

  async function step(batch, i, save) {
    const {plan,tasks}=batch;
    const target=plan.targets[i], task=tasks[i];
    const {pool,creation,initial,digest:old}=target;
    const next=plan.package.destination.digest;
    const revision=()=>plan.revision+tasks.filter(t=>t.confirmed!==undefined).length;
    const guard=()=>authorized(batch);
    const move=stage=>{ entry(task,stage); save(); };
    const check=async (installed=old, pinned=old, state='running', at=revision())=>{
      const version=await verify(host,plan.package,target,at,installed,pinned,state);
      guard();
      return version;
    };
    const observe=async successor=>summarize(await host.observe(pool,successor));
    const backups=async present=>{
      assert.deepEqual(await host.backups(pool),present ? [task.backup] : [],'snapshot set changed');
    };
    const stopped=async present=>{
      const external=await host.custody(pool);
      assert.equal(digest(external),task.frozen.custody,external.delivery
        ? 'ledger or connected service changed while stopped' : 'ledger changed while stopped');
      await backups(present);
      await check(old,old,'stopped');
    };
    // Only the SDK pause response reports physical timer and call callbacks.
    // A resumed attempt must sample them again, even if dispatch stayed paused.
    // Reasserting the same hold is idempotent and always requires fresh authority.
    let idle, samples=0;
    const callbacks=async successor=>{
      assert.equal(await host.dispatchPaused(pool,successor),true,'dispatch pause unconfirmed');
      while (idle!==true) {
        assert.ok(samples<4,'SDK callbacks have not drained');
        if (samples++) await host.wait();
        if (successor) await backups(true);
        await check(successor?next:old,old);
        idle=await host.pause(pool,true);
      }
    };
    const frozen=async (pinned,at)=>{
      await drain(host,pool,true);
      assert.deepEqual(await observe(false),task.frozen,'old client view changed');
      assert.deepEqual(await observe(true),task.frozen,'successor view changed');
      await backups(true);
      await check(next,pinned,'running',at);
    };
    const opened=async ()=>{
      const current=await observe(true);
      change(task.frozen,current,initial.mode,false);
      assert.equal(current.access,initial.access,'permission change');
      if (task.opened) assert.deepEqual(current,task.opened,'state changed after reopening');
      return current;
    };
    guard();
    while (!terminal(task)) {
      switch (task.stage) {
        case 'Admitted': {
          if (!initial) {
            assert.ok(target.version>=14);
            assert.equal(await check(),target.management);
            move('Skipped');
            break;
          }
          assert.deepEqual(await observe(false),initial,'approved inventory changed');
          await backups(false);
          assert.equal(await check(),target.management,'pool changed after admission');
          move('Fencing');
          if (initial.mode!==2) {
            guard();
            await host.setMode(pool,2);
          }
          break;
        }
        case 'Fencing': {
          assert.equal(await host.mode(pool),2,'fence unconfirmed');
          assert.equal(await host.dispatchPaused(pool,false),false,'unexpected dispatch hold');
          await check();
          move('Pausing');
          samples=1;
          guard();
          idle=await host.pause(pool,true);
          break;
        }
        case 'Pausing': {
          await callbacks(false);
          await drain(host,pool,false);
          const current=await observe(false);
          change(initial,current,2,true);
          await backups(false);
          await check();
          task.frozen=current;
          move('Stopping');
          guard();
          await host.stop(pool);
          break;
        }
        case 'Stopping': {
          await stopped(false);
          move('TakingSnapshot');
          guard();
          task.backup=snapshot(await host.backup(pool));
          move('Ready');
          break;
        }
        case 'TakingSnapshot':
          throw Error('snapshot reply missing, inspect the stopped pool');
        case 'Ready': {
          await stopped(true);
          move('Installing');
          guard();
          await host.install(pool);
          break;
        }
        case 'Installing': {
          await backups(true);
          await check(next,old,'stopped');
          move('Starting');
          guard();
          await host.start(pool);
          break;
        }
        case 'Starting': {
          assert.equal(await host.mode(pool),2,'upgraded pool is not fenced');
          const paused=await host.dispatchPaused(pool,true);
          assert.equal(typeof paused,'boolean');
          await backups(true);
          await check(next,old);
          move('Verifying');
          idle=undefined;
          samples=Number(!paused);
          if (!paused) {
            guard();
            idle=await host.pause(pool,true);
          }
          break;
        }
        case 'Verifying': {
          await callbacks(true);
          await frozen(old,revision());
          task.sentAt=revision();
          move('Confirming');
          guard();
          assert.equal(await host.record(pool,creation,task.sentAt),0,'registration not acknowledged');
          break;
        }
        case 'Confirming': {
          assert.equal(task.sentAt,revision());
          await frozen(next,task.sentAt+1);
          task.confirmed=task.sentAt+1;
          move('Opening');
          break;
        }
        case 'Opening': {
          await frozen(next,revision());
          move('Unpausing');
          guard();
          await host.pause(pool,false);
          break;
        }
        case 'Unpausing': {
          // A wake after resuming dispatch can advance the canister version.
          // Revalidate the live profile first and bracket the entire inventory.
          const version=await check(next,next);
          assert.deepEqual(await observe(true),{...task.frozen,paused:false},'dispatch restoration unconfirmed');
          await backups(true);
          assert.equal(await check(next,next),version,'pool changed after dispatch restoration');
          move('Restoring');
          if (initial.mode!==2) {
            guard();
            await host.setMode(pool,initial.mode);
          }
          break;
        }
        case 'Restoring': {
          const version=await check(next,next);
          const current=await opened();
          await backups(true);
          assert.equal(await check(next,next),version,'pool changed after mode restoration');
          task.opened=current;
          move('Cleanup');
          break;
        }
        case 'Cleanup': {
          await opened();
          await backups(true);
          await check(next,next);
          move('Removing');
          guard();
          await host.remove(pool,structuredClone(task.backup));
          break;
        }
        case 'Removing': {
          await backups(false);
          await opened();
          await check(next,next);
          move('Done');
          break;
        }
        default: throw Error('unknown journal stage');
      }
    }
  }

  const drive = (id,kind,which) => store.exclusive(async (all,save)=>{
    const batch=find(all,id), {tasks}=batch;
    const held=tasks.find(t=>t.stage==='Confirming');
    if (kind==='one') {
      const t=tasks.find(t=>t.id===which);
      assert.ok(t?.failed && !terminal(t),'no such failed task');
      assert.ok(!held || held===t,'registration pending');
    }
    if (kind==='failed') {
      assert.ok(tasks.every(t=>terminal(t)||t.failed),'finish pending tasks first');
    }
    const indices=tasks.map((_,i)=>i);
    if (held) indices.sort((a,b)=>Number(tasks[b]===held)-Number(tasks[a]===held));
    for (const i of indices) {
      const task=tasks[i];
      if (terminal(task)) continue;
      if (kind==='run' && task.failed) {
        if (task===held) break;
        continue;
      }
      if (kind==='one' && task.id!==which) continue;
      task.attempts++;
      entry(task,task.stage);
      save();
      try {
        await step(batch,i,save);
      } catch (error) {
        if (error instanceof PersistenceFailure) throw error;
        entry(task,task.stage,error?.message ?? String(error));
        save();
        if (task.stage==='Confirming') break;
      }
    }
    return overview(batch);
  });
  return Object.freeze({
    review:(id,items)=>review(host,id,items), admit,
    run:id=>drive(id,'run'), retry:(id,task)=>drive(id,'one',task),
    retryAll:id=>drive(id,'failed'), read:store.read, status:id=>overview(find(store.read(),id)),
  });
}
