// Exercise the real test-only launcher and gateway. The host owns the
// clock and publishers. No test code sets a round or selects the mark.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {replacementResponse} from '../../exchange/client/replacement.mjs';

const cwd=fileURLToPath(new URL('../../',import.meta.url));
const app=spawn(process.execPath,['operations/staged-desk.mjs','--port','0','--guard',...process.argv.slice(2)],
  {cwd,stdio:['ignore','pipe','inherit']});
const done=once(app,'close');
const stop=setTimeout(()=>app.kill('SIGTERM'),90_000);
const expect=(row,fields)=>{
  for(const [key,value] of Object.entries(fields))assert.deepEqual(row[key],value,key);
};
let report;
try {
  let origin;
  for await (const line of createInterface({input:app.stdout})){
    const match=/^Local ICRC desk at (http:\/\/127\.0\.0\.1:[0-9]+)$/.exec(line);
    if(match){origin=match[1];break;}
  }
  assert.ok(origin,'Guarded desk did not start');
  const request=(path,options={})=>fetch(origin+path,{
    redirect:'error',signal:AbortSignal.timeout(15_000),...options,
  });
  const sessionReply=await request('/session');
  assert.equal(sessionReply.status,200);
  const {session,priceGuard}=await sessionReply.json();
  assert.ok(session&&priceGuard===true);
  async function post(item,status=200){
    const response=await request('/api',{method:'POST',body:JSON.stringify(item),
      headers:{origin,'content-type':'application/json','x-desk-session':session}});
    const reply=await response.json();
    assert.equal(response.status,status,item.type+' '+(reply.error||response.status));
    return reply;
  }
  const user='Alice';
  const levels=['0','6000000000000','300000000000','750000000','15000000000'];
  const quote=(price,asset=1)=>post({type:'priceGuard',user,asset,side:0,price});
  for(let asset=1;asset<=4;asset++){
    const price=levels[asset],q=await quote(price,asset);
    expect(q,{code:0,rule:2,conversion:1,source:1,asset,side:0,mark:price,price,touch:'0',epoch:'1'});
    assert.ok(BigInt(q.round)>0n);
  }
  const read=()=>post({type:'read',user,market:1,token:0,refresh:false});
  const first=await read();
  expect(first.guard,{asset:1,price:'1',rule:2,code:25,conversion:1,mark:levels[1]});
  const scope={user,principal:first.principal,exchange:first.exchange};
  for(const item of [{type:'enable_test_price_guard',epoch:'1'},
    {type:'priceGuard',asset:1,side:0,price:levels[1],round:'1'},
    {type:'priceGuard',asset:1,side:0,price:'02'}]){
    await post({user,...item},400);
  }
  const expires=String(BigInt(first.guard.now_ns)+600_000_000_000n);
  const funded=await post({type:'push',user,key:'1',token:0,amount:'500000000',expires});
  expect(funded,{code:0});
  expect(funded.tx,{asset:0,status:4,amount:'500000000'});
  const amount='100000',deadline='0',token=1,side=0;
  const bid={type:'order',user,token,side,kind:0,key:'2',amount,deadline};
  expect(await post({...bid,key:'10',price:'59999999999'}),{code:25});
  expect(await post({...bid,price:'5000000000000'}),{code:0});
  const parent=(await read()).book.orders[0];
  expect(parent,{key:'2',status:1,held:'50050000'});
  const approve=(old,key,q)=>{
    const {price,rule,conversion,epoch,round,mark,touch}=q;
    return {type:'replace',...scope,token,side,oldKey:old.key,oldId:old.id,amount,price,deadline,
      key,rule,conversion,epoch,round,mark,touch};
  };
  const recover=item=>post({...item,type:'replacementStatus'});
  const preview=await quote('5500000000000');
  const old=approve(parent,'3',preview);
  await wait(10100);
  const changed=await post(old);
  assert.deepEqual(changed,{code:23,cancelled:false,placed:false});
  assert.deepEqual(replacementResponse(old,scope,await recover(old),changed),changed);
  assert.deepEqual((await read()).book.orders[0],parent);
  const fresh=await quote(old.price);
  assert.ok(BigInt(fresh.round)>BigInt(preview.round));
  const ok=approve(parent,'4',fresh),ack=await post(ok),decision=await recover(ok);
  assert.deepEqual(ack,{code:0,cancelled:true,placed:true});
  assert.deepEqual(replacementResponse(ok,scope,decision,ack),ack);
  assert.deepEqual(decision.evidence,{...fresh,now_ns:decision.receipt.when_ns});
  expect(decision.related.order,{status:3,held:'0'});
  expect(decision.order,{key:'4',status:1,held:'55055000'});
  const high=await quote('600000000000001');
  expect(high,{code:24});
  const refused=approve(decision.order,'5',high),result=await post(refused);
  assert.deepEqual(result,{code:24,cancelled:true,placed:false});
  const last=await recover(refused);
  assert.deepEqual(replacementResponse(refused,scope,last,result),result);
  assert.deepEqual(last.evidence,{...high,now_ns:last.receipt.when_ns});
  assert.equal(last.order,null);
  expect(last.related.order,{status:3,held:'0'});
  assert.deepEqual((await recover(ok)).evidence,decision.evidence);
  expect((await read()).wallet.assets[0],{free:'500000000',held:'0',locked:'0'});
  report={profile:'guard',markets:4,advanced:true,changed:changed.code,
    placed:ack.placed,refused:result.code,returned:'500000000'};
}finally{
  clearTimeout(stop);
  app.kill('SIGTERM');
  await done;
}
assert.equal(app.exitCode,0);
console.log(JSON.stringify(report));
