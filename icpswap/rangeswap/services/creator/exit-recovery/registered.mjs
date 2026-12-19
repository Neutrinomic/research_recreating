// Public Wire, real archived ICRC-3 pages and a fresh, disposable PocketIC.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exitClient} from '../exit12/client.mjs';
import {beforePayment,beforeEvidence} from './controls.mjs';
import {changeFee} from './drift.mjs';
import {setup,preview} from './fixture.mjs';
import {exitJournal} from './journal.mjs';
import {exitRecovery} from './recovery.mjs';
export {args} from './fixture.mjs';

const checkpoint = async file => JSON.parse(await readFile(file,'utf8'));
const traffic = () => ({tips:0,pages:0,archives:0});
function sessions(f,dir) {
  const {options,registry,reader,rootKey,sequence,creator,wire} = f;
  const {owner,manager} = options;
  const db = {file:join(dir,'journal.db'),owner,manager,registry,rootKey,registryWire:wire};
  let blockRead = false;
  let active,counts = traffic(),create = true;
  const counted = {
    tip:async id=>{++counts.tips;return reader.tip(id);},
    blocks:async (peer,range)=>{
      if (peer.toText() === manager.toText()) ++counts.pages;
      else ++counts.archives;
      return reader.blocks(peer,range);
    },
  };
  function sample() {
    const result = counts;
    counts = traffic();
    return result;
  }
  function connect() {
    close();
    const journal = exitJournal({...db,create});
    create = false;
    const config = {...options,journal,reader:counted,rootKey,sequence,file:join(dir,'checkpoint'),pageSize:4,
      registryCall(peer,who) {
        assert.deepEqual([peer.toText(),who.toText()],[registry.toText(),owner.toText()]);
        return (method,...args) => {
          assert.equal(wire[method].mode,'query');
          if (blockRead && method==='exit_receipt') {
            blockRead = false;
            throw Error('Receipt temporarily unreadable');
          }
          return creator(method,...args);
        };
      },
    };
    active = {journal,config,wallet:exitRecovery(config)};
    return active;
  }
  function close() {
    if (active) {
      active.wallet.invalidate();
      active.journal.close();
      active = undefined;
    }
  }
  return {connect,close,sample,dropRead:()=>{blockRead=true;}};
}

async function exercise(f,app) {
  const {sequence,registry,wire,pic,rootKey,creator,stranger,options:{owner,now}} = f;
  const shared = sequence === 17;
  const first = app.connect();
  const status = await first.wallet.inspect();
  assert.deepEqual([status.gross,status.sequence,status.ordinaryRemaining,status.status,status.high],
    [12n,sequence,0,'reviewable',(1n<<64n)-1n]);
  const start = await first.wallet.start();
  assert.equal(start.index,'4');
  assert.equal((await first.wallet.review()).action,'missing');
  const expires = await now()+200_000_000_000n;
  await beforePayment(first.config,expires);
  const plan = await first.wallet.reviewWithdrawal(expires);
  assert.deepEqual([plan.action,plan.lane,plan.gross,plan.fee,plan.net,plan.quota.shared],
    ['withdraw',f.pins.route,12n,3n,9n,5600]);
  assert.equal(Boolean(plan.warning),shared);
  let approvals = 0, updates = 0, submitted;
  const signer = {rootKey,getPrincipal:async()=>owner,async update(canisterId,{methodName,arg}) {
    assert.equal(++updates,approvals);
    assert.equal(canisterId.toText(),registry.toText());
    if (updates === 1) {
      assert.equal(methodName,'withdraw_exit');
      assert.deepEqual([...arg],plan.arg);
      assert.deepEqual(first.journal.intent(sequence).arg,plan.arg);
      submitted = await f.submit(arg);
      if (shared) app.dropRead();
      throw Error('Drop the withdrawal reply after physical delivery');
    }
    assert.equal(updates,2);
    assert.equal(methodName,'reconcile_exit');
    assert.deepEqual(wire.reconcile_exit.decodeRequest(arg),[sequence,{some:5n}]);
    const reply = await pic.updateCall({canisterId,sender:owner,method:methodName,arg});
    if (shared) throw Error('Drop a successful evidence reply');
    return {reply:new Uint8Array(reply)};
  }};
  const approve = async copy=>{
    assert.equal(approvals,updates);
    await preview(f,copy);
    ++approvals;
    return true;
  };
  const immediate = await first.wallet.confirm(plan,signer,approve);
  assert.equal(immediate.status,shared?'uncertain':'pending');
  assert.equal(immediate.sequence,sequence);
  const pending = await exitClient(first.config).resume(sequence);
  assert.ok(submitted,'Withdrawal must have reached the registry');
  assert.deepEqual([pending.status,pending.block,pending.gross,pending.net],['pending',null,12n,9n]);
  assert.equal((await first.wallet.inspect()).pending,1);
  await assert.rejects(first.wallet.confirm(plan,signer,approve),/current exit review/);
  const original = first.journal.intent(sequence);
  app.close();
  const archived = await f.archive();
  assert.equal((await stranger('exit_receipt',sequence)).code,8);
  assert.equal(await stranger('reconcile_exit',sequence,{some:5n}),false);
  assert.equal(await creator('reconcile_exit',sequence,{some:4n}),false);
  assert.deepEqual(await creator('exit_receipt',sequence),submitted);
  const second = app.connect();
  assert.deepEqual(second.journal.intent(sequence),original);
  const payPeer = shared ? await changeFee(f,second.config.file) : null;
  await beforeEvidence(second.config);
  assert.deepEqual(await creator('exit_receipt',sequence),submitted);
  await f.audit();
  app.sample();
  const review = await second.wallet.review();
  assert.deepEqual([review.action,review.saved,review.block,review.receipt],['reconcile',true,5n,pending]);
  const cold = app.sample();
  assert.deepEqual(cold,{tips:1,pages:2,archives:2});
  const saved = await checkpoint(second.config.file);
  assert.deepEqual([saved.tip.index,saved.hints],['10',['5']]);
  const third = app.connect();
  const again = await third.wallet.review();
  const resumedReads = app.sample();
  assert.deepEqual(resumedReads,{tips:1,pages:0,archives:0});
  assert.deepEqual(again,review);
  const completed = await third.wallet.confirm(again,signer,approve);
  assert.deepEqual([completed.accepted,completed.status,completed.block,completed.reply],
    [true,'paid',5n,shared?null:true]);
  assert.deepEqual(app.sample(),{tips:1,pages:0,archives:0});
  assert.deepEqual([updates,approvals],[2,2]);
  assert.equal(await creator('reconcile_exit',sequence,{some:5n}),false);
  await assert.rejects(third.wallet.confirm(again,signer,approve),/current exit review/);
  const fourth = app.connect();
  const paid = await fourth.wallet.review();
  assert.deepEqual([paid.action,paid.receipt.block,paid.block,paid.method,paid.evidenceRevision],
    ['paid',5n,5n,null,1]);
  assert.deepEqual(fourth.journal.intent(sequence),original);
  assert.equal((await fourth.wallet.inspect()).pending,0);
  assert.deepEqual(app.sample(),traffic());
  const balances = await f.audit();
  const peer = payPeer ? await payPeer() : null;
  return {...f.pins,...archived,...balances,peer,sequence,ordinaryRefusals:4,
    protectedRefusals:sequence-1,returned:12n,repriced:17n,gross:pending.gross,fee:pending.fee,
    net:pending.net,cold,resumedReads,checkpoints:[Number(start.index),Number(saved.tip.index)],
    immediate:immediate.status,updates,approvals,reply:completed.reply};
}

export async function seed(ctx) {
  const f = await setup(ctx,process.env.RANGESWAP_EXIT_ROUTE);
  const dir = await mkdtemp(join(tmpdir(),'creator-exit-'));
  const app = sessions(f,dir);
  try {
    assert.equal((await stat(dir)).mode & 0o777,0o700);
    const result = await exercise(f,app);
    console.log('CREATOR_EXIT '+JSON.stringify(result,(_,v)=>typeof v==='bigint'?String(v):v));
  } finally {
    app.close();
    await rm(dir,{recursive:true,force:true});
  }
}
