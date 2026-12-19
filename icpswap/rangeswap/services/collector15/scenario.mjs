// J12, J19 and J21. Only V5 calls the pool as the receiver for updates.
// Local PocketIC impersonation is used solely for read-only owner comparisons.
import {Principal} from '@icp-sdk/core/principal';
import {Assert} from 'node:assert';
import {mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deadline,named,waitFor} from '../../test/rehearse.mjs';
import {args as enable} from '../../test/chunked.mjs';
import {bytes,client,install} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {capture} from '../protocol-claims/history.mjs';
import {createClaimReader} from '../protocol-claims/client.mjs';
import {setup,claimRound} from './target/client/fixture.mjs';
import {coordinator} from './target/client/coordinator.mjs';
import {selection} from './target/client/local.mjs';
import {observe} from './target/client/observe.mjs';
import {receiver,releases,V7,FEES} from './images.mjs';
import {maintenance,comparePublic,publicRows} from './maintenance.mjs';
import {payroll,collect} from './timer.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const here=dirname(fileURLToPath(import.meta.url));
const mode=process.env.COLLECTOR_CASE, out=resolve(process.env.COLLECTOR_OUT);
const json=data=>JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v,2)+'\n';
const hex=p=>Buffer.from(bytes(p)).toString('hex');
const bare=mode==='bare', drift=mode==='drift', booking=['booking','unknown'].includes(mode), dust=mode==='dust';
const transfer=mode==='transfer';
assert.ok(['bare','drift','booking','dust','transfer','credit','unknown'].includes(mode));
assert.ok(out.startsWith(here+'/target/') && realpathSync(out)===out);
export function args(ctx) { pocket(ctx); return enable(ctx); }

async function dispatch(m,paused) {
  const x=await m.fees('set_dispatch_paused',paused);
  assert.deepEqual([x.paused,x.pending_timer_callbacks,x.pending_call_callbacks],[paused,0,0n]);
  assert.equal((await m.fees('info')).paused,paused);
}

async function grant(m) {
  const target=named('collector/new holder');
  const owner=m.as(m.lp), id=(await owner('balances')).high+1n;
  const command={id,op:6,position:1n,other:bytes(target),order:0n,lower:0,upper:0,
    desired0:0n,desired1:0n,liquidity:[],minimum0:0n,minimum1:0n,limit:0,subaccount:[],
    expires:await deadline(m.pic),fee0:m.tokens[0].fee,fee1:m.tokens[1].fee};
  assert.equal(await owner('liquidity',command),0);
  assert.equal((await waitFor(m.pic,owner,id)).decision,7);
  await m.pic.tick(12);
  assert.deepEqual((await owner('position',1n)).owner,bytes(target));
  assert.equal((await m.as(target)('balances')).high,0n);
  return target;
}

// The new LP has no previous operations. Their first genuine request is a
// full exit using the old Wire client after registration and receiver payout.
async function close(m) {
  const {tokens,id,lp,newHolder,pic}=m;
  const old=m.as(lp), owner=m.as(newHolder), current=m.as(newHolder,m.images.destination.wire);
  const position=await owner('position',1n);
  assert.deepEqual([position.owner,position.income0,position.income1],[bytes(newHolder),0n,0n]);
  const command={id:1n,op:4,position:1n,other:bytes(Principal.anonymous()),order:0n,lower:0,upper:0,
    desired0:0n,desired1:0n,liquidity:position.liquidity,minimum0:position.principal0,
    minimum1:position.principal1,limit:0,subaccount:[],expires:await deadline(pic),
    fee0:tokens[0].fee,fee1:tokens[1].fee};
  const prior=await old('balances'), before=await owner('metadata');
  const read=async()=>Promise.all(tokens.map(async t=>({
    vault:await t.balance(id),former:await t.balance(lp),holder:await t.balance(newHolder),
    receiver:await t.balance(m.receiver),tip:(await t.admin.icrc3_get_blocks([])).log_length})));
  const start=await read();
  const refused=await old('liquidity',{...command,id:prior.high+1n});
  assert.equal(refused,6);
  assert.deepEqual([await old('balances'),await owner('metadata'),await current('position',1n)],
    [prior,before,position]);
  assert.equal((await current('balances')).high,0n);
  assert.equal(await owner('liquidity',command),0);
  const payment=await waitFor(pic,owner,1n);
  await pic.tick(12);
  assert.equal(await current('liquidity',command),0);
  await pic.tick(12);
  assert.deepEqual(await current('operation',1n),payment);
  assert.deepEqual(await owner('positions',bytes(newHolder),0n,32),[]);
  assert.equal((await current('balances')).high,1n);
  const end=await read(), after=await current('metadata');
  const legs=[payment.output,payment.refund].map((leg,i)=>{
    const gross=position['principal'+i], fee=tokens[i].fee, block=start[i].tip;
    assert.ok(gross>fee);
    assert.deepEqual([start[i].holder,leg.gross,leg.fee,leg.state,leg.block],[0n,gross,fee,4,{some:block}]);
    assert.deepEqual(end[i],{...start[i],tip:block+1n,holder:gross-fee,vault:start[i].vault-gross});
    assert.equal(after['inventory'+i],before['inventory'+i]-gross);
    return {gross,fee,net:gross-fee,block};
  });
  return {refused,request:payment.id,legs,start,end};
}

function readPublic(m) {
  const {wire}=m.images.destination;
  return createClaimReader({pool:bytes(m.id),creation:m.creation,ledger0:m.entry.ledger0,
    ledger1:m.entry.ledger1,wire,query:m.as(m.trigger,wire)});
}
async function cross(m) {
  const terms=await m.admin('pool_terms'), meta=await m.admin('metadata');
  await comparePublic(readPublic(m),m.rounds,m.receiver,
    [meta.inventory0,meta.inventory1,terms.protocol0,terms.protocol1]);
}

async function upgrade(ctx,m,fixture,service,report) {
  const directory=join(out,'journal');
  mkdirSync(directory,{mode:0o700});
  const base=maintenance(ctx,m.images,fixture,service);
  const approvals=new Map(), sample=report.views=[];
  const id=m.id.toText(), creation=String(m.creation);
  let installed=0,registered=0;
  const seen=new Set();
  const host={...base,
    async observe(pool,successor,initial) {
      const row=await base.observe(pool,successor,initial);
      const {accounts,health}=row.business;
      const receiver=accounts.find(a=>a.owner===hex(m.receiver));
      const holders=accounts.filter(a=>a.rows.length>0).length;
      assert.deepEqual([health.users,holders,health.admissions,receiver.balances.high],
        [bare?1:transfer?4:3,bare?0:booking?3:2,bare?0:dust?7:10+Number(transfer||booking),booking?'1':'0']);
      assert.equal(receiver.rows.length,Number(booking));
      if(transfer) {
        const owner=accounts.find(a=>a.owner===hex(m.newHolder));
        assert.equal(owner.rows.length,0);
        assert.equal(row.business.lp.positions[0].owner,owner.owner);
      }
      const version=successor?15:14;
      if(installed && !registered) seen.add(version);
      sample.push({version,installed,registered,mode:row.mode,paused:row.paused,
        records:row.records,users:health.users,holders,admissions:health.admissions,receiver:receiver.balances});
      return row;
    },
    async install(pool) {
      assert.equal(++installed,1);
      await base.install(pool);
    },
    async record(...args) {
      assert.deepEqual([...seen].sort(),[14,15]);
      assert.equal(++registered,1);
      return base.record(...args);
    },
    async backup(pool) {
      const snap=await base.backup(pool);
      if(drift) {
        // The V5 controller reasserts the hold. Even an unchanged policy
        // does not restore the canister version reviewed for this batch.
        await dispatch(m,true);
      }
      return snap;
    }
  };
  const open=()=>coordinator(directory,host,key=>approvals.get(key));
  const select=image=>selection(fixture,image);
  const run=async (id,image)=>{
    const plan=await open().review(id,select(image));
    approvals.set(id,structuredClone(plan));
    await open().admit(id);
    const status=await open().run(id);
    assert.deepEqual(await open().run(id),status);
    assert.deepEqual(open().status(id),status);
    return status;
  };
  await assert.rejects(open().review('unheld',select(m.images.source)),/pause the configured/);
  await dispatch(m,true);
  const missing={...fixture,targets:[{...fixture.targets[0],
    owners:fixture.targets[0].owners.filter(p=>p.toText()!==m.receiver.toText())}]};
  await assert.rejects(maintenance(ctx,m.images,missing,service).observe(id,false,true),/missing bound receiver/);
  if(transfer) {
    const t=fixture.targets[0];
    const replaced={...t,owners:t.owners.map(p=>p===m.newHolder?named('unassigned observer'):p)};
    const partial=maintenance(ctx,m.images,{...fixture,targets:[replaced]},service);
    await assert.rejects(partial.observe(id,false,true),/missing position recipient/);
  }
  const fresh=await run('receiver',m.images.source);
  const [task]=fresh.tasks;
  const managed=await host.status(id);
  const active=await host.registry(id,creation);
  report.upgrade={installed,registered,revision:active.revision,stage:task.stage,confirmed:fresh.confirmed,
    error:task.error,state:managed.state,digest:managed.digest,snapshots:(await host.backups(id)).length};
  console.log('Registered maintenance',json(report.upgrade));
  if(drift) {
    assert.equal(task.stage,'Ready');
    assert.match(task.error,/changed while stopped/);
    assert.deepEqual([installed,registered,managed.state,managed.digest,active.member.hash,
      active.revision,report.upgrade.snapshots],[0,0,'stopped',m.images.source.wasmSha256,
      m.images.source.wasmSha256,m.revision,1]);
    return;
  }
  assert.deepEqual([task.stage,task.error,task.revision,fresh.confirmed,managed.state,managed.digest,
    active.member.hash,active.revision,report.upgrade.snapshots],
    ['Done',null,m.revision+1,1,'running',m.images.destination.wasmSha256,
      m.images.destination.wasmSha256,m.revision+1,0]);
  assert.deepEqual(await host.profile(id,creation),{pool:id,creation,digest:managed.digest,version:managed.version});
  assert.equal(await host.mode(id),0);
  assert.equal(await host.dispatchPaused(id,true),false);
  report.upgrade.repeat=(await run('already',m.images.destination)).tasks[0].stage;
  assert.equal(report.upgrade.repeat,'Skipped');
  assert.deepEqual(await host.status(id),managed);
  assert.equal((await m.fees('info')).paused,true);
  await cross(m);
}

export async function seed(ctx) {
  const {pic,sender}=ctx;
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V7);
  const images=await releases(), service=await receiver();
  const self=await install(ctx,service.wasm,service.arg);
  const m=await setup(ctx,images,V7,self,bare);
  const {tokens:[a,b],registry,gov,id,creation,entry}=m;
  const fees=m.fees=client(pic,self,service.wire,sender);
  assert.equal(await fees('configure',bytes(b.id),bytes(a.id),bytes(gov)),true);
  assert.equal(await fees('bind_registry',bytes(registry)),true);
  const report={mode,registry:V7,fees:FEES,source:images.source.wasmSha256,destination:images.destination.wasmSha256,
    pool:id.toText(),receiver:self.toText(),creation,charges:[a.fee,b.fee],cuts:[],wakes:[],checkpoints:[]};
  m.report=report;
  m.cross=()=>cross(m);
  const cut=async (name,image)=>{
    const receipt=await capture(m,image.wire,image.hash,join(out,name));
    report.cuts.push({name,...receipt});
  };
  const owners=[m.lp,m.trader,self,m.trigger];
  if(!bare) {
    if(dust) {
      const row=await claimRound(m,{sides:[0],input0:a.fee*2000n});
      assert.deepEqual([row.amount0,row.amount1],[a.fee,0n]);
    } else {
      for(const sides of [[0,1],[0]]) await claimRound(m,{sides});
      assert.deepEqual(m.rounds.map(r=>[r.amount0,r.amount1]),[[11n,10n],[11n,0n]]);
    }
  }
  if(transfer) owners.push(m.newHolder=await grant(m));
  const target={id,entry,creation,receiver:self,ledgers:[a,b],owners,roles:[],claims:m.rounds};
  const fixture={gov,targets:[target]};
  const start=await payroll(m);
  await start.check('credit');
  if(booking) await start.submitFirst(mode==='unknown'?async (payment)=>{
    const {amount,fee,pool_id,block}=payment;
    const owner=m.as(self);
    const pending=async()=>{
      const op=await owner('operation',pool_id);
      assert.deepEqual([op.settled,op.output.state,op.output.block,op.output.gross,op.output.fee],
        [false,3,null,amount,fee]);
      assert.deepEqual(await owner('balances'),{high:pool_id,available0:0n,reserved0:amount,available1:10n,reserved1:0n});
      assert.equal((await fees('status')).completed,0n);
      assert.equal((await a.admin.icrc3_get_blocks([])).log_length,block+1n);
      assert.equal(await a.balance(self),amount-fee);
    };
    await pending();
    await cut('uncertain',images.source);
    await dispatch(m,true);
    const host=maintenance(ctx,images,fixture,service);
    await assert.rejects(host.observe(id.toText(),false,true),/resolve the pending withdrawal/);
    assert.deepEqual(await host.backups(id.toText()),[]);
    assert.equal(await host.mode(id.toText()),0);
    await dispatch(m,false);
    const receipts=[];
    for(const [command,request,hint,expected] of [
      [2n,pool_id,block,false],[1n,pool_id+1n,block,false],[1n,pool_id,block-1n,false],
      [1n,pool_id,block,true],[1n,pool_id,block,false]]) {
      if(!receipts.includes(true)) await pending();
      const resolved=await fees('confirm_pool',command,request,hint);
      assert.equal(resolved,expected);
      receipts.push(resolved);
    }
    await pic.tick(12);
    const settled=await owner('operation',pool_id);
    assert.deepEqual([settled.settled,settled.output.state,settled.output.block],[true,4,{some:block}]);
    report.recovery={...payment,receipts};
  }:undefined);
  await cut('before',images.source);
  await upgrade(ctx,m,fixture,service,report);
  if(!drift) {
    await cut('after',images.destination);
    await start.check('retained');
    assert.equal(await m.as(m.trigger)('collect_protocol'),false);
    await dispatch(m,false);
    await collect(m,start,{booking,bare,dust});
    if(transfer) report.exit=await close(m);
    await cross(m);
    // Reconcile all retained receipts and both independent ICRC ledgers,
    // including the transfers after reopening through the primary holder.
    const view=await observe({pic,wire:images.destination.wire,pool:id,gov,
      ledgers:target.ledgers,owners,roles:[]});
    const {users,admissions,pending_operations}=view.business.health;
    const owner=view.business.accounts.find(a=>a.owner===hex(self));
    report.end={users,admissions,pending_operations,balances:owner.balances,
      withdrawals:owner.rows.map(({transaction,operation})=>({transaction,status:operation.status}))};
    assert.deepEqual([users,admissions,pending_operations,owner.balances.high],
      [bare?1:transfer?4:3,bare?0:12+2*Number(transfer),0,bare?'0':'2']);
    assert.equal(owner.rows.length,bare?0:2);
    await cut('paid',images.destination);
  }
  report.claims=publicRows(m.rounds);
  report.commands=await fees('logs',0n,32);
  writeFileSync(join(out,'result.json'),json(report),{flag:'wx',mode:0o600});
  return 'Verified V7 registered receiver maintenance and custody on local PocketIC ('+mode+').';
}
