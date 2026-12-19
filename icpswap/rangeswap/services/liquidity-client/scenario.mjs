import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {active} from '../registry/test/rehearse.mjs';
import {client, bytes} from '../registry/test/wallet.mjs';
import {named, deadline, waitFor} from '../../test/rehearse.mjs';
import {liquidityClient} from './client.mjs';
export {args} from '../../test/chunked.mjs';

// Exclusive, write-once checkpoints in a fresh local test directory.
// An interrupted record fails closed. No mutable global process state.
export function fileStore(path) {
  const name = key => join(path,encodeURIComponent(key));
  return {
    async read(key) {
      try {
        return JSON.parse(await readFile(name(key),'utf8'),(_,v) =>
          v && typeof v === 'object' && typeof v.$bigint === 'string' ? BigInt(v.$bigint) : v);
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async insert(key,value) {
      const row = JSON.stringify(value,(_,v) => typeof v === 'bigint' ? {$bigint:String(v)} : v);
      try {
        await writeFile(name(key),row,{flag:'wx',flush:true,mode:0o600});
        return true;
      } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
      }
    },
  };
}

export async function seed(ctx) {
  const f = await active(ctx);
  const {pic, canisterId:registry, baseline} = ctx;
  const {id:pool,wire,gov,bank,token} = f;
  const tokens = [bank,token].sort((a,b) => a.id.toText() < b.id.toText() ? -1 : 1);
  const [a,b] = tokens;
  const owner = named('LP owner'), other = named('LP alternate');
  const admin = client(pic,pool,wire,gov), desk = client(pic,pool,wire,owner);
  const spender = {owner:pool,subaccount:[]};
  const own = {owner,subaccount:[]};
  const sub = Uint8Array.from(await desk('staging_subaccount'));
  const checkSub = new Uint8Array(32);
  checkSub[0] = bytes(owner).length;
  checkSub.set(bytes(owner),1);
  assert.deepEqual(sub,checkSub);
  assert.equal(await admin('set_mode',0),true);
  const now = async () => BigInt(Math.floor(await pic.getTime())) * 1_000_000n;
  const expires = await deadline(pic);
  const journal = await mkdtemp(fileURLToPath(new URL('./target/job-',import.meta.url)));
  const balances = async () => {
    const {available0, available1} = await desk('balances');
    return [available0,available1];
  };
  const log = async t => (await t.admin.icrc3_get_blocks([{start:0n,length:100n}])).log_length;
  const records = () => Promise.all(tokens.map(log));
  const grant = async t => (await t.admin.icrc2_allowance({account:own,spender})).allowance;
  const stage = async amount => {
    const r = await a.as(owner).icrc1_transfer({
      amount, fee:[a.fee], from_subaccount:[], to:{owner:pool,subaccount:[sub]}, created_at_time:[], memo:[],
    });
    assert.ok('Ok' in r);
  };
  let connected = owner, loseWallet = true, loseMint = false, changeMode = false;
  let interrupted = false;
  function reconnect(who = owner) {
    return liquidityClient({
      owner:who, registry, registryWire:baseline.wire,poolWire:wire,registryCall:client(pic,registry,baseline.wire,who), now,
      journal:fileStore(journal), connected:()=>connected,
      poolCall(id) {
        assert.equal(id.toText(),pool.toText());
        return async (method,...args) => {
          if (['liquidity','liquidity_detailed'].includes(method) && changeMode) {
            assert.equal(await admin('set_mode',1),true);
            changeMode = false;
          }
          const result = await client(pic,id,wire,who)(method,...args);
          if (['liquidity','liquidity_detailed'].includes(method) && loseMint) {
            loseMint = false;
            assert.equal(result.code??result,0);
            throw new Error('Dropped mint response');
          }
          return result;
        };
      },
      ledger(id) {
        const t = tokens.find(t => t.id.toText() === id.toText());
        const l = t.as(who);
        return new Proxy(l,{get(obj,key) {
          if (key === 'icrc1_transfer' && interrupted) {
            return async () => { throw new Error('Unconfirmed wallet submission'); };
          }
          if (key !== 'icrc1_transfer' || !loseWallet) return obj[key];
          return async arg => {
            assert.deepEqual(arg.to.subaccount,[sub]);
            assert.equal(arg.to.owner.toText(),pool.toText());
            assert.deepEqual(arg.fee,[a.fee]);
            assert.equal(arg.amount,2400n+a.fee);
            const result = await obj.icrc1_transfer(arg);
            assert.ok('Ok' in result);
            loseWallet = false;
            throw new Error('Dropped top-up response');
          };
        }});
      },
    });
  }

  for (const t of tokens) await t.mint(owner,20000n);
  // One original pool credit and a separate partial staging top-up.
  await stage(500n + a.fee);
  assert.equal(await desk('submit',{id:1n,route:3,zero_for_one:true,minimum:0n,partial:false,
    amount:500n+a.fee, fee0:a.fee,fee1:b.fee,expires,subaccount:[]}),0);
  await waitFor(pic,desk,1n);
  await stage(100n);
  assert.deepEqual(await balances(),[500n,0n]);
  const options = {
    base:{ledger:b.id,decimals:8,desired:4000n,via:'pull'},
    quote:{ledger:a.id,decimals:8,desired:3000n,via:'stage'},
    low:'0.995',high:'1.005',feePpm:3000,expires,
  };
  let signer = reconnect();
  const review = async (job, action) => {
    const step = await signer.review(job);
    assert.equal(step.action,action,step.reason);
    return step;
  };
  const act = async (job,action) => signer.confirm(await review(job,action));
  await assert.rejects(signer.start('missing',{...options,feePpm:500}),/unavailable/);
  const plan = await signer.start('first',options);
  assert.deepEqual([plan.lower,plan.upper,plan.minimum],[-60,60,1001550n]);
  assert.deepEqual(plan.debit,[3000n,3000n]);
  assert.deepEqual(plan.legs.map(t=>t.ledger),[a.id.toText(),b.id.toText()]);
  assert.deepEqual(plan.legs.map(t=>t.id),[2n,3n]);
  assert.equal(plan.mint,4n);
  assert.equal(plan.pool,pool.toText());
  assert.equal(plan.creation,f.creation);
  assert.equal(plan.operator,owner.toText());
  assert.equal(plan.beneficiary,owner.toText());
  assert.equal(plan.legs[0].budget.topUp,2400n+a.fee);
  assert.equal(plan.legs[1].budget.approve,4000n+b.fee);
  assert.deepEqual(plan.staging,[...sub]);
  const first = await review('first','stage');
  assert.throws(()=>{ first.plan.legs[0].desired=5000n; },TypeError);
  const previous = await records();
  connected = other;
  await assert.rejects(signer.confirm(first),/Owner changed/);
  await assert.rejects(reconnect(other).review('first'),/Unknown owner job/);
  connected = owner;
  assert.deepEqual(await records(),previous);
  const otherTab = reconnect();
  const [one,two] = await Promise.all([review('first','stage'),otherTab.review('first')]);
  const concurrent = await Promise.allSettled([signer.confirm(one),otherTab.confirm(two)]);
  assert.equal(concurrent.filter(r=>r.status==='rejected' && /Dropped top-up/.test(r.reason.message)).length,1);
  assert.equal(concurrent.filter(r=>r.status==='rejected' && /pending wallet|Stale preview/.test(r.reason.message)).length,1);
  assert.equal(await a.balance(pool,sub),2500n+a.fee);
  const afterTopUp = await records();
  assert.equal(afterTopUp[0],previous[0]+1n);
  signer = reconnect();
  await a.admin.set_fault(2);
  const observed=await review('first','inspectWallet');
  assert.equal(observed.canUseFunding,true);
  assert.equal(observed.observed,2500n+a.fee);
  await assert.rejects(signer.retry(observed),/retry/);
  assert.equal(await signer.useFunding(await review('first','inspectWallet')),0);
  await waitFor(pic,desk,2n,s=>s.funding.state===3);
  assert.deepEqual(await balances(),[500n,0n]);
  assert.equal(await a.balance(pool,sub),0n);
  signer = reconnect();
  assert.equal(await act('first','reconcile'),true);
  await waitFor(pic,desk,2n);
  assert.equal((await records())[0],afterTopUp[0]+1n);
  assert.deepEqual(await balances(),[3000n,0n]);
  assert.ok('Ok' in await act('first','approve'));
  assert.equal(await grant(b),4000n+b.fee);
  await b.admin.set_fault(1);
  assert.equal(await act('first','deposit'),0);
  await waitFor(pic,desk,3n);
  const refused = await review('first','refused');
  assert.equal(refused.index,1);
  assert.deepEqual(await balances(),[3000n,0n]);
  assert.equal(await grant(b),4000n+b.fee);
  assert.equal(await b.balance(pool),0n);
  assert.deepEqual(await desk('positions',bytes(owner),0n,5),[]);

  const retry = await signer.start('retry',options);
  assert.equal(retry.legs[0].needed,0n);
  assert.equal(retry.legs[1].budget.action,null);
  assert.equal(retry.legs[1].id,4n);
  const stale = await review('retry','deposit');
  await b.admin.set_fee(b.fee+1n);
  await assert.rejects(signer.confirm(stale),/Stale preview/);
  await review('retry','stale');
  await b.admin.set_fee(b.fee);
  assert.equal(await act('retry','deposit'),0);
  await waitFor(pic,desk,4n);
  assert.deepEqual(await balances(),[3000n,4000n]);
  assert.equal(await grant(b),0n);
  assert.deepEqual(await records(),[afterTopUp[0]+1n,previous[1]+2n]);
  // Reject a mint after the deposits, including a policy change in the
  // final turn between readback and dispatch. Both credits survive.
  changeMode=true;
  assert.equal(await act('retry','mint'),6);
  assert.deepEqual(await balances(),[3000n,4000n]);
  assert.equal(await admin('set_mode',0),true);
  assert.equal((await review('retry','refused')).code,6);

  const final = await signer.start('final',options);
  assert.equal(final.mint,5n);
  assert.deepEqual(final.legs.map(l=>l.needed),[0n,0n]);
  const beforeMint = await records();
  await b.admin.set_fault(2);
  loseMint=true;
  await assert.rejects(act('final','mint'),/Dropped mint response/);
  await waitFor(pic,desk,5n,s=>s.refund.state===3);
  signer=reconnect();
  const verify = await review('final','verifyMint');
  assert.equal(await signer.confirm(verify),0);
  await assert.rejects(signer.confirm(verify),/Review this step/);
  await assert.rejects(signer.reviewFeeReturn('final',2),/fee refusal/);
  const pending = await review('final','settling');
  assert.equal(pending.position,1n);
  assert.equal(pending.receipt.legs[0].reserved,1000n);
  assert.equal(pending.receipt.legs[0].next,'reconcile');
  assert.equal(pending.repair,'reconcile');
  assert.equal(pending.receiptLeg,2);
  assert.equal(await signer.confirm(pending),true);
  await waitFor(pic,desk,final.mint);
  const complete = await review('final','complete');
  assert.equal(complete.position,1n);
  assert.equal(complete.receipt.legs[0].confirmedNet,1000n-b.fee);
  assert.deepEqual(await desk('positions',bytes(owner),0n,5),[1n]);
  assert.deepEqual(await desk('positions',bytes(other),0n,5),[]);
  const position = await desk('position',1n);
  assert.deepEqual([...position.owner],[...bytes(owner)]);
  assert.deepEqual([...position.liquidity],[1001550n,0n]);
  assert.deepEqual(await balances(),[0n,0n]);
  assert.deepEqual(await Promise.all(tokens.map(t=>t.balance(pool))),[3000n,3000n]);
  assert.equal(await a.balance(owner),17000n-5n*a.fee);
  assert.equal(await b.balance(owner),17000n-3n*b.fee);
  assert.deepEqual(await records(),[beforeMint[0],beforeMint[1]+1n]);
  assert.equal((await reconnect().review('final')).action,'complete');
  // A later job can consume an ID from an earlier refused plan. The
  // earlier plan still shows the original failure, never the later mint.
  assert.equal((await review('retry','refused')).code,6);
  assert.equal((await review('first','refused')).index,1);

  // A separate wallet trades while the next top-up is being reviewed.
  await signer.start('market',options);
  const old = await review('market','stage');
  const trader = client(pic,pool,wire,other);
  const staging = Uint8Array.from(await trader('staging_subaccount'));
  await a.mint(other,2000n);
  assert.ok('Ok' in await a.as(other).icrc1_transfer({
    amount:1000n+a.fee, fee:[a.fee], from_subaccount:[], to:{owner:pool,subaccount:[staging]},
    created_at_time:[], memo:[],
  }));
  assert.equal(await trader('submit',{id:1n,route:1,zero_for_one:true,minimum:1n,partial:false,
    amount:1000n,fee0:a.fee,fee1:b.fee,expires,subaccount:[]}),0);
  await waitFor(pic,trader,1n);
  assert.equal((await trader('operation',1n)).decision,2);
  assert.notDeepEqual([...(await desk('metadata')).sqrt],old.plan.sqrt);
  const afterTrade = await records();
  await assert.rejects(signer.confirm(old),/Stale preview/);
  await review('market','stale');
  assert.equal(await a.balance(pool,sub),0n);
  assert.deepEqual(await records(),afterTrade);
  // A dropped request with no observable effect is *not* proof of failure.
  // Stop new jobs at this ID too. No extra send after a process restart.
  await signer.start('unconfirmed',options);
  interrupted=true;
  await assert.rejects(act('unconfirmed','stage'),/Unconfirmed wallet submission/);
  interrupted=false;
  signer=reconnect();
  await review('unconfirmed','inspectWallet');
  await signer.start('blocked',options);
  await assert.rejects(act('blocked','inspectWallet'),/no automatic action/);
  assert.deepEqual(await records(),afterTrade);
  // Match the source's independently specified amount0/1 and desired0/1.
  // This wallet authorizes two already staged sweeps and no wallet top-ups.
  connected = named('LP explicit staged sweeps');
  signer = reconnect(connected);
  const explicit = client(pic,pool,wire,connected);
  const stageAddress = Uint8Array.from(await explicit('staging_subaccount'));
  const opts = {...options, base:{...options.base,desired:2000n,via:'stage',sweepGross:2500n+b.fee},
    quote:{...options.quote,desired:2000n,sweepGross:2500n+a.fee}};
  await assert.rejects(signer.start('empty',opts),/Insufficient staged/);
  for (const t of tokens) {
    await t.mint(connected,4000n);
    assert.ok('Ok' in await t.as(connected).icrc1_transfer({
      amount:2500n+t.fee, fee:[t.fee], from_subaccount:[], to:{owner:pool,subaccount:[stageAddress]},
      created_at_time:[], memo:[],
    }));
  }
  const both = await signer.start('both',opts);
  assert.deepEqual(both.legs.map(l=>l.budget.action),[null,null]);
  assert.deepEqual(both.legs.map(l=>l.untouched),[500n,500n]);
  for (const [i,t] of tokens.entries()) {
    const sweep = await review('both','deposit');
    assert.equal(sweep.index,i);
    assert.equal(sweep.plan.legs[i].amount,2500n+t.fee);
    assert.equal(await signer.confirm(sweep),0);
    await waitFor(pic,explicit,sweep.plan.legs[i].id);
    assert.equal(await t.balance(pool,stageAddress),0n);
  }
  const dust = await signer.start('dust',{...opts,base:{...opts.base,sweepGross:b.fee},
    quote:{...opts.quote,sweepGross:0n}});
  assert.deepEqual(dust.legs.map(l=>l.needed),[0n,0n]);
  assert.equal(await act('both','mint'),0);
  await waitFor(pic,explicit,both.mint);
  assert.equal((await review('both','complete')).position,2n);
  const available = await explicit('balances');
  assert.deepEqual([available.available0,available.available1],both.legs.map(l=>500n+l.excess.available));
  assert.deepEqual(await explicit('positions',bytes(connected),0n,5),[2n]);
  console.log('Wallet LP recovery verified',JSON.stringify({pool:pool.toText(),creation:String(f.creation),
    poolWasm:Buffer.from(f.found.hash).toString('hex'),owner:owner.toText(),position:'1',liquidity:'1001550'}));
}
