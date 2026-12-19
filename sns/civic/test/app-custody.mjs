// Fresh V3 custody, real IC management effects and pinned ledgers on PocketIC.
// Every simulated installer action is explicit. No app needs a privileged
// post-sale handoff, even when root is unavailable during settlement.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {encodeAwaitCanisterCallRequest} from '@dfinity/pic/dist/pocket-ic-client-types.js';
import {setup, UNIT, fixtureOrigins} from './harness.mjs';
import {fixture} from './fixture/load.mjs';
import {key, waitForSettlements} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

const identity = name => Principal.selfAuthenticating(new TextEncoder().encode(name));
const order = owners => [...owners].sort((a,b) => Buffer.compare(a.toUint8Array(),b.toUint8Array()));
const names = owners => order(owners).map(p=>p.toText());
const extra = identity('original-co-owner');

async function environment(ctx, options={}) {
  const env = await setup(ctx, {count:4, ...options});
  const {pic, config:c, sender, outsider, buyers:[buyer], call, balance, transfer} = env;
  const root = (...args) => call('root',outsider,...args);
  const swap = (...args) => call('swap',outsider,...args);
  const gov = (...args) => call('governance',outsider,...args);
  const status = async app => {
    const row=(await root('app_custody',app)).some;
    assert.equal(key(row.app),key(app));
    return row;
  };
  const controllers = async (target, wanted) =>
    assert.deepEqual(names(await pic.getControllers(target)),names(wanted));
  const assign = (canisterId, controllers, actor=sender) =>
    pic.updateCanisterSettings({canisterId,sender:actor,controllers});
  const prepare = (app, actor=sender) => call('root',actor,'prepare_app',app);
  const confirm = app => root('confirm_app',app);
  const minute = async () => { await pic.advanceTime(61_000); await pic.tick(40); };
  const expire = async () => {
    await pic.setTime(Number(c.closes)*1000);
    await pic.tick(40);
    assert.equal((await swap('sale')).phase,'Aborted');
    assert.equal((await gov('stats')).live,false);
  };
  const pending = async () => {
    const sale = await swap('sale');
    assert.equal(sale.phase,'Pending');
    await assert.rejects(swap('open_sale'), /custody|controller/i);
    assert.deepEqual(await swap('sale'),sale);
    await assert.rejects(call('swap',buyer,'confirm_bid'), /not open/);
    await assert.rejects(swap('close_sale'),/still accepting/);
  };
  const wallet = () => balance(c.icp,buyer);
  const deposit = async (owner, amount) => {
    const sub=await swap('deposit_subaccount',owner);
    await transfer(c.icp,owner,c.swap,sub,amount);
    assert.equal(await call('swap',owner,'confirm_bid'),amount);
    return sub;
  };
  const returned = async (app, owners) => {
    const row = await status(app);
    assert.equal(row.status,'Returned');
    assert.equal(typeof row.execution.some,'bigint');
    await controllers(app,owners);
    await root('resume_return',app);
    assert.deepEqual(await status(app),row);
    return row.execution.some;
  };
  const history = async () => {
    const {written,reserved}=(await root('history_capacity',5)).some;
    assert.equal(reserved,0n);
    const tags=[], seen=new Set();
    const appKeys=new Set(c.apps.map(app=>Buffer.from(app.toUint8Array()).readBigUInt64BE()));
    assert.equal(appKeys.size,c.apps.length);
    while (BigInt(tags.length)<written) {
      const page = await root('history_page',5,BigInt(tags.length),16);
      assert.equal(page.log_length,written);
      assert.ok(page.blocks.length);
      for (const {block} of page.blocks) {
        const payload=Buffer.from(block.disclosure.value.payload);
        const tag=payload[5], id=payload.readBigUInt64BE(6);
        if (tag===10 || tag===11) assert.equal(id,0n);
        else assert.ok(appKeys.has(id),'unregistered app in custody history');
        const event=tag+'/'+id;
        assert.ok(!seen.has(event),'repeated custody event '+event);
        seen.add(event);
        tags.push(tag);
      }
    }
    return tags;
  };
  const closed = async ({emptyFunds=false}={}) => {
    const domains=[['root',5],['swap',2]];
    if (emptyFunds) {
      // No payment was ever attempted. An empty chain has no tip to verify.
      const funds=(await swap('history_capacity',3)).some;
      assert.equal(funds.written,0n);
      assert.equal(funds.reserved,0n);
      assert.equal((await swap('history_page',3,0n,16)).log_length,0n);
    } else domains.push(['swap',3]);
    await checkClosedHistories(env,ctx.baseline,domains);
  };
  const stop = canisterId => pic.stopCanister({canisterId,sender});
  const start = canisterId => pic.startCanister({canisterId,sender});
  return {...env,root,swap,gov,status,controllers,assign,prepare,confirm,minute,expire,
          pending,wallet,deposit,returned,history,closed,stop,start};
}

async function targets(ctx,count) {
  const apps=[];
  for (let i=0;i<count;i++) apps.push(await ctx.pic.createCanister({
    sender:ctx.sender,controllers:[ctx.sender],cycles:100_000_000_000_000n,
  }));
  return {apps,origins:fixtureOrigins({apps},ctx.sender,(await fixture()).wasm),secureApps:false};
}

// Root and the ICP ledger can be unavailable independently. Each participant
// recovers without needing the other service to have observed the outcome.
async function belowMinimum(ctx, rootOffline) {
  const opts = rootOffline ? {} : await targets(ctx,2);
  if (!rootOffline) opts.origins[1].controllers = order([ctx.sender,extra]);
  const e=await environment(ctx,opts);
  const {config:c, buyers:[buyer], sender, app}=e;
  if (!rootOffline) {
    await e.assign(c.apps[1],[extra,sender]);
    for (const target of c.apps) await e.secureApp(target);
  }
  await e.swap('open_sale');
  const before=await e.wallet();
  const sub=await e.deposit(buyer,UNIT);
  await assert.rejects(e.root('resume_return',app), /resume_return refused/);
  assert.equal((await e.status(app)).status,'Secured');
  const offline=rootOffline?c.root:c.icp;
  await e.stop(offline);
  await e.expire();
  for(let i=0;i<3;i++) await e.minute();
  if(rootOffline) {
    assert.equal(await e.wallet(),before-2n*c.icp_fee);
    await e.controllers(app,[c.root]);
  } else {
    assert.equal((await e.swap('payments',1n,16)).length,0);
    for(const o of opts.origins) await e.returned(o.app,o.controllers);
  }
  await e.start(offline);
  for(let i=0;i<3;i++) await e.minute();
  const ids=new Set();
  for (const o of e.origins) ids.add(await e.returned(o.app,o.controllers));
  assert.equal(ids.size,c.apps.length);
  assert.equal(await e.wallet(),before-2n*c.icp_fee);
  assert.equal(await e.balance(c.icp,c.swap,sub),0n);
  assert.equal(await e.balance(c.icp,c.governance),0n);
  assert.equal((await e.swap('payments',1n,16)).length,1);
  const exec=(await e.swap('refund_execution',buyer)).some;
  assert.equal((await e.swap('payment_status',exec)).some.status,'Confirmed');
  await assert.rejects(e.swap('open_sale'),/reopen/);
  const history=await e.history();
  for(const tag of [8,9,14,15]) assert.equal(history.filter(t=>t===tag).length,c.apps.length);
  assert.equal(history.filter(t=>t===10).length,1);
  await e.closed();
}

// The second app starts with two controllers. Approval by a listed owner
// and transfer by its co-owner must appear as exactly one controller change.
async function success(ctx) {
  const opts=await targets(ctx,2);
  const [a,b]=opts.apps;
  opts.origins[1].controllers=order([extra,ctx.sender]);
  const e=await environment(ctx,opts);
  const {config:c,sender,outsider,call,pic}=e;
  assert.equal(await e.root('app_custody',c.token),null);
  assert.equal(await e.gov('app_custody',a),null);
  await assert.rejects(e.gov('prepare_app',a),/wrong role/);
  await assert.rejects(e.swap('confirm_app',a),/wrong role/);
  await assert.rejects(e.root('custody_ready'),/only swap/);
  await assert.rejects(e.swap('swap_custody_aborted'),/only root/);
  await assert.rejects(e.prepare(c.token),/unregistered/);
  await assert.rejects(e.root('resume_return',c.governance),/unregistered/);
  await assert.rejects(e.prepare(a,outsider),/original controllers/);
  await assert.rejects(e.confirm(a),/not prepared/);
  await assert.rejects(e.prepare(b),/mismatch/);
  assert.equal((await e.status(a)).status,'Unprepared');
  await e.pending();
  await e.secureApp(a);
  await e.pending();
  await e.assign(b,[extra,sender]);
  await e.prepare(b);
  await e.prepare(b);
  const prepared=await e.status(b);
  assert.equal(prepared.status,'Prepared');
  assert.equal(typeof prepared.original_changes.some,'bigint');
  await assert.rejects(e.confirm(b),/sole root/);
  await e.assign(b,[c.root],extra);
  await e.pending(); // sole control alone cannot replace the verified receipt
  await e.confirm(b);
  await e.confirm(b);
  assert.equal((await e.status(b)).status,'Secured');
  assert.deepEqual(await e.history(),[8,9,8,9]);
  for(const app of c.apps) {
    await e.controllers(app,[c.root]);
    await assert.rejects(e.assign(app,[sender]),/CanisterInvalidController|Only the controllers/);
  }
  await e.swap('open_sale');
  for(const buyer of e.buyers) await e.deposit(buyer,c.max_bid);
  await e.stop(c.root);
  assert.equal(await e.swap('close_sale'),'Committed');
  const ids=[];
  for(const buyer of e.buyers) ids.push(await e.swap('settle_buyer',buyer));
  await waitForSettlements(pic,e.swap,e.buyers,ids);
  assert.equal(await e.swap('launch'),null);
  const proceeds=c.cap-BigInt(e.buyers.length)*c.icp_fee;
  assert.equal((await e.gov('stats')).icp_treasury,proceeds);
  assert.equal(await e.balance(c.icp,c.governance),proceeds);
  assert.equal((await e.swap('sale')).phase,'Live');
  await e.handover(); // observation only
  await e.start(c.root);
  for(const app of c.apps) {
    await assert.rejects(e.root('resume_return',app),/committed/);
    await assert.rejects(call('root',sender,'resume_return',app),/committed/);
    await e.controllers(app,[c.root]);
    assert.equal((await e.status(app)).execution,null);
  }
  await pic.setTime(Number(c.closes)*1000);
  await e.minute();
  assert.equal(await e.swap('close_sale'),'Live');
  assert.deepEqual(await e.history(),[8,9,8,9,11]);
  await e.closed();
}

// A held target, a late transfer and a never-owned target coexist. Stale
// history on one app cannot authorize a controller write or block a sibling.
async function cancel(ctx) {
  const opts=await targets(ctx,4);
  const [stale,valid,late,wrong]=opts.apps;
  opts.origins[3].wasm_hash=[...opts.origins[3].wasm_hash];
  opts.origins[3].wasm_hash[0]^=1;
  const e=await environment(ctx,opts);
  const {config:c,sender}=e;
  await assert.rejects(e.prepare(wrong),/mismatch/);
  await e.prepare(stale);
  await e.assign(stale,[sender,c.root]);
  await assert.rejects(e.confirm(stale),/sole root/);
  await e.assign(stale,[c.root]);
  await assert.rejects(e.confirm(stale),/verified controller handoff/);
  await e.secureApp(valid);
  await e.prepare(late);
  await e.pending();
  await e.expire();
  await e.minute();
  await e.minute();
  assert.equal((await e.status(stale)).status,'Blocked');
  assert.equal((await e.status(wrong)).status,'Unchanged');
  assert.equal((await e.status(late)).status,'Unchanged');
  await e.returned(valid,[sender]);
  await assert.rejects(e.root('resume_return',stale),/cannot authorize/);
  await e.controllers(stale,[c.root]);
  await e.controllers(wrong,[sender]);
  // The pending transfer arrives after the cancellation observation.
  await e.assign(late,[c.root]);
  await assert.rejects(e.confirm(late),/closed/);
  await e.minute();
  await e.returned(late,[sender]);
  await e.minute();
  const tags=await e.history();
  assert.equal(tags.filter(t=>t===14).length,2);
  assert.equal(tags.filter(t=>t===15).length,2);
  assert.equal(tags.filter(t=>t===13).length,1);
  assert.equal(tags.filter(t=>t===12).length,1);
  await e.closed({emptyFunds:true});
}

// Test-only PocketIC fault. A new controller appears after confirmation.
// Opening must consult the management canister again, even if the current
// controllers later look right. The intervening changes are still on record.
async function drift(ctx) {
  const e=await environment(ctx);
  const {app,config:c}=e;
  assert.equal((await e.status(app)).status,'Secured');
  await e.assign(app,[c.root,extra],c.root);
  await e.pending();
  await e.assign(app,[c.root],extra);
  await e.pending();
  await e.expire();
  await e.minute();
  assert.equal((await e.status(app)).status,'Blocked');
  assert.equal((await e.status(app)).execution,null);
  await e.controllers(app,[c.root]);
  assert.deepEqual(await e.history(),[8,9,10,13]);
  await e.closed({emptyFunds:true});
}

// The owner has transferred their app, but the bid window closes while
// the swap waits for its replicated checks. A raw pre-sale ICP transfer
// remains recoverable even though the buyer never entered the roster.
async function expiredOpening(ctx) {
  const e=await environment(ctx);
  const {config:c,app,buyers:[buyer],outsider,pic,call}=e;
  const before=await e.wallet();
  const sub=await e.swap('deposit_subaccount',buyer);
  await e.transfer(c.icp,buyer,c.swap,sub,UNIT);
  await pic.setTime(Number(c.closes-5n)*1000);
  await pic.tick(10);
  const m=ctx.baseline.wire.open_sale;
  const ticket=await pic.client.submitCall({canisterId:c.swap,sender:outsider,
    method:m.methodName,payload:m.encodeRequest([])});
  await pic.tick();
  const messageId=encodeAwaitCanisterCallRequest(ticket);
  assert.ok(!(await pic.client.ingressStatus({messageId})), 'opening already finished');
  await pic.setTime(Number(c.closes)*1000);
  const reply=await pic.client.awaitCall(ticket);
  assert.match(m.decodeResponse(new Uint8Array(reply.body)).err,/custody|scheduled interval/);
  assert.equal(await e.swap('close_sale'),'Aborted');
  assert.equal((await e.swap('sale')).buyers,0n);
  await assert.rejects(call('swap',buyer,'confirm_bid'),/not open/);
  const execution=await call('swap',buyer,'refund');
  await e.minute();
  assert.equal((await e.swap('payment_status',execution)).some.status,'Confirmed');
  assert.equal(await e.wallet(),before-2n*c.icp_fee);
  await e.minute();
  await e.returned(app,[ctx.sender]);
  await e.closed();
}

// The largest launch must pass the complete inter-canister readiness check
// and a bounded timer must eventually visit every app after an empty sale.
async function fullRegistry(ctx) {
  const opts=await targets(ctx,32);
  const owners=order([ctx.sender,...Array.from({length:9},(_,i)=>identity('co-owner-'+i))]);
  for (const o of opts.origins) o.controllers=owners;
  const e=await environment(ctx,opts);
  for(const target of opts.apps) {
    await e.assign(target,owners);
    await e.secureApp(target);
  }
  for(const role of ['governance','root','swap']) {
    const rows=(await e.call(role,e.outsider,'custody_origins')).some;
    assert.equal(rows.length,opts.apps.length);
    for(const [i,row] of rows.entries()) {
      assert.equal(key(row.app),key(opts.apps[i]));
      assert.deepEqual(row.controllers.map(key),owners.map(key));
      assert.deepEqual(row.wasm_hash,opts.origins[i].wasm_hash);
    }
  }
  await e.swap('open_sale');
  await e.expire();
  for(let i=0;i<12;i++) await e.minute();
  const ids=new Set();
  for(const target of opts.apps) ids.add(await e.returned(target,owners));
  assert.equal(ids.size,32);
  const tags=await e.history();
  assert.equal(tags.length,129);
  for(const tag of [8,9,14,15]) assert.equal(tags.filter(t=>t===tag).length,32);
  assert.equal(tags.filter(t=>t===10).length,1);
  await e.closed({emptyFunds:true});
}

export async function seed(ctx) {
  assert.ok(ctx.baseline.wire.custody_origins);
  await belowMinimum(ctx,true);
  await belowMinimum(ctx,false);
  await success(ctx);
  await cancel(ctx);
  await drift(ctx);
  await expiredOpening(ctx);
  await fullRegistry(ctx);
  console.log('App custody verified with two outage orders, successful launch without root, cancellation, delayed transfer, expiry during opening and 32 app returns to 10-controller sets');
}
