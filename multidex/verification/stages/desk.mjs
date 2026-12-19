// Real HTTP through the optional PocketIC launcher. The test never publishes
// a price or calls the settlement worker, even when waiting for a receipt.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../../',import.meta.url));
const app=spawn(process.execPath,['operations/staged-desk.mjs','--port','0',...process.argv.slice(2)],
  {cwd,stdio:['ignore','pipe','inherit']});
const done=once(app,'close');
const stop=setTimeout(()=>app.kill('SIGTERM'),90_000);
const expect=(row,fields)=>{
  for(const [key,value] of Object.entries(fields))assert.deepEqual(row[key],value,key);
};
try{
  let origin;
  for await (const line of createInterface({input:app.stdout})){
    const match=/^Local ICRC desk at (http:\/\/127\.0\.0\.1:[0-9]+)$/.exec(line);
    if(match){origin=match[1];break;}
  }
  assert.ok(origin,'Staged desk did not start');
  const request=(path,options={})=>fetch(origin+path,{
    redirect:'error',signal:AbortSignal.timeout(15_000),...options,
  });
  const sessionReply=await request('/session');
  assert.equal(sessionReply.status,200);
  const {session}=await sessionReply.json();
  assert.ok(session);
  async function post(item){
    const response=await request('/api',{method:'POST',body:JSON.stringify(item),
      headers:{origin,'content-type':'application/json','x-desk-session':session}});
    const reply=await response.json();
    assert.equal(response.status,200,item.type+' '+(reply.error||response.status));
    return reply;
  }
  const book=()=>post({type:'public',market:1});
  const mark=async(market=1)=>(await post({type:'prices',market})).mark;
  const guest=await book();
  assert.deepEqual(Object.keys(guest).sort(),['asks','asset','bids','decimals','ledgers','symbol']);
  expect(guest,{asset:1,symbol:'ckBTC',bids:[],asks:[]});
  const initial=[];
  for(let market=1;market<=4;market++){
    const current=await mark(market);
    expect(current,{code:0,asset:market});
    assert.ok(BigInt(current.epoch)>0n && BigInt(current.published)>0n);
    initial.push(current);
  }

  // Both independent owners prepare a direct deposit using the same key.
  const expires=String(BigInt(initial[0].now_ns)+600_000_000_000n);
  for(const [user,token,amount] of [['Alice',0,'100000000'],['Bo',1,'200000000']]){
    const {code,tx,block}=await post({type:'push',user,key:'91',token,amount,expires});
    assert.equal(code,0);
    assert.match(block,/^\d+$/);
    expect(tx,{key:'91',kind:3,status:4,asset:token,amount,expires,block});
  }
  const ask='9500000000';
  assert.equal((await post({type:'order',user:'Bo',key:'101',token:1,amount:'100000000',
    price:ask,kind:0,side:1,deadline:'0'})).code,0);
  expect(await book(),{asks:[{price:ask,amount:'100000000'}],bids:[]});

  const review=await mark(),key='102',user='Alice';
  const deadline=String(BigInt(review.now_ns)+15_000_000_000n);
  const terms={key,asset:1,side:0,amount:'20000000',price:'10000000000',epoch:review.epoch};
  const placed=await post({type:'stage',user,...terms,deadline});
  assert.equal(placed.code,0);
  const held=placed.receipt;
  expect(held,{...terms,code:0,deadline_ns:deadline,status:1,order_id:'0',final_ns:'0',
    reserved:'20020000',gross:'0',fee:'0'});
  const cancel=await post({type:'stageCancel',user,key});
  // A new round may be due on the cancellation request itself. A completed
  // fill can win that race. The owner must never get an early refund.
  assert.ok([13,14].includes(cancel.code));
  if(cancel.receipt.status===1){
    assert.equal(cancel.code,14);
    assert.deepEqual(cancel.receipt,held);
  }else assert.equal(cancel.receipt.status,2);
  const status=()=>post({type:'stageStatus',user,key});
  assert.deepEqual(await post({type:'stageStatus',user:'Bo',key}),{code:8,receipt:null});

  // Allow the host's monotonic clock to cross a full publication interval.
  // Poll by the original owner and key. Never send another placement.
  await wait(4100);
  let result=await status();
  for(let i=0;i<20 && result.receipt?.status===1;i++){
    await wait(250);
    result=await status();
  }
  assert.equal(result.code,0);
  const fill=result.receipt;
  expect(fill,{...terms,code:0,status:2,created_ns:held.created_ns,deadline_ns:deadline,
    sequence:held.sequence,ordinal:held.ordinal,reserved:held.reserved,source:1,
    mark:'6000000000000',gross:'19000000',fee:'19000'});
  if(cancel.receipt.status===2)assert.deepEqual(cancel.receipt,fill);
  assert.ok(BigInt(fill.order_id)>0n && BigInt(fill.round)>BigInt(review.published));
  const times=[fill.created_ns,fill.dispatch_ns,fill.observed_ns,fill.applied_ns,fill.final_ns,deadline].map(BigInt);
  const [created,dispatch,observed,applied,final,expiresAt]=times;
  assert.ok(created<dispatch && dispatch<=observed && observed<=applied && applied<=final && final<expiresAt);

  // Another publication must leave exactly one execution and no buyer hold.
  await wait(4100);
  for(const previous of initial){
    const current=await mark(previous.asset);
    assert.equal(current.epoch,previous.epoch);
    assert.ok(BigInt(current.published)>BigInt(previous.asset===1?fill.round:previous.published));
  }
  assert.deepEqual(await status(),result);
  expect(await post({type:'stagePage',user,before:'0'}),{code:0,next:'0',rows:[fill]});
  const buyer=await post({type:'history',user});
  const seller=await post({type:'history',user:'Bo'});
  assert.notEqual(buyer.principal,seller.principal);
  assert.deepEqual(buyer.stages,[fill]);
  assert.deepEqual(seller.stages,[]);
  for(const [history,maker,fee] of [[buyer,false,'19000'],[seller,true,'9500']]){
    const {orders,fills}=history.markets[0];
    assert.equal(orders.length,1);
    assert.equal(fills.length,1);
    expect(fills[0],{maker,key:maker?'101':key,price:ask,amount:terms.amount,gross:fill.gross,fee,at_ns:fill.final_ns});
    assert.equal(fills[0].id,buyer.markets[0].fills[0].id);
  }
  expect(buyer.markets[0].orders[0],{id:fill.order_id,key,kind:2,status:2,held:'0',filled:terms.amount});
  const balances=h=>h.assets.slice(0,2).map(a=>[a.free,a.held,a.locked]);
  assert.deepEqual(balances(buyer),[['80981000','0','0'],['20000000','0','0']]);
  assert.deepEqual(balances(seller),[['18990500','0','0'],['100000000','80000000','0']]);
  expect(await book(),{asks:[{price:ask,amount:'80000000'}],bids:[]});
  console.log(JSON.stringify({market:guest.symbol,round:fill.round,cancel:cancel.code,
    order:fill.order_id,gross:fill.gross,fee:fill.fee,executions:buyer.markets[0].fills.length}));
}finally{
  clearTimeout(stop);
  app.kill('SIGTERM');
  const [exit]=await done;
  assert.equal(exit,0);
}
