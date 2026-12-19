// Local J15 and J16. Select the registry movement whose bounded reply is
// lost during real archive creation. The claim is never resubmitted.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,deadline} from '../../../test/rehearse.mjs';
import {creatorClient} from '../pricing/client.mjs';
import {creatorJournal} from './journal.mjs';
import {creatorRecovery} from './recovery.mjs';
import {checkRecovery} from './controls.mjs';
import {setup,preview} from './fixture.mjs';
export {args} from './fixture.mjs';

const raw = name => Principal.fromText(name).toUint8Array();
const checkpoint = async file => JSON.parse(await readFile(file,'utf8'));
const block = 5n;
function request(p) {
  switch (p.kind) {
    case 4: return ['issue',p.id,raw(p.ledger0),raw(p.ledger1),p.tier,p.amount,p.expires];
    case 5: return ['return_code',p.id,p.link,p.expires];
    case 6: return ['create_pool',p.id,p.link,[...p.initial.sqrt],p.expires];
    default: return ['move_funds',p.id,p.kind,p.amount,p.fee,p.expires];
  }
}

function sessions(f,dir) {
  const {options,registry,reader,rootKey,id,creator,wire} = f;
  const db = {file:join(dir,'journal.db'),owner:alice,manager:options.manager,registry,rootKey};
  const writes = [];
  const traffic = {tips:0,pages:0,archives:0};
  const counted = {
    tip:async id=>{++traffic.tips;return reader.tip(id);},
    blocks:async (peer,range)=>{
      if (peer.toText() === options.manager.toText()) ++traffic.pages;
      else ++traffic.archives;
      return reader.blocks(peer,range);
    },
  };
  function sample() {
    const result = {...traffic};
    for (const key of Object.keys(traffic)) traffic[key] = 0;
    return result;
  }
  let session,approved;
  function connect() {
    if (session) close();
    const journal = creatorJournal({...db,create:writes.length===0});
    const config = {...options,journal,reader:counted,rootKey,id,file:join(dir,'checkpoint'),pageSize:4,
      registryCall(peer,owner) {
        assert.deepEqual([peer.toText(),owner.toText()],[registry.toText(),alice.toText()]);
        return async (method,...args) => {
          if (wire[method].mode==='query') return creator(method,...args);
          const tx = [method,...args];
          assert.deepEqual(tx,approved);
          assert.deepEqual(request(journal.intent(args[0])),tx);
          approved = null;
          writes.push([method,args[0]]);
          const result = await f.submit(tx);
          if (method==='return_code') {
            assert.equal(result.state,2);
            throw Error('Drop the successful return reply');
          }
          return result;
        };
      },
    };
    const wallet = creatorClient(config);
    const recovery = creatorRecovery(config);
    session = {config,wallet,recovery,journal};
    return session;
  }
  function close() {
    if (session) {
      session.wallet.invalidate();
      session.recovery.invalidate();
      session.journal.close();
      session = undefined;
    }
  }
  async function sign(plan) {
    assert.equal(plan.status,'review');
    const tx = request(plan);
    await preview(f,tx,plan);
    approved = tx;
    const result = await session.wallet.confirm(plan);
    assert.equal(approved,null);
    assert.equal(writes.length,Number(plan.id));
    assert.deepEqual(session.journal.intent(plan.id),plan);
    return result;
  }
  return {connect,close,sign,writes,sample};
}

async function recover(f,app,plan,pending) {
  const {id,kind,registry,rootKey,pic,wire,creator,stranger,fee,ledger} = f;
  const resultBalance = kind===3 ? 0n : 12n;
  assert.deepEqual([pending.status,pending.wallet.available,pending.receipt.block],['pending',0n,null]);
  const held = await creator('operation',id);
  assert.deepEqual([held.ticket,held.id,held.kind,held.state,held.block],[id+(ledger.peerFree?1n:0n),id,kind,1,null]);
  await f.revenue(0n,0n,0n,true);
  await ledger.archive(held);
  if (ledger.peerFree) {
    const other = await stranger('operation',id);
    assert.deepEqual([other.id,other.ticket,other.state,other.block.some],[1n,1n,2,3n]);
    assert.equal(await creator('reconcile_at',id,other.block.some),false);
  } else assert.equal((await stranger('operation',id)).code,8);
  assert.equal(await stranger('reconcile_at',id,block),false);
  assert.equal(await creator('reconcile_at',id,block-1n),false);
  assert.deepEqual(await creator('operation',id),held);
  const resumed = app.connect();
  assert.deepEqual(resumed.journal.intent(id),plan);
  assert.deepEqual(await resumed.wallet.resume(id),pending);
  const {config} = resumed;
  await checkRecovery(config);
  assert.deepEqual(await creator('operation',id),held);
  await ledger.audit();

  const expect = p => assert.deepEqual([p.action,p.method,p.kind,p.id,p.ticket,p.block,p.gross,p.fee,p.net,p.balance],
    ['reconcile','reconcile_at',kind,id,held.ticket,block,plan.gross,fee,plan.net,0n]);
  app.sample();
  expect(await resumed.recovery.review());
  const cold = app.sample();
  assert.deepEqual(cold,{tips:1,pages:2,archives:2});
  const saved = await checkpoint(config.file);
  assert.deepEqual([saved.tip.index,saved.hints],['10',['5']]);
  const {recovery,journal,wallet} = app.connect();
  const review = await recovery.review();
  const resumedReads = app.sample();
  assert.deepEqual(resumedReads,{tips:1,pages:0,archives:0});
  expect(review);
  assert.ok(Object.isFrozen(review));
  await preview(f,['reconcile_at',id,block],review);
  let approvals = 0,updates = 0;
  const lost = kind===2;
  const signer = {
    rootKey,
    getPrincipal:async()=>alice,
    async update(canisterId,{methodName,arg}) {
      assert.equal(approvals,1);
      assert.equal(++updates,1);
      assert.equal(methodName,'reconcile_at');
      assert.equal(canisterId.toText(),registry.toText());
      assert.equal(Buffer.from(arg).toString('hex'),review.argumentHex);
      assert.deepEqual(wire[methodName].decodeRequest(arg),[id,block]);
      const reply = await pic.updateCall({canisterId,sender:alice,method:methodName,arg});
      if (lost) throw Error('Drop reconciliation reply after applying evidence');
      return {reply:new Uint8Array(reply)};
    },
  };
  const completion = await recovery.confirm(review,signer,async copy => {
    assert.equal(updates,0);
    assert.equal(++approvals,1);
    expect(copy);
    return true;
  });
  assert.deepEqual(app.sample(),{tips:1,pages:0,archives:0});
  assert.deepEqual([completion.accepted,completion.state,completion.block,completion.balance,completion.reply],
    [true,'completed',block,resultBalance,lost ? null : true]);
  await assert.rejects(recovery.confirm(review,signer,async()=>true));
  assert.deepEqual([updates,approvals,journal.page().items.length],[1,1,Number(id)]);
  const evidence = await wallet.resume(id);
  assert.deepEqual([evidence.status,evidence.receipt.block,evidence.wallet.available],
    ['completed',block,resultBalance]);
  assert.equal(await creator('reconcile_at',id,block),false);
  assert.deepEqual(await wallet.resume(id),evidence);
  await f.revenue(resultBalance,0n,0n);
  await ledger.audit();
  const closed = await app.connect().recovery.review();
  assert.deepEqual([closed.action,closed.method,closed.block],['completed',null,block]);
  return {cold,resumedReads,kind,id,ticket:held.ticket,gross:plan.gross,fee,net:plan.net,block,checkpoints:[4,10],
    approvals,updates,reply:completion.reply};
}

async function exercise(f,app) {
  const {pins:{route},ledger,pic,fee,id,creator,pool} = f;
  let session = app.connect(), evidence;
  async function move(input,price) {
    const {wallet,recovery,config} = session;
    const funding = input.action==='fund';
    const seq = BigInt(app.writes.length+1);
    if (funding) await ledger.fund(await wallet.review(input),input.via,price);
    if (seq===id) {
      await recovery.start();
      assert.equal((await checkpoint(config.file)).tip.index,'4');
    }
    const plan = await wallet.review(input);
    assert.deepEqual([plan.id,plan.fee,funding ? plan.net : plan.gross],[seq,fee,price]);
    const result = await app.sign(plan);
    const index = await ledger.movement(plan.kind,price);
    if (seq===id) {
      assert.equal(index,block);
      evidence = await recover(f,app,plan,result);
      session = app.connect();
    } else {
      assert.deepEqual([result.status,result.receipt.block,result.wallet.available],
        ['completed',index,funding ? price : 0n]);
    }
  }

  const expires = await deadline(pic);
  await move({action:'fund',via:route==='pull' ? 'pull' : 'stage',expires},12n);
  const issue = {action:'issue',expires};
  const right = await app.sign(await session.wallet.review(issue));
  assert.deepEqual([right.status,right.receipt.amount,right.wallet.available],['ready',12n,0n]);
  await f.revenue(0n,12n,0n);
  assert.equal(await f.govern('transfer_validate',1n,bob.toUint8Array(),12n,fee),5);
  const give = {action:'return',issuance:2n,expires};
  const stale = await session.wallet.review(give);
  await f.policy(17n,false);
  await assert.rejects(session.wallet.confirm(stale),/Terms changed/);
  assert.equal(session.journal.intent(3n),null);
  await assert.rejects(session.wallet.review({action:'create',issuance:2n,expires}),/Creation disabled/);
  const refund = await session.wallet.review(give);
  assert.deepEqual([refund.originalPrice,refund.currentPrice,refund.net],[12n,17n,12n]);
  assert.equal((await app.sign(refund)).status,'unknown');
  session = app.connect();
  const returned = await session.wallet.resume(3n);
  assert.deepEqual([returned.status,returned.receipt.link,returned.wallet.available],
    ['completed',right.receipt.ticket,12n]);
  assert.equal((await session.wallet.resume(2n)).status,'returned');
  await assert.rejects(session.wallet.review(give),/missing or unavailable/);
  await f.revenue(12n,0n,0n);
  await move({action:'withdraw',gross:12n,expires},12n);
  await f.revenue(0n,0n,0n);

  // The refunded right stays cancelled. Pay the new price separately,
  // change funding path, and activate one fresh pool for the creator.
  await f.policy(17n,true);
  await move({action:'fund',via:route==='pull' ? 'stage' : 'pull',expires},17n);
  const next = await app.sign(await session.wallet.review(issue));
  assert.deepEqual([next.status,next.id,next.receipt.amount],['ready',6n,17n]);
  const launch = await session.wallet.review({action:'create',issuance:6n,expires});
  assert.deepEqual(launch.initial.sqrt,[0n,2n<<32n,0n]);
  const made = await app.sign(launch);
  assert.deepEqual([made.status,made.pool.id,made.pool.creator,made.pool.modeLabel,made.pool.canProvideLiquidity,
    made.pool.creation,made.wallet.available],['completed',pool.toText(),alice.toText(),'restricted',true,ledger.peerFree ? 8n : 7n,0n]);
  assert.deepEqual(made.pool.sqrt,launch.initial.sqrt);
  assert.ok(made.pool.activeLiquidity.every(x=>x===0n));
  await f.revenue(0n,0n,17n);
  assert.equal((await creator('pools',3,0n,32)).length,1);
  assert.deepEqual(app.writes,[['move_funds',1n],['issue',2n],['return_code',3n],
    ['move_funds',4n],['move_funds',5n],['issue',6n],['create_pool',7n]]);
  session = app.connect();
  assert.deepEqual(await session.wallet.resume(7n),made);
  assert.equal((await session.wallet.resume(6n)).status,'spent');
  assert.equal((await session.wallet.resume(2n)).status,'returned');
  const ids = await creator('operations',0n,32);
  assert.deepEqual(session.journal.page().items.map(r=>r.id),ids);
  assert.deepEqual(ids,app.writes.map(row=>row[1]));
  await ledger.audit();
  const independent = ledger.peerFree ? await ledger.collect(f.govern) : {};
  return {...f.pins,...evidence,...independent,returned:returned.receipt.amount,repriced:refund.currentPrice,
    creation:made.pool.creation,earnings:next.receipt.amount,...ledger.summary(),requests:ids.length};
}

export async function seed(ctx) {
  const f = await setup(ctx,process.env.RANGESWAP_CREATOR_ROUTE);
  const dir = await mkdtemp(join(tmpdir(),'creator-journal-'));
  const app = sessions(f,dir);
  try {
    assert.equal((await stat(dir)).mode & 0o777,0o700);
    const result = await exercise(f,app);
    console.log('CREATOR_RECEIPTS '+JSON.stringify(result,(_,v)=>typeof v==='bigint'?String(v):v));
  } finally {
    app.close();
    await rm(dir,{recursive:true,force:true});
  }
}
