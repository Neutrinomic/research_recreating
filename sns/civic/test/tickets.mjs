// Exercise the complete public swap against installed local ledgers.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {setup,UNIT} from './harness.mjs';
import {key,subaccount,submitBatch,waitForSettlements,reachManualClose} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';

export const source=Array.from({length:32},(_,i)=>i+11);
export async function ticketSetup(ctx,options={}){
  const env=await setup(ctx,{count:7,...options});
  const {config:c,pic,call,outsider,transfer,balance}=env;
  const act=(who,...args)=>call('swap',who,...args);
  const admin=(...args)=>act(outsider,...args);
  const open=who=>act(who,'get_open_ticket');
  const held=who=>balance(c.icp,c.swap,subaccount('swap',who));
  const deposit=(who,gross)=>transfer(c.icp,who,c.swap,subaccount('swap',who),gross);
  const quote=who=>act(who,'bid_quote');
  const issue=(who,n,sub=null)=>act(who,'new_sale_ticket',n,sub);
  const count=async()=> (await admin('history_capacity',2)).some;
  async function refund(who,gross) {
    const wallet=await balance(c.icp,who);
    assert.equal(await held(who),gross);
    const run=await act(who,'refund');
    await pic.tick(40);
    const r=(await admin('payment_status',run)).some;
    assert.equal(r.status,'Confirmed');
    const p=(await admin('payment',r.operation_id)).some;
    assert.equal(p.gross,gross);
    assert.equal(p.fee,c.icp_fee);
    assert.equal(key(p.to),key(who));
    assert.equal(key(p.from),key(subaccount('swap',who)));
    assert.equal(p.block.some,r.block.some);
    assert.equal(await balance(c.icp,who),wallet+gross-c.icp_fee);
    assert.equal(await held(who),0n);
    await assert.rejects(act(who,'refund'),/empty|above fee/);
    return p.block.some;
  }
  async function batch(rows){
    const wire=ctx.baseline.wire;
    const replies=await submitBatch(pic,rows.map(([sender,name,...args])=>({
      canisterId:c.swap,sender,method:wire[name].methodName,payload:wire[name].encodeRequest(args)})));
    return replies.map((reply,i)=>wire[rows[i][1]].decodeResponse(reply));
  }
  return {...env,admin,act,open,held,deposit,quote,issue,count,refund,batch};
}

async function commit(ctx){
  const e=await ticketSetup(ctx);
  const {act,open,quote,issue,count,admin,buyers,deposit,batch,held,refund,pic,balance,config:c}=e;
  const [a,b,d,f,last,late,forgotten]=buyers;
  await assert.rejects(issue(a,UNIT),/not open/);
  await assert.rejects(open(a),/not open/);
  await admin('open_sale');
  const start=await count();
  await assert.rejects(issue(Principal.anonymous(),UNIT),/authentication/);
  await assert.rejects(open(Principal.anonymous()),/authentication/);
  await assert.rejects(e.call('governance',a,'get_open_ticket'),/role/);
  for(const amount of [0n,c.min_bid-1n,c.max_bid+1n,2n**64n-1n])
    await assert.rejects(issue(a,amount),/request/);
  for(const n of [0,31,33])await assert.rejects(issue(a,UNIT,{some:source.concat(4).slice(0,n)}),/32 bytes/);
  assert.deepEqual(await count(),start);
  const {new_sale_ticket:create,get_open_ticket:get}=ctx.baseline.wire;
  assert.ok(create.encodeRequest([UNIT,{some:source}]).byteLength<=1024);
  const t=await issue(a,UNIT,{some:source});
  const raw=await pic.queryCall({canisterId:c.swap,sender:a,method:get.methodName,arg:get.encodeRequest([])});
  assert.ok(raw.byteLength>0 && raw.byteLength<=1024);
  assert.deepEqual(get.decodeResponse(raw).ok.some,t);
  assert.equal(t.ticket_id,0n);
  assert.equal(t.creation_time/1000000000n,c.opens);
  assert.equal(key(t.owner),key(a));
  assert.deepEqual([...t.subaccount.some],source);
  assert.equal(t.amount_icp_e8s,UNIT);
  assert.equal(await open(b),null);
  assert.equal(await act(b,'notify_payment_failure',t.ticket_id),null);
  assert.deepEqual((await open(a)).some,t);
  assert.equal((await admin('sale')).buyers,0n);
  assert.equal((await count()).reserved,start.reserved+1n);
  await assert.rejects(issue(a,UNIT),/ticket exists/);
  await deposit(a,UNIT/2n);
  const before=await count();
  const q=await quote(a);
  assert.equal(q.escrow,UNIT/2n);
  assert.equal(q.shortfall,UNIT/2n);
  assert.equal(q.possible_increase,0n);
  assert.deepEqual(q.ticket.some,t);
  await assert.rejects(act(a,'confirm_bid'),/below the current ticket/);
  await assert.rejects(act(a,'confirm_ticket',0n),/below the current ticket/);
  assert.deepEqual(await count(),before);
  await deposit(a,UNIT/2n);
  const pair=await batch([[a,'confirm_ticket',0n],[a,'confirm_ticket',0n]]);
  // Two independent ingress requests refer to one ticket. Only one can consume it.
  assert.equal(pair.filter(x=>x.ok===UNIT).length,1);
  assert.equal(pair.filter(x=>x.err?.includes('ticket changed')).length,1);
  assert.equal(await open(a),null);
  assert.equal((await count()).written,before.written+1n);
  assert.equal((await count()).reserved,5n);
  await assert.rejects(issue(a,2n*UNIT+1n),/request/);
  const next=await issue(a,UNIT);
  assert.equal(next.ticket_id,1n);
  assert.equal(await act(a,'confirm_bid'),UNIT);
  assert.deepEqual((await open(a)).some,next);
  await deposit(a,UNIT/2n);
  assert.equal((await quote(a)).shortfall,UNIT/2n);
  await assert.rejects(act(a,'confirm_bid'),/below the current ticket/);
  assert.deepEqual((await act(a,'notify_payment_failure',next.ticket_id)).some,next);
  assert.equal(await held(a),UNIT+UNIT/2n);
  const replacement=await issue(a,UNIT);
  await assert.rejects(act(a,'notify_payment_failure',next.ticket_id),/changed/);
  await assert.rejects(act(a,'confirm_ticket',next.ticket_id),/changed/);
  assert.deepEqual((await open(a)).some,replacement);
  await deposit(a,UNIT);
  assert.equal((await quote(a)).possible_increase,UNIT+UNIT/2n);
  assert.equal(await act(a,'confirm_ticket',replacement.ticket_id),5n*UNIT/2n);
  for(const who of [b,d]) {
    await deposit(who,c.max_bid);
    assert.equal(await act(who,'confirm_bid'),c.max_bid);
  }
  const lastTicket=await issue(last,2n*UNIT);
  const paid=await issue(late,UNIT,{some:source});
  await deposit(late,UNIT);
  await deposit(forgotten,UNIT);
  await issue(forgotten,UNIT);
  await deposit(f,3n*UNIT);
  assert.equal(await act(f,'confirm_bid'),3n*UNIT);
  assert.equal((await admin('sale')).raised,115n*UNIT/10n);
  assert.equal((await issue(e.outsider,UNIT)).amount_icp_e8s,UNIT/2n);
  const clipped=await issue(a,UNIT/2n);
  assert.equal(clipped.amount_icp_e8s,UNIT/2n);
  await deposit(last,2n*UNIT);
  assert.equal((await quote(last)).possible_increase,UNIT/2n);
  assert.equal(await act(last,'confirm_ticket',lastTicket.ticket_id),UNIT/2n);
  assert.equal((await admin('sale')).buyers,5n);
  await assert.rejects(act(late,'confirm_ticket',paid.ticket_id),/cap|capacity/);
  assert.deepEqual((await open(late)).some,paid);
  assert.equal(await admin('close_sale'),'Committed');
  await assert.rejects(open(a),/not open/);
  assert.deepEqual((await act(late,'notify_payment_failure',paid.ticket_id)).some,paid);
  const lost=await refund(late,UNIT);
  const winners=[a,b,d,f,last];
  const runs=[];
  for(const owner of winners)runs.push(await admin('settle_buyer',owner));
  await waitForSettlements(pic,admin,winners,runs);
  assert.equal(await balance(c.icp,c.governance),c.cap-5n*c.icp_fee);
  assert.equal(await admin('launch'),null);
  await e.advance(61n);
  await pic.tick(40);
  assert.equal(await act(a,'notify_payment_failure',clipped.ticket_id),null);
  const refunds=new Set([lost,await refund(forgotten,UNIT),await refund(last,3n*UNIT/2n)]);
  assert.equal(refunds.size,3);
  assert.equal((await admin('sale')).phase,'Live');
  assert.equal(await balance(c.icp,late,source),0n);
  const kinds=[];
  const h=await count();
  for(let i=0n;i<h.written;i+=16n){
    const page=await admin('history_page',2,i,16);
    for(const row of page.blocks){
      const bytes=Buffer.from(row.block.disclosure.value.payload);
      if(bytes[5]>=16){
        assert.equal(bytes.length,50);
        assert.equal(bytes.readBigUInt64BE(6),0n);
        assert.equal(bytes.includes(Buffer.from(source)),false);
        kinds.push(bytes[5]);
      }
    }
  }
  assert.deepEqual([...new Set(kinds)].sort(),[16,17,18,19,20]);
  await checkClosedHistories(e,ctx.baseline,[['swap',2],['swap',3]]);
  return {accepted:5,refunds:refunds.size,events:kinds.length};
}

async function abort(ctx){
  const e=await ticketSetup(ctx);
  const {act,admin,issue,deposit,held,refund,buyers:[a,b,d],config:c,pic,batch}=e;
  await admin('open_sale');
  const t=await issue(a,UNIT);
  await deposit(a,UNIT);
  await deposit(b,UNIT/2n);
  // A new ticket competes with an ordinary confirmation across its balance read.
  const [check,created]=await batch([[b,'confirm_bid'],[b,'new_sale_ticket',UNIT,null]]);
  assert.ok(created.ok);
  assert.match(check.err,/below the current ticket/);
  assert.equal((await e.open(b)).some.ticket_id,created.ok.ticket_id);
  const [pending,cancel]=await batch([[a,'confirm_ticket',t.ticket_id],[a,'notify_payment_failure',t.ticket_id]]);
  assert.ok(cancel.ok.some);
  assert.match(pending.err,/ticket changed/);
  assert.equal(await held(a),UNIT);
  const other=await issue(d,UNIT);
  await deposit(d,UNIT);
  await reachManualClose(pic,c,admin);
  await assert.rejects(act(d,'confirm_ticket',other.ticket_id),/not open/);
  await assert.rejects(issue(a,UNIT),/not open/);
  assert.equal(await admin('close_sale'),'Aborted');
  await e.advance(61n);
  await pic.tick(20);
  assert.equal((await admin('sale')).raised,0n);
  assert.equal(await act(d,'notify_payment_failure',other.ticket_id),null);
  const blocks=new Set([await refund(a,UNIT),await refund(b,UNIT/2n),await refund(d,UNIT)]);
  assert.equal(blocks.size,3);
  await checkClosedHistories(e,ctx.baseline,[['swap',2],['swap',3]]);
  return {accepted:0,refunds:3};
}

export async function seed(ctx){
  const result={committed:await commit(ctx),aborted:await abort(ctx)};
  console.log('Sale tickets verified',JSON.stringify(result));
  return result;
}
