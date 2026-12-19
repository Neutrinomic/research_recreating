import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,named,install,ledger,deadline,intent,waitFor} from '../../test/rehearse.mjs';
import {bytes,inspectPool,ownerSlip,markdown,text} from './inventory.mjs';
import {refundRunner} from './runner.mjs';
export {args} from '../../test/chunked.mjs';

// Never bind the operator and owner signers to the same adapter.
function connect(ctx, canisterId, principal) {
  return {principal,canisterId, supports: name => Boolean(ctx.baseline.wire[name]), async call(method,...args) {
    const m = ctx.baseline.wire[method], pic = ctx.pic;
    const c = {canisterId,sender:principal,method:m.methodName,arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(c) : pic.updateCall(c)));
  }};
}

export async function run(ctx, {fresh = false} = {}) {
  const {pic,baseline,sender} = ctx;
  const pool = fresh ? await install(ctx,baseline.wasm,baseline.constructor.encode([null])) : ctx.canisterId;
  const registry = named('refund-registry'), creation = 5n;
  const manager = connect(ctx,pool,registry).call, admin = connect(ctx,pool,sender).call;
  const pairs = [await ledger(ctx,pool,2n),await ledger(ctx,pool,3n)];
  if (text(pairs[0].id) > text(pairs[1].id)) pairs.reverse();
  const [a,b] = pairs, ids = pairs.map(x=>x.id);
  const identity = {pool,registry,creation,ledgers:ids};
  const fees = {fee0:a.fee,fee1:b.fee}, expires = await deadline(pic);
  const controller = (name,...args) => {
    assert.ok(['retirement_inventory','retirement_staging'].includes(name));
    return admin(name,...args);
  };
  const report = options => inspectPool(identity,controller,{limit:2,...options});
  const now = async () => BigInt(Math.floor(await pic.getTime()))*1000000n;
  const target = fileURLToPath(new URL('./target/',import.meta.url));
  await mkdir(target,{recursive:true});
  const dir = await mkdtemp(target + 'refund-');
  const ownerRunner = (owner,actor = connect(ctx,pool,owner)) =>
    refundRunner({identity,owner,actor,now,directory:dir + '/' + text(owner)});
  assert.equal(await admin('authorize_registry',bytes(registry)),true);
  assert.equal(await manager('activate_pool',creation,bytes(named('creator')),bytes(a.id),bytes(b.id),
    a.fee,b.fee,3000,60,[0n,1n<<32n,0n]),true);
  assert.equal(await admin('set_mode',0),true);
  await assert.rejects(report(),/Inactive/);
  const deposit = async (owner,id,asset,amount) => {
    const t = pairs[asset], wallet = connect(ctx,pool,owner).call;
    await t.mint(owner,amount+2n*t.fee);
    await t.approve(owner,amount+t.fee);
    assert.equal(await wallet('submit',intent(id,4,amount,{...fees,expires,zero_for_one:asset===0})),0);
    assert.equal((await waitFor(pic,wallet,id)).funding.state,4);
  };
  const lp = named('retiring-lp'), dust = named('fee-sized-credit'), late = named('late-deposit');
  const repriced = named('refund-with-fee-change');
  const current = ['submit_detailed','request_fee_refresh','verify_receipt','return_refused',
    'return_staged','reconcile_staged_return_at'].every(name => baseline.wire[name]);
  if (current) await deposit(repriced,1,1,90n);
  await deposit(alice,1,0,100n);
  await deposit(alice,2,1,200n);
  await deposit(bob,1,0,44n);
  await deposit(lp,1,0,3000n);
  const lpCall = connect(ctx,pool,lp).call;
  const base = {lower:0,upper:0,desired0:0n,desired1:0n,liquidity:[],minimum0:0n,minimum1:0n,
    other:Principal.anonymous().toUint8Array(),limit:0,order:0n,...fees,expires,subaccount:[]};
  assert.equal(await lpCall('liquidity',{...base,id:2n,op:1,position:0n,lower:60,upper:180,desired0:3000n}),0);
  await waitFor(pic,lpCall,2n);
  assert.equal(await lpCall('liquidity',{...base,id:3n,op:7,position:1n,limit:120}),0);
  await waitFor(pic,lpCall,3n);
  const dusty = connect(ctx,pool,dust).call;
  await a.mint(dust,3n*a.fee);
  await a.stage(dust,2n*a.fee);
  assert.equal(await dusty('submit',intent(1,3,2n*a.fee,{...fees,expires})),0);
  await waitFor(pic,dusty,1n);
  assert.equal(await manager('retire_pool',creation),true);
  await a.mint(late,77n+a.fee);
  await a.stage(late,77n);

  const first = await report({probeOwners:[late]});
  assert.equal(first.owners[text(late)].late.tokens[0].balance,77n);
  assert.equal(first.owners[text(late)].registered,false);
  assert.equal(first.owners[text(lp)].positions.length,1);
  assert.equal(first.owners[text(lp)].orders.length,1);
  assert.equal(first.canClear,false);
  await assert.rejects(ownerRunner(lp).preview(ownerSlip(first,lp),expires),/hold/);
  assert.deepEqual(first.owners[text(dust)].dust,[a.fee,0n]);
  assert.equal(await ownerRunner(dust).preview(ownerSlip(first,dust),expires),null);
  const slip = ownerSlip(first,alice);
  await assert.rejects(ownerRunner(bob).preview(slip,expires),/mismatch/);
  await assert.rejects(ownerRunner(alice,connect(ctx,pool,sender)).preview(slip,expires),/Wallet/);
  assert.equal(await ownerRunner(alice).authorize(slip,expires,() => false),null);
  const sign = expected => plan => {
    assert.equal(plan.destination,expected);
    assert.equal(plan.request.route,5);
    assert.equal(plan.gross-plan.fee,plan.net);
    return true;
  };
  // Terminate after admission before our client receives the first result.
  const signer = connect(ctx,pool,alice);
  const disconnected = {...signer,async call(m,...args) {
    const result = await signer.call(m,...args);
    if (m === 'submit' || m === 'submit_detailed') throw new Error('lost admission reply');
    return result;
  }};
  await assert.rejects(ownerRunner(alice,disconnected).authorize(slip,expires,sign(text(alice))),/lost admission/);
  assert.equal((await ownerRunner(alice).history()).last[0].state,'intent');
  await waitFor(pic,signer.call,3n);
  assert.equal((await ownerRunner(alice).recover(0)).state,'paid');
  await assert.rejects(ownerRunner(alice).preview(slip,expires),/balances changed/);
  const review = ownerSlip(await report(),alice);
  await b.fault(2);
  const next = await ownerRunner(alice).authorize(review,expires,sign(text(alice)));
  assert.equal(next.asset,1);
  if (baseline.wire.submit_detailed) {
    assert.equal(next.admission.reason,'accepted');
    assert.equal(next.admission.high,4n);
    assert.deepEqual([next.admission.fee0,next.admission.fee1],[a.fee,b.fee]);
  }
  await waitFor(pic,signer.call,4n,row=>row.output.state===3);
  assert.equal((await ownerRunner(alice).recover(1)).state,'unknown');
  const ambiguous = await report({probeOwners:[late]});
  assert.equal(ambiguous.owners[text(alice)].pending[0].gross,200n);
  await assert.rejects(ownerRunner(alice).preview(ownerSlip(ambiguous,alice),expires),/hold/);
  assert.equal((await ownerRunner(alice).recover(1,0n)).state,'unknown');
  if (current) {
    await assert.rejects(ownerRunner(alice).returnRefused(4n,1,() => true),/BadFee/);
  }

  // Bob's independent payment is conclusively refused. No operator can
  // authorize the next request, even though its gross has been restored.
  const second = ownerRunner(bob), other = connect(ctx,pool,bob).call;
  await a.fault(1);
  assert.equal((await second.authorize(ownerSlip(ambiguous,bob),expires,sign(text(bob)))).request.id,2n);
  assert.equal((await waitFor(pic,other,2n)).output.state,5);
  assert.equal((await second.recover(0)).state,'refused');
  const failure = await report({probeOwners:[late]});
  assert.equal(failure.owners[text(bob)].failed[0].gross,44n);
  assert.equal(failure.owners[text(bob)].available[0],44n);
  await writeFile(dir + '/operator.md',markdown(failure),{mode:0o600,flag:'wx'});
  assert.equal((await second.authorize(ownerSlip(failure,bob),expires,sign(text(bob)))).request.id,3n);
  await waitFor(pic,other,3n);
  assert.equal((await second.recover(0)).state,'paid');
  assert.equal(await a.balance(bob),44n-a.fee);

  const block = (await b.history()).log_length-1n;
  await ownerRunner(alice).recover(1,block);
  await waitFor(pic,signer.call,4n);
  assert.equal((await ownerRunner(alice).recover(1)).state,'paid');
  assert.equal((await ownerRunner(alice).history()).events.filter(x=>x.state==='intent').length,2);
  assert.equal(await a.balance(alice),100n-a.fee);
  assert.equal(await b.balance(alice),200n-b.fee);
  assert.equal((await b.history()).log_length,block+1n);
  const complete = await report({probeOwners:[late]});
  assert.equal(await ownerRunner(alice).preview(ownerSlip(complete,alice),expires),null);
  assert.equal(complete.owners[text(alice)].pending.length,0);
  assert.equal(complete.owners[text(late)].late.tokens[0].balance,77n);
  assert.equal(complete.canClear,false);
  if (current) {
    // The staging ledger is independent of the withdrawal journal. No book
    // account is necessary and no call may transfer from the default vault.
    assert.equal(await ownerRunner(alice).verifyReceipt(4n,1,block),true);
    assert.equal(await ownerRunner(alice).verifyReceipt(4n,1,0n),false);
    const vault = await a.balance(pool);
    const originalStaged = connect(ctx,pool,late);
    const getLate = () => ownerRunner(late);
    const approveStage = plan => {
      assert.equal(plan.action,'return-staged');
      assert.equal(plan.destination,text(late));
      assert.equal(plan.ledger,text(a.id));
      assert.equal(plan.gross,77n);
      assert.equal(plan.net,77n-a.fee);
      return true;
    };
    assert.equal(await getLate().authorizeStaged(0,expires,() => false),null);
    await a.fault(2);
    const lostStage = {...originalStaged,async call(m,...args) {
      const result = await originalStaged.call(m,...args);
      if (m === 'return_staged') throw new Error('lost stage admission');
      return result;
    }};
    await assert.rejects(ownerRunner(late,lostStage).authorizeStaged(0,expires,approveStage),/lost stage/);
    assert.equal((await getLate().recoverStaged(0)).state,'unknown');
    await assert.rejects(getLate().authorizeStaged(0,expires,approveStage),/earlier staged/);
    assert.equal((await getLate().recoverStaged(0,0n)).state,'unknown');
    const stageBlock = (await a.history()).log_length-1n;
    const returned = await getLate().recoverStaged(0,stageBlock);
    assert.equal(returned.state,'paid');
    assert.equal(returned.block,stageBlock);
    assert.equal((await getLate().history()).last[0],null);
    assert.equal(await a.balance(late),77n-a.fee);
    assert.equal(await a.balance(pool),vault);
    assert.equal((await report({probeOwners:[late]})).owners[text(late)].late.tokens[0].balance,0n);

    // The ledger changed its fee behind the pool. Owner consent first
    // restores gross to credit. A signed refresh never sends that credit.
    const changed = b.fee+2n, wallet = connect(ctx,pool,repriced).call;
    const claimant = () => ownerRunner(repriced);
    const first = ownerSlip(await report(),repriced);
    await b.changeFee(changed);
    const held = await claimant().authorize(first,expires,sign(text(repriced)));
    assert.equal(held.admission.reason,'accepted');
    await waitFor(pic,wallet,2n,r=>r.output.state===7);
    assert.equal((await claimant().recover(1)).state,'fee-hold');
    assert.equal(await claimant().returnRefused(2n,1,() => false),null);
    assert.equal((await wallet('balances')).reserved1,90n);
    await assert.rejects(claimant().returnRefused(2n,2,() => true),/BadFee/);
    assert.equal(await claimant().returnRefused(2n,1,plan => {
      assert.equal(plan.action,'return-refused');
      assert.equal(plan.originalFee,b.fee);
      assert.equal(plan.gross,90n);
      assert.equal(plan.asset,1);
      return true;
    }),true);
    assert.equal((await claimant().history()).last[1].state,'refused');
    await assert.rejects(claimant().returnRefused(2n,1,() => true),/BadFee/);
    assert.equal((await wallet('balances')).available1,90n);
    const beforeRefresh = ownerSlip(await report(),repriced);
    await assert.rejects(claimant().preview(beforeRefresh,expires),/Refresh/);
    assert.equal(await claimant().requestFeeRefresh(() => false),null);
    const updated = await claimant().requestFeeRefresh(plan => plan.action === 'request-fee-refresh');
    assert.equal(updated.fees[1],changed);
    assert.equal(await b.balance(repriced),0n);
    assert.equal((await wallet('balances')).available1,90n);
    await assert.rejects(claimant().preview(beforeRefresh,expires),/Stale/);
    const revised = ownerSlip(await report(),repriced);
    const again = await claimant().authorize(revised,expires,plan => {
      assert.equal(plan.fee,changed);
      assert.equal(plan.gross,90n);
      assert.equal(plan.net,90n-changed);
      return true;
    });
    assert.equal(again.request.id,3n);
    await waitFor(pic,wallet,3n);
    assert.equal((await claimant().recover(1)).state,'paid');
    assert.equal(await b.balance(repriced),90n-changed);
    assert.equal((await wallet('balances')).reserved1,0n);
  }
  console.log('Refund report',dir + '/operator.md');
}

export async function seed(ctx) {
  await run(ctx);
}
