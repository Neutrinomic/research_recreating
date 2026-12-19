// Reproduce the single-snapshot walkthrough over the local launcher.
// The test has no publisher, timer or venue-service interface.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const desk=spawn(process.execPath,['exchange/test/desk.mjs','--port','0','--prices',...process.argv.slice(2)],
  {cwd:new URL('../../',import.meta.url),stdio:['ignore','pipe','inherit']});
const done=once(desk,'close'),stop=setTimeout(()=>desk.kill('SIGTERM'),90_000);
try {
  let origin;
  for await (const line of createInterface({input:desk.stdout})){
    const match=/^Local ICRC desk at (http:\/\/127\.0\.0\.1:[0-9]+)$/.exec(line);
    if(match){origin=match[1];break;}
  }
  assert.ok(origin,'Local desk did not start');
  const get=async(path,options={})=>{
    const response=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(10000),...options});
    const result=await response.json();
    assert.equal(response.status,200,result.error);
    return result;
  };
  const {session}=await get('/session');
  assert.ok(session);
  const post=item=>get('/api',{method:'POST',headers:{origin,'content-type':'application/json',
    'x-desk-session':session},body:JSON.stringify(item)});
  const mark=async()=>(await post({type:'prices',market:1})).mark;
  const first=await mark();
  assert.equal(first.published,'1');
  const expires=String(BigInt(first.now_ns)+600_000_000_000n);
  for(const [user,token,amount] of [['Alice',0,'200000000'],['Bo',1,'200000']]){
    const r=await post({type:'push',user,key:'41',token,amount,expires});
    assert.deepEqual([r.code,r.tx.status,r.tx.amount],[0,4,amount]);
  }
  const user='Alice',key='44';
  assert.equal((await post({type:'order',user:'Bo',key:'43',token:1,amount:'100000',
    price:'6050000000000',kind:0,side:1,deadline:'0'})).code,0);
  assert.equal((await post({type:'stagePage',user,before:'0'})).stall,true);
  const review=await mark(),deadline=String(BigInt(review.now_ns)+30_000_000_000n);
  const bid={type:'stage',user,key,asset:1,side:0,policy:'limit',stall:true,
    amount:'200000',price:'7200000000000',epoch:review.epoch,deadline};
  const held=await post(bid);
  assert.deepEqual([held.code,held.receipt.status,held.receipt.reserved],[0,49,'144144000']);
  const lookup=async()=>(await post({type:'stageStatus',user,key})).receipt;
  await delay(15100);
  let r=await lookup();
  for(let i=0;r.status===49 && i<20;i++){await delay(100);r=await lookup();}
  assert.deepEqual([r.status,r.source,r.mark,r.price,r.round,r.order_id,r.deadline_ns],
    [50,3,'6000000000000',bid.price,'1','2',deadline]);
  assert.ok(BigInt(r.final_ns)-BigInt(r.created_ns)>=15_000_000_000n);
  assert.deepEqual([r.order.price,r.order.filled,r.order.remaining,r.order.held,r.gross,r.fee],
    ['6120000000000','100000','100000','61261200','60500000','60500']);
  const history=()=>post({type:'history',user});
  const wallets=async()=> (await history()).assets.slice(0,2).map(a=>[a.free,a.held,a.locked]);
  assert.deepEqual(await wallets(),[['78178300','61261200','0'],['100000','0','0']]);
  const cancel={type:'cancelReleased',user,key,orderId:r.order_id};
  assert.equal((await post({...cancel,orderId:'1'})).code,16);
  assert.deepEqual(await lookup(),r);
  const closed=await post(cancel);
  assert.equal(closed.code,0);
  assert.deepEqual(closed.receipt,{...r,order:{...r.order,held:'0',status:3}});
  assert.deepEqual(await post(cancel),closed);
  assert.deepEqual(await wallets(),[['139439500','0','0'],['100000','0','0']]);
  assert.equal((await history()).markets[0].fills.length,1);
  assert.equal((await mark()).published,'1');
  console.log(JSON.stringify({source:r.source,submitted:r.price,effective:r.order.price,
    returned:r.order.held,order:r.order_id,fills:1}));
}finally{
  clearTimeout(stop);
  desk.kill('SIGTERM');
  assert.equal((await done)[0],0);
}
