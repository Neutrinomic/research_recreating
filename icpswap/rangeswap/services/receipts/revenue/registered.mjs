// J19 with two distinct canister debits on one published ledger. Each
// proof has its own authorizer, checkpoint, method and service receipt.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deadline} from '../../../test/rehearse.mjs';
import {controls} from './controls.mjs';
import {market} from './market.mjs';
import {payments} from './payments.mjs';
import {revenueRecovery} from './recovery.mjs';
export {args} from './market.mjs';

const mode = process.env.RANGESWAP_REVENUE_MODE;
assert.ok(['checkpoint','genesis'].includes(mode));
const load = async file=>JSON.parse(await readFile(file,'utf8'));
const traffic = ()=>({tips:0,pages:0,archives:0});
function session(ctx,f,dir,kind) {
  const {rootKey,reader,manager:ledger} = f;
  const treasury = kind==='treasury';
  const authority = treasury ? f.gov : ctx.sender;
  const service = treasury ? f.registry : f.receiver;
  const wire = treasury ? f.registryWire : f.wire;
  const recipient = treasury ? f.receiver : f.gov;
  const cost = treasury ? 60n : 57n;
  let counts = traffic();
  const counted = {
    tip:async id=>{++counts.tips;return reader.tip(id);},
    blocks:async (peer,range)=>{
      if (peer.toText() === ledger.toText()) ++counts.pages;
      else ++counts.archives;
      return reader.blocks(peer,range);
    },
  };
  function sample() {
    const result = counts;
    counts = traffic();
    return result;
  }
  const config = {kind,authority,service,recipient,ledger,wire,id:1n,gross:cost,fee:3n,
    pool:f.pool,route:0,side:f.side,rootKey,reader:counted,pageSize:5,file:join(dir,kind),
    connected:()=>authority,
    query(peer,actor) {
      assert.deepEqual([peer.toText(),actor.toText()],[service.toText(),authority.toText()]);
      return (name,...args)=>{
        assert.equal(wire[name].mode,'query');
        return (treasury ? f.govern : f.fees)(name,...args);
      };
    },
  };
  return {config,sample};
}

async function settle(ctx,f,dir,kind,send) {
  const {config,sample} = session(ctx,f,dir,kind);
  const {rootKey,service,authority,wire,gross,recipient} = config;
  const treasury = kind==='treasury', block = treasury ? 5n : 15n;
  const method = treasury ? 'reconcile_surplus' : 'confirm_transfer';
  const args = [1n,treasury ? {some:block} : block];
  const initial = revenueRecovery(config);
  const start = mode==='checkpoint' ? await initial.start() : null;
  if (start) assert.equal(BigInt(start.index),block-1n);
  assert.equal((await initial.review()).action,'missing');
  const held = await send();
  const height = await f.height();
  if (treasury) {
    assert.equal(await f.creator(method,...args),false);
    assert.equal(await f.govern(method,1n,{some:4n}),false);
    assert.deepEqual((await f.govern('treasury_status',1n)).some,held);
  } else {
    await assert.rejects(f.foreign(method,...args),/controller required/);
    assert.equal(await f.fees(method,1n,5n),false);
    assert.deepEqual((await f.fees('status')).active,held);
  }
  await controls(config,block);
  assert.equal(await f.height(),height);
  sample();
  const plan = await initial.review();
  assert.deepEqual([plan.action,plan.service,plan.authority,plan.recipient,plan.gross,plan.fee,
    plan.net,plan.block,plan.method,plan.created,plan.revision],['reconcile',service.toText(),
    authority.toText(),recipient.toText(),gross,3n,gross-3n,block,method,treasury?held.time:held.sent_at,0]);
  const cold = sample();
  const saved = await load(config.file);
  assert.deepEqual([saved.hints,saved.tip.index],[[String(block)],String(height-1n)]);
  const reopened = revenueRecovery(config);
  const approved = await reopened.review();
  assert.deepEqual(approved,plan);
  const resumed = sample();
  assert.deepEqual(resumed,{tips:1,pages:0,archives:0});
  let updates = 0, approvals = 0;
  const drop = mode==='checkpoint' ? !treasury : treasury;
  const signer = {rootKey,getPrincipal:async()=>authority,
    async update(canisterId,{methodName,arg}) {
      assert.equal(++updates,1);
      assert.equal(approvals,1);
      assert.equal(canisterId.toText(),service.toText());
      assert.equal(methodName,method);
      assert.deepEqual([...arg],approved.arg);
      assert.deepEqual(wire[methodName].decodeRequest(arg),args);
      const reply = await f.pic.updateCall({canisterId,sender:authority,method:methodName,arg});
      if (drop) throw Error('Drop a successful evidence reply');
      return {reply:new Uint8Array(reply)};
    }};
  const final = await reopened.confirm(approved,signer,async copy=>{
    assert.equal(++approvals,1);
    assert.deepEqual(copy,plan);
    return true;
  });
  assert.deepEqual([final.status,final.accepted,final.block,final.reply],['paid',true,block,drop?null:true]);
  assert.deepEqual(sample(),resumed);
  await assert.rejects(reopened.confirm(approved,signer,async()=>true),/current revenue/);
  assert.equal(await (treasury?f.govern:f.fees)(method,...args),false);
  const paid = await revenueRecovery(config).review();
  assert.deepEqual([paid.action,paid.method,paid.block,paid.revision],['paid',null,block,1]);
  assert.deepEqual(sample(),traffic());
  assert.equal(await f.height(),height);
  return {method,id:plan.id,gross,fee:plan.fee,net:plan.net,block,reply:final.reply,
    tips:[start ? Number(start.index) : null,Number(saved.tip.index)],cold,resumed,approvals,updates};
}

export async function seed(ctx) {
  const f = await market(ctx);
  const p = payments(ctx,f);
  const dir = await mkdtemp(join(tmpdir(),'revenue-'));
  try {
    assert.equal((await stat(dir)).mode & 0o777,0o700);
    const treasury = await settle(ctx,f,dir,'treasury',p.treasury);
    const receiver = await settle(ctx,f,dir,'receiver',p.governance);
    const balances = await p.audit();
    const old = await f.revenue();
    const args = [5n,f.right.ticket,await deadline(f.pic)];
    const returned = await f.creator('return_code',...args);
    assert.deepEqual(await f.creator('return_code',...args),returned);
    assert.deepEqual([returned.amount,returned.state,returned.link],[12n,2,f.right.ticket]);
    assert.deepEqual(await p.audit(),balances);
    const fresh = await f.revenue();
    assert.deepEqual([old.free,old.refundable,fresh.free,fresh.refundable],[16n,12n,28n,0n]);
    const result = {mode,...f.pins,treasury,payment:receiver,balances,refunded:returned.amount,
      free:fresh.free,earned:fresh.earned,paid:fresh.paid};
    console.log('REVENUE_RECEIPTS '+JSON.stringify(result,(_,v)=>typeof v==='bigint'?String(v):v));
  } finally { await rm(dir,{recursive:true,force:true}); }
}
