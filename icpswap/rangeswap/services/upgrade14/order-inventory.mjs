// Read-only joins across the global book, position locks, placement archive,
// per-owner projections and exits. All amounts are in raw ledger units.
import assert from 'node:assert/strict';
import {joinSqrt, sqrtAtTick} from '../../test/wallet/prices.mjs';

const Q = 1n << 96n, WORD = 1n << 64n;
const RESTING = 1, SELECTED = 2, FILLED = 3, CANCELED = 4, EXECUTING = 5, FAILED = 6, DISABLED = 7;
const PLACE = 7, CANCEL = 8, EXECUTE = 9;
const hex = raw => Buffer.from(raw).toString('hex');
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const time = (a,b) => compare(a.placed,b.placed) || compare(a.order,b.order);
const rank = (a,b) => compare(a.limit,b.limit) || time(a,b);
const far = (p,tick) => p.upper_order ? tick >= p.upper : tick < p.lower;

function amount(words) {
  assert.ok(words.length===2 && words.every(x=>typeof x==='bigint' && x>=0n && x<WORD),
    'order liquidity words');
  const value=words[0]+words[1]*WORD;
  assert.ok(value>0n,'empty order liquidity');
  return value;
}

// Floor both amounts independently. Current principal can be two-sided even
// though the original single-sided input was frozen at the placement edge.
export function principal({lower,upper}, liquidity, price) {
  const a=sqrtAtTick(lower), b=sqrtAtTick(upper);
  assert.ok(a<b,'inverted order range');
  const x=price<a?a:price>b?b:price;
  const l=amount(liquidity);
  return {amount0:l*Q*(b-x)/(b*x), amount1:l*(x-a)/Q};
}
function original(p,liquidity) {
  return principal(p,liquidity,sqrtAtTick(p.upper_order?p.lower:p.upper));
}

function liveRow(p,market,same) {
  const {id:position,order,lower,upper,upper_order,placed,limit}=p;
  assert.ok(order>0n && placed>0n && market.orders,'invalid resting order');
  assert.ok(upper_order ? lower<limit && limit<=upper : lower<=limit && limit<upper,
    'invalid resting limit');
  assert.ok(!far(p,market.tick),'converted order needs worker review');
  const value=principal(p,p.liquidity,joinSqrt(market.sqrt));
  same({amount0:p.principal0,amount1:p.principal1},value,'current order principal');
  const {amount0:input0,amount1:input1}=original(p,p.liquidity);
  return {position,order,upper_order,lower,upper,limit,placed,input0,input1};
}
export function bookOf(positions,market,same) {
  const book={enabled:market.orders,lower:[],upper:[]};
  const ids=new Set();
  for(const p of positions) {
    assert.ok(![SELECTED,EXECUTING].includes(p.state),'drain order queue before inventory');
    assert.ok([0,RESTING,DISABLED,FAILED].includes(p.state),'unrecognized position lock');
    if(!p.state) {
      assert.equal(p.order,0n,'unexpected unlocked order');
      continue;
    }
    assert.ok(p.order>0n && !ids.has(p.order),'duplicate or absent order ID');
    ids.add(p.order);
    if(p.state===RESTING) book[p.upper_order?'upper':'lower'].push(liveRow(p,market,same));
  }
  assert.ok(book.upper.length+book.lower.length<=64,'order capacity');
  book.upper.sort(rank);
  book.lower.sort((a,b)=>rank(b,a));
  return book;
}

function checkPlacement(record,op,owner,live,same) {
  const info=record.liquidity?.some, c=info?.commit?.some, m=record.market?.some;
  assert.ok(c && m,'order placement needs original commit');
  const {position,order,created,status}=op;
  const {lower,upper,upper_order,placed,limit}=c;
  assert.equal(hex(c.owner),hex(owner),'placement owner');
  assert.ok(position>0n && order>0n && placed===created && placed>0n,'placement identity');
  assert.equal(op.order_state,RESTING,'placement state');
  assert.equal(op.automatic,false);
  assert.ok(status.settled && status.output.gross===0n && status.refund.gross===0n,'placement payout');
  same(op.limit,{some:limit},'placement limit');
  assert.equal(info.limit,limit,'placement command');
  assert.ok(upper_order ? m.tick<lower && lower<limit && limit<=upper :
    m.tick>upper && lower<=limit && limit<upper,'placement tick or limit');
  same(c.before,c.after,'placement changed liquidity');
  const input=original(c,c.before);
  same(c.order_input,{some:input},'original order input');
  same(c.value_before,{some:input},'original position value');
  same(principal(c,c.before,joinSqrt(m.sqrt)),input,'placement price');
  if(live) {
    const row={lower,upper,upper_order,placed,limit};
    for(const k of Object.keys(row)) assert.equal(live[k],row[k],'locked position '+k);
    same(live.liquidity,c.before,'locked position liquidity');
  }
  return c;
}

function checkExit(record,op,placed,same) {
  const info=record.liquidity?.some, c=info?.commit?.some, m=record.market?.some;
  assert.ok(c && m,'order exit needs original commit');
  const executed=op.op===EXECUTE;
  assert.equal(op.automatic,executed,'order exit actor');
  assert.equal(op.order_state,executed?FILLED:CANCELED,'terminal order state');
  assert.equal(info.order_arg,op.order,'exit order ID');
  for(const key of ['owner','lower','upper','limit','placed','upper_order','order_input']) {
    same(c[key],placed[key],'exit binding '+key);
  }
  same(c.before,placed.before,'exit liquidity');
  same(c.after,[0n,0n],'incomplete order exit');
  if(executed) assert.ok(far(c,m.tick),'execution before far boundary');
  const value=principal(c,c.before,joinSqrt(m.sqrt));
  same(c.value_before,{some:value},'order exit value');
  same({amount0:c.principal0,amount1:c.principal1},value,'order exit principal');
  same([op.status.output.gross,op.status.refund.gross],
    [value.amount0+c.income0,value.amount1+c.income1],'order exit gross');
}

async function orderReceipt(read,op,same) {
  const {status,position,order,order_state:state}=op;
  same(await read('operation',status.id),status,'order operation');
  same(await read('liquidity_receipt',status.id),
    {position,order,state,paid0:status.output.gross,paid1:status.refund.gross},'order receipt');
}

async function ownerHistory(read,account,byPosition,records,placements,same) {
  const {owner,rows}=account;
  const exits=new Map(),events=new Map(),current=new Set();
  for(const {operation:op,transaction} of rows) {
    if(op.op!==CANCEL && op.op!==EXECUTE) continue;
    assert.ok(!exits.has(op.order),'multiple order exits');
    exits.set(op.order,{op,transaction});
  }
  for(const {operation:op,transaction} of rows) {
    if(op.op!==PLACE) continue;
    const {position,order,status}=op;
    assert.ok(!placements.has(order),'duplicate order placement');
    placements.add(order);
    const p=byPosition.get(position);
    const match=p && hex(p.owner)===hex(owner) && p.order===order ? p : null;
    const live=match?.state===RESTING ? match : null;
    const placed=checkPlacement(records.get(transaction),op,owner,live,same);
    await orderReceipt(read,op,same);
    if(live) current.add(order);
    const exit=exits.get(order);
    if(exit) {
      assert.ok(!p && exit.op.position===position && exit.op.status.id>status.id,'order exit identity');
      checkExit(records.get(exit.transaction),exit.op,placed,same);
      await orderReceipt(read,exit.op,same);
      exits.delete(order);
    }
    const result=exit ? {request:exit.op.status.id,position,state:exit.op.order_state} :
      {request:0n,position:0n,state:0};
    same(await read('order_result',order),result,'order result');
    events.set(status.id,{placement:status.id,position,order,limit:placed.limit,
      state:exit?{some:result.state}:match?{some:match.state}:null,
      exit:exit?{some:result.request}:null,settled:exit?.op.status.settled??false});
  }
  assert.equal(exits.size,0,'order exit missing placement');
  // The cursor advances by scanned requests even when this page has no orders.
  for(let offset=0;;offset+=32) {
    const after=offset?rows[offset-1].operation.status.id:0n;
    const values=rows.slice(offset,offset+32).map(r=>events.get(r.operation.status.id)).filter(Boolean);
    const next=offset+32<rows.length?{some:rows[offset+31].operation.status.id}:null;
    same(await read('order_history',after,32),{rows:values,next},'order history');
    if(!next) break;
  }
  return current;
}

// The reconciled public rows, original operations and archive are already
// part of the frozen business digest. Keep the extra failure fields as well.
export async function orderInventory({as,people,accounts,lp,receipts,market,same}) {
  const {positions,orders}=lp;
  const byPosition=new Map(positions.map(p=>[p.id,p]));
  const expected=bookOf(positions,market,same);
  same(orders,expected,'public resting orders');
  const records=new Map(receipts.rows.map(r=>[r.transaction,r.record]));
  const placements=new Set(), failures=[];
  for(const [index,account] of accounts.entries()) {
    const read=as(people[index]);
    const owned=p=>hex(p.owner)===hex(account.owner);
    const mine=r=>owned(byPosition.get(r.position));
    const upper=expected.upper.filter(mine), lower=expected.lower.filter(mine);
    same(await read('limit_orders',true),{enabled:market.orders,lower,upper},'owner resting orders');
    const newest=[...upper,...lower].sort((a,b)=>time(b,a));
    same(await read('sorted_user_limit_orders'),newest,'newest orders');
    const failed=positions.filter(p=>owned(p)&&p.state===FAILED).sort((a,b)=>compare(a.order,b.order));
    const progress=await read('failed_limit_orders');
    assert.equal(progress.length,failed.length,'failed order count');
    for(const [i,p] of failed.entries()) {
      const {attempts,retry_at,...row}=progress[i];
      same(row,{position:p.id,order:p.order,state:FAILED,limit:p.limit,placed:p.placed,
        upper_order:p.upper_order,remaining:p.liquidity},'failed order');
      failures.push({owner:p.owner,order:p.order,attempts,retry_at});
    }
    const current=await ownerHistory(read,account,byPosition,records,placements,same);
    assert.ok(current.size===newest.length && newest.every(o=>current.has(o.order)),
      'live order missing original placement');
  }
  return failures;
}
