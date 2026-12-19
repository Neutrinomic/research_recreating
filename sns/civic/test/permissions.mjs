// Exercise the complete grant matrix against the installed Council Store.
// Separate positive cases verify actual ledger, ballot and lock effects.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {DAY,UNIT} from './harness.mjs';
import {launch,at} from './sns-rewards.mjs';
import {submitBatch,key} from './launch.mjs';
import {checkClosedHistories} from './cert/history.mjs';
export {args} from './harness.mjs';
const actor=i=>Principal.selfAuthenticating(new TextEncoder().encode('rights-'+i));
export const all=Array.from({length:10},(_,i)=>i+1);
const fee={tag:'ChangeFee',value:{revision:0n,fee:2n*UNIT}};
export const cmd=(tag,value=null)=>({tag,value});
export async function together(ctx,env,rows){
  const wire=ctx.baseline.wire;
  const raw=await submitBatch(env.pic,rows.map(([sender,name,...args])=>({sender,canisterId:env.config.governance,
    method:wire[name].methodName,payload:wire[name].encodeRequest(args.map(x=>x instanceof Principal?x.toUint8Array():x))})));
  return raw.map((r,i)=>wire[rows[i][1]].decodeResponse(r));
}
export function helpers(env){
  const {as,read}=env;
  const grants=async (p,n)=>(await as(p,'neuron_permissions',n))?.some;
  const add=(p,n,r,target,rights)=>as(p,'add_neuron_permissions',n,r,target,rights);
  const remove=(p,n,r,target,rights)=>as(p,'remove_neuron_permissions',n,r,target,rights);
  const clear=(p,n,r)=>as(p,'revoke_all_neuron_permissions',n,r);
  const list=(p,after=0n,limit=128)=>as(p,'delegated_neurons',after,limit);
  const history=async chain=>(await read('history_capacity',chain)).some;
  const row=async n=>(await read('get_neuron',n)).some;
  return {grants,add,remove,clear,list,history,row};
}

async function matrix(ctx) {
  const env=await launch(ctx,{count:4});
  const {as,read,call,id,buyers:[o,b,c,d],outsider:a}=env;
  const {grants,add,remove,clear,list,history,row}=helpers(env);
  const n=id(o),m=id(b);
  const start=await history(1);
  const snapshot=async()=>[await grants(o,n),await history(1),await history(3),await list(a),await row(n),await read('stats')];
  async function refuse(work,why){
    const was=await snapshot();
    await assert.rejects(work(),why);
    assert.deepEqual(await snapshot(),was);
  }
  assert.equal(await grants(a,n),undefined);
  await assert.rejects(call('root',o,'neuron_permissions',n),/role/);
  await refuse(()=>add(a,n,0n,a,[2]),/manager/);
  await refuse(()=>add(o,n,0n,o,all),/permanent/);
  for(const p of [Principal.anonymous(),Principal.managementCanister()])await refuse(()=>add(o,n,0n,p,[2]),/invalid/);
  for(const bits of [[],[0],[1,11],[-1],all.concat(10)])await refuse(()=>add(o,n,0n,a,bits),/permission/);
  assert.equal(await add(o,n,0n,a,[10,10]),1n);
  const first=await history(1);
  assert.equal(await add(o,n,1n,a,[10]),1n);
  assert.deepEqual(await history(1),first);
  await refuse(()=>remove(o,n,1n,a,[10,10]),/duplicate/);
  await refuse(()=>remove(o,n,1n,a,[10,5]),/not held/);
  await refuse(()=>add(a,n,1n,b,[3,4,5]),/manager/);
  await refuse(()=>remove(a,n,1n,o,[3]),/permanent/);
  await refuse(()=>clear(a,n,1n),/owner/);
  await refuse(()=>add(o,n,0n,c,[1]),/stale/);
  const pair=await together(ctx,env,[[a,'add_neuron_permissions',n,1n,b,[3,4,10]],[a,'add_neuron_permissions',n,1n,b,[3,4,10]]]);
  assert.equal(pair.filter(x=>x.ok===2n).length,1);
  assert.equal(pair.filter(x=>x.err?.includes('stale')).length,1);
  assert.equal(await remove(o,n,2n,a,[10]),3n);
  assert.deepEqual(await list(a),[]);
  assert.deepEqual(await list(b),[n]);
  assert.equal(await add(b,n,3n,b,[3,4]),3n);
  assert.equal(await add(b,n,3n,a,[4]),4n);
  assert.equal(await add(o,n,4n,c,[2]),5n);
  assert.equal(await add(c,n,5n,c,all),6n);
  assert.equal(await add(c,n,6n,d,all),7n);
  await refuse(()=>add(o,n,7n,actor(5),[1]),/five principals/);
  assert.equal(await add(c,n,7n,b,all),8n);
  assert.equal(await add(c,n,8n,a,all),9n);
  assert.equal((await grants(o,n)).principal_count,5);
  for(const r of (await grants(o,n)).grants)assert.deepEqual(r.permissions,all);
  assert.equal((await history(1)).reserved,start.reserved+40n);
  const api=ctx.baseline.wire.neuron_permissions;
  const bytes=await env.pic.queryCall({canisterId:env.config.governance,sender:o,method:api.methodName,arg:api.encodeRequest([n])});
  assert.deepEqual(api.decodeResponse(bytes).some,await grants(o,n));
  assert.ok(bytes.byteLength>0 && bytes.byteLength<1024);
  await refuse(()=>clear(c,n,9n),/owner/);
  assert.equal(await clear(o,n,9n),10n);
  assert.equal((await history(1)).reserved,start.reserved);
  for(const p of [a,b,c,d])assert.deepEqual(await list(p),[]);
  assert.equal(await add(o,n,10n,a,all),11n);
  assert.equal(await add(b,m,0n,a,[4]),1n);
  assert.deepEqual(await list(a,0n,1),[n,m].sort((a,b)=>a<b?-1:1).slice(0,1));
  assert.deepEqual(await list(a,n<m?n:m),[n<m?m:n]);
  await assert.rejects(as(a,'configure_as_delegate',m,1n,cmd('Start')),/missing/);
  await assert.rejects(as(a,'start_dissolving_neuron',n),/owner/);
  await assert.rejects(as(a,'set_neuron_motion_key',n,0n,{some:c}),/owner/);
  assert.equal(await clear(o,n,11n),12n);
  await clear(b,m,1n);
  await as(o,'set_neuron_motion_key',n,0n,{some:a});
  const poll=await env.publish(c);
  const attempts=[
    [1,'configure_as_delegate',cmd('Start')],[1,'configure_as_delegate',cmd('Stop')],
    [1,'configure_as_delegate',cmd('Timestamp',{timestamp:1n})],
    [1,'configure_as_delegate',cmd('Increase',{additional:1,delay:1n,unlock:0n,since:0n,relock:false})],
    [1,'auto_stake_as_delegate',true,0n],
    [3,'propose_as_delegate','Unauthorized',fee],
    [3,'propose_metadata_as_delegate','Unauthorized',{revision:0n,name:{some:'Civic'},logo:null,url:null,description:null}],
    [4,'vote_as_delegate',poll,true],[4,'vote_metadata_as_delegate',poll,Array(32).fill(1),true],
    [4,'configure_as_delegate',cmd('Follow',{followee:m})],
    [5,'disburse_as_delegate',null,0n,null],[6,'split_as_delegate',20n*UNIT,116n],
    [7,'merge_maturity_as_delegate',50,0n,100n*UNIT],[8,'disburse_maturity_as_delegate',25,0n,null],
    [9,'stake_maturity_as_delegate',25,0n],
  ];
  let rev=12n,denied=0;
  for(const right of [0,...all]){
    if(right)rev=await add(o,n,rev,a,[right]);
    const was=await snapshot();
    const rows=attempts.filter(([required])=>required!==right).map(([,name,...args])=>[a,name,n,rev,...args]);
    const replies=await together(ctx,env,rows);
    for(const result of replies){assert.match(result.err,/missing neuron permission/);denied++;}
    assert.deepEqual(await snapshot(),was);
    assert.equal(Boolean((await as(a,'delegated_maturity',n))?.some),[1,7,8,9].includes(right));
    if(right)rev=await clear(o,n,rev);
  }
  assert.equal(denied,150);
  await as(a,'vote_motion',poll,n,1n,true);
  await as(o,'set_neuron_motion_key',n,1n,null);
  await as(b,'vote',poll,true);
  assert.equal((await env.proposal(poll)).status,'Adopted');
  assert.equal((await history(1)).reserved,start.reserved);
  await checkClosedHistories(env,ctx.baseline,[['governance',1]]);
  return {denied,bytes:bytes.byteLength,principals:5};
}

async function voting(ctx){
  const env=await launch(ctx,{count:4});
  const {as,read,buyers:[o,b,c,d],outsider:a,id,proposal,pic}=env;
  const {add,clear,history}=helpers(env);
  const n=id(o),m=id(b);
  await add(o,n,0n,a,[3,4]);
  await add(b,m,0n,a,[4]);
  const first=await as(a,'propose_as_delegate',n,1n,'First fee proposal',fee);
  // Publication is deferred. Its original signer survives revocation.
  await clear(o,n,1n);
  await read('continue_roll',first,0n);
  assert.equal((await proposal(first)).supporters,1n);
  await as(a,'vote_as_delegate',m,1n,first,true);
  const after=await proposal(first);
  assert.equal(after.supporters,1n);
  assert.equal(after.yes,after.total/2n);
  await assert.rejects(as(b,'vote',first,true),/already voted/);
  await clear(b,m,1n);
  await add(b,m,2n,a,[4]);
  const second=await as(c,'propose','Independent support',fee);
  await read('continue_roll',second,0n);
  await assert.rejects(as(a,'vote_as_delegate',m,1n,second,true),/stale/);
  await as(a,'vote_as_delegate',m,3n,second,true);
  assert.equal((await proposal(second)).supporters,2n);
  await clear(b,m,3n);
  assert.equal((await proposal(second)).supporters,2n);
  await at(pic,(await proposal(second)).deadline+2n);
  assert.equal(await read('finalize',first),'Rejected');
  assert.equal(await read('finalize',second),'Adopted');
  await env.advance(DAY+1n);
  await read('execute_fee',second);
  assert.equal((await read('stats')).fee,2n*UNIT);
  assert.equal((await read('member',o)).some.fees,UNIT);
  const patch={revision:0n,name:{some:'Shared Council'},description:null,url:null,logo:null};
  await add(o,n,2n,a,[3]);
  await add(b,m,4n,a,[4]);
  const third=await as(a,'propose_metadata_as_delegate',n,3n,'Checked profile',patch);
  await read('continue_roll',third,0n);
  const decision=async()=> (await read('decision',third)).some;
  const digest=(await decision()).action.value.digest;
  const altered=[...digest];altered[0]^=1;
  await assert.rejects(as(a,'vote_metadata_as_delegate',m,5n,third,altered,true),/digest|commitment/);
  await as(a,'vote_metadata_as_delegate',m,5n,third,digest,true);
  assert.equal((await decision()).supporters,1n);
  const end=(await decision()).deadline;
  await at(pic,end-1n);
  await as(d,'vote_metadata',third,id(d),digest,true);
  assert.ok((await decision()).deadline>end);
  await at(pic,(await decision()).deadline);
  assert.equal(await read('finalize',third),'Adopted');
  await env.advance(DAY);
  await read('execute_metadata',third,digest);
  assert.equal((await read('get_metadata')).name.some,'Shared Council');
  await clear(o,n,3n);
  await clear(b,m,5n);
  assert.equal((await history(1)).reserved,0n);
  await checkClosedHistories(env,ctx.baseline,[['governance',1]]);
  return {single:'Rejected',independent:'Executed',reviewed:'Executed'};
}
export async function seed(ctx){
  const result={matrix:await matrix(ctx),voting:await voting(ctx)};
  console.log('Neuron permissions verified',JSON.stringify(result));
  return result;
}
