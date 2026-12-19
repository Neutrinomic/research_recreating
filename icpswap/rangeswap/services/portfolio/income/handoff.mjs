// J10, J12. Reopen the read-only overview and the existing action client
// against the same registry. The map only simulates two tabs in this test.
import {Assert} from 'node:assert';
import {named,deadline,waitFor} from '../../../test/rehearse.mjs';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {liquidityClient} from '../../liquidity-client/client.mjs';
import {market,transport} from './scenario.mjs';
import {createIncomeReader} from './reader.mjs';
export {args} from '../../../test/chunked.mjs';

const assert = new Assert({strict:true,skipPrototype:true});

export async function seed(ctx) {
  const {pic,sender,canisterId,baseline} = ctx;
  const f = await market(ctx);
  const recipient = named('overview-recipient');
  const [a,b] = f.tokens;
  const saved = new Map(), writes = [];
  const journal = {
    read:async k => structuredClone(saved.get(k) ?? null),
    async insert(k,v) {
      if (saved.has(k)) return false;
      saved.set(k,structuredClone(v));
      return true;
    },
  };
  const scan = owner => createIncomeReader(transport(ctx,f,owner).settings).scan(bytes(owner),f.creation);
  const desk = owner => client(pic,f.id,f.wire,owner);
  const destination = new Uint8Array(32).fill(17);
  let feeRace = false;
  function reconnect(owner) {
    return liquidityClient({
      owner,registry:canisterId,registryWire:baseline.wire,poolWire:f.wire,
      registryCall:client(pic,canisterId,baseline.wire,owner),
      poolCall(pool) {
        assert.equal(pool.toText(),f.id.toText());
        return async (name,...args) => {
          if (f.wire[name].mode !== 'query') {
            writes.push(name);
            if (feeRace && name.startsWith('liquidity')) {
              feeRace = false;
              await a.admin.set_fee(a.fee+1n);
            }
          }
          return desk(owner)(name,...args);
        };
      },
      ledger:id => f.tokens.find(t=>t.id.toText()===id.toText()).as(owner),
      journal,connected:()=>owner,
      now:async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n,
    });
  }
  async function review(lp,job,view,row,action,options={}) {
    const plan = await lp.position(job,{
      action,position:row.id,creation:view.creation,feePpm:3000,
      base:{ledger:b.id,decimals:8},quote:{ledger:a.id,decimals:8},
      expires:await deadline(pic),...options,
    });
    const check = await lp.review(job);
    assert.equal(check.action,'position');
    assert.deepEqual(check.plan,plan);
    assert.deepEqual([plan.snapshot.principal,plan.snapshot.income,plan.snapshot.liquidity],
      [row.principal,row.income,row.liquidity]);
    if (action==='claim') {
      assert.deepEqual(plan.minimum,row.income);
      assert.deepEqual(plan.payouts,row.estimate);
      assert.deepEqual(plan.principal,[0n,0n]);
    }
    return check;
  }

  const before = await scan(sender), row = before.rows[0];
  const oldTab = reconnect(sender), newTab = reconnect(sender);
  const draft = await review(oldTab,'old',before,row,'claim');
  const send = await review(newTab,'give',before,row,'transfer',{other:recipient});
  assert.equal(draft.plan.id,send.plan.id);
  assert.equal(send.plan.beneficiary,recipient.toText());
  assert.equal(await newTab.confirm(send),0);
  assert.equal((await newTab.review('give')).action,'complete');
  await assert.rejects(oldTab.confirm(draft),/Stale preview/);
  const stale = await oldTab.review('old');
  assert.deepEqual([stale.action,stale.next],['stale','readHistory']);
  assert.equal(writes.length,1);
  const old = await scan(sender), moved = await scan(recipient);
  assert.deepEqual(moved.rows,[row]);
  assert.deepEqual(old.income,[2n,2n]);
  assert.equal(moved.balances.reserved[0],0n);

  // Drifting fee after signing, then closing and reopening the client. A
  // held amount is still visible even when the owner has no income left.
  let lp = reconnect(recipient);
  const job = 'collect';
  const claim = await review(lp,job,moved,moved.rows[0],'claim',{subaccount:destination});
  feeRace = true;
  try {
    assert.equal(await lp.confirm(claim),0);
    await waitFor(pic,desk(recipient),claim.plan.id,v=>v.output.state===7 && v.refund.state===4);
    lp = reconnect(recipient);
    const hold = await lp.review(job);
    const pending = await scan(recipient);
    assert.equal(hold.action,'settling');
    assert.deepEqual([hold.holds.length,hold.holds[0].index,hold.holds[0].gross,
      hold.holds[0].agreedFee,hold.holds[0].currentFee],[1,1,46n,3n,4n]);
    assert.deepEqual(pending.income,[0n,0n]);
    assert.deepEqual(pending.balances.reserved,[46n,0n]);
    assert.equal(await b.balance(recipient,destination),39n);
    assert.equal(await b.balance(recipient),0n);
    assert.equal(await a.balance(recipient,destination),0n);
    await assert.rejects(lp.reviewFeeReturn(job,2),/fee refusal/);
    const giveBack = await lp.reviewFeeReturn(job,1);
    assert.equal(giveBack.credit,46n);
    assert.equal(await lp.confirm(giveBack),true);
    await assert.rejects(lp.confirm(giveBack),/Review this step/);
    await assert.rejects(lp.reviewFeeReturn(job,1),/fee refusal/);
  } finally {
    await a.admin.set_fee(a.fee);
  }
  const done = await reconnect(recipient).review(job), after = await scan(recipient);
  assert.equal(done.action,'complete');
  assert.deepEqual(done.receipt.legs.map(l=>[l.state,l.releasedCredit,l.confirmedNet]),
    [['released',46n,0n],['paid',0n,39n]]);
  assert.deepEqual(after.balances,{available:[46n,0n],reserved:[0n,0n],pendingFunding:0});
  assert.deepEqual(after.principal,moved.principal);
  assert.deepEqual([await b.balance(recipient,destination),await a.balance(recipient,destination)],[39n,0n]);

  // The retired generation has its own claim, including a leg equal to fee.
  assert.equal(await f.govern('retire',f.creation),true);
  const retired = await scan(sender);
  assert.equal(retired.phase,'retired');
  const last = reconnect(sender);
  const small = await review(last,'small',retired,retired.rows.at(-1),'claim');
  assert.equal(await last.confirm(small),0);
  const settled = await last.review('small');
  assert.equal(settled.action,'complete');
  assert.deepEqual(settled.receipt.legs.map(l=>[l.state,l.releasedCredit]),[['dust',2n],['dust',2n]]);
  const end = await scan(sender);
  assert.deepEqual(end.balances.available,retired.balances.available.map(n=>n+2n));
  assert.deepEqual(end.income,[0n,0n]);
  assert.deepEqual(writes,['liquidity_detailed','liquidity_detailed','return_refused','liquidity_detailed']);
  console.log('INCOME_HANDOFF '+JSON.stringify({
    creation:f.creation,stale:stale.action,request:draft.plan.id,position:row.id,
    moved:moved.income,released:after.balances.available,reserved:after.balances.reserved,
    toSubaccount:await b.balance(recipient,destination),retired:end.phase,
    dust:settled.receipt.legs.map(l=>l.releasedCredit),writes,
  },(_,v)=>typeof v==='bigint'?String(v):v));
}
