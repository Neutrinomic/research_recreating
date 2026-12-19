import test from 'node:test';
import assert from 'node:assert/strict';
import {alice,bo,identity,assets} from './ledgers.mjs';
import {stageReplacementGateway,route,seedGuardPrices,supportsPriceGuard} from './desk.mjs';
import {supportsStageReplacement} from './stage-replace-gateway.mjs';
import {createStageGateway} from './stages.mjs';
import {checkSaleParent} from '../client/stage-replace-form.mjs';
import {assessStageReplacement} from '../client/stage-replace.mjs';

const origin='http://127.0.0.1:4174',exchange=identity(42).toText();
const owner={user:'Alice',principal:alice.toText(),exchange};
const key=(1n<<64n)-1n,old=7n,when=5_000_000_000n;
const request={type:'stageReplace',...owner,oldKey:String(old),parentId:'12',waiting:true,
  key:String(key),asset:1,side:0,amount:'100000000',price:'1100000000',epoch:'8',deadline:'20000000000',extended:false};
const query={...request,type:'stageReplaceStatus'};
const id='Alice/'+key;
const args=[old,12n,true,key,1,0,100_000_000n,1_100_000_000n,8n,20_000_000_000n,false];
const parked={code:0,cancelled:true,parked:true,key,rule:1,old_key:old,parent_id:12n,waiting:true,
  asset:1,side:0,amount:args[6],price:args[7],epoch:8n,deadline_ns:args[9],extended:false,
  sequence:15n,revision:30n,when_ns:when};
const blank={code:0,cancelled:false,parked:false,key,rule:0,old_key:0n,parent_id:0n,waiting:false,
  asset:0,side:0,amount:0n,price:0n,epoch:0n,deadline_ns:0n,extended:false,sequence:0n,revision:0n,when_ns:0n};
const child={code:0,key,asset:1,side:0,status:17,source:0,sequence:15n,ordinal:6n,epoch:8n,created_ns:when,
  deadline_ns:args[9],final_ns:0n,order_id:0n,round:0n,dispatch_ns:0n,observed_ns:0n,applied_ns:0n,
  amount:args[6],price:args[7],reserved:11_011_000n,gross:0n,fee:0n,mark:0n};
const parent={...child,key:old,status:4,sequence:12n,ordinal:4n,created_ns:1_000_000_000n,
  deadline_ns:16_000_000_000n,final_ns:when,price:1_000_000_000n,reserved:10_010_000n};
const noStage=Object.fromEntries(Object.entries(parent).map(([field,value])=>
  [field,field==='code'?8:typeof value==='number'?0:0n]));
const resting={asset:1,order:{id:12n,key:old,side:0,status:3,kind:3,route_peer:0n,
  amount:parent.amount,price:parent.price,filled:50_000_000n,remaining:50_000_000n,
  gross:5_000_000n,fee:2500n,held:0n,created_ns:1_000_000_000n,deadline_ns:0n}};
const scope={...owner,assets:assets.map(([,decimals])=>({decimals}))};
const rpc=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
const outcome=(item,reply)=>assessStageReplacement(item,rpc(reply),scope).kind;

const guardWire={price_guard:true,guard_evidence:true,replace_guarded:true,
  replace_with_stage_guarded:true,replacement_receipt:true,replace_with_stage:true,
  stage_replacement:true,stage_detail:true,order_status:true};

test('guarded desk requires the complete customer contract and explicit host authority',async()=>{
  assert.equal(supportsPriceGuard(guardWire),true);
  const setup=[];
  for(const field of [...Object.keys(guardWire),'enable_test_price_guard']){
    const wire={...guardWire,enable_test_price_guard:true,[field]:undefined};
    assert.equal(supportsPriceGuard(wire),field==='enable_test_price_guard');
    await assert.rejects(seedGuardPrices({baseline:{wire},call:async(...a)=>setup.push(a)}),
      /cannot enable/);
  }
  assert.deepEqual(setup,[]);
  const reply=await route({session:'local',priceGuard:true},origin,{url:'/session',method:'GET',headers:{}});
  assert.deepEqual(JSON.parse(reply.body),{session:'local',priceGuard:true});
});

test('four complete primary marks precede activation and idle time publishes only one new round',async()=>{
  const baseline={wire:{...guardWire,enable_test_price_guard:true}};
  const calls=[],ticks=[];
  const refresh=await seedGuardPrices({baseline,
    call:async(image,...args)=>{assert.equal(image,baseline);calls.push(args);return 0;},
    callAs:async(who,image,...args)=>{assert.equal(image,baseline);calls.push([who.toText(),...args]);return 0;},
    pic:{tick:async(n=1)=>ticks.push(n)}});
  const sources=Array.from({length:9},(_,i)=>identity(81+i));
  assert.deepEqual(calls.shift(),['configure_prices',1n,sources.map(p=>p.toUint8Array())]);
  function published(round){
    const levels=[0n,6_000_000_000_000n,300_000_000_000n,750_000_000n,15_000_000_000n];
    for(let asset=1;asset<=4;asset++){
      assert.deepEqual(calls.shift(),['begin_prices',asset,1n,round]);
      for(let slot=0;slot<5;slot++)
        assert.deepEqual(calls.shift(),[sources[slot].toText(),'report_price',asset,1n,round,slot,levels[asset]]);
    }
  }
  published(1n);
  assert.deepEqual(calls.shift(),['enable_test_price_guard',1n]);
  await refresh(9999);
  assert.deepEqual(calls,[]);
  assert.deepEqual(ticks,[]);
  await refresh(1);
  published(2n);
  await refresh(240_000);
  published(3n);
  assert.deepEqual(calls,[]);
  assert.deepEqual(ticks,[1,4,1,4]);
});

test('an incomplete publisher round stops guarded startup before activation',async()=>{
  const setup=[];
  await assert.rejects(seedGuardPrices({
    baseline:{wire:{...guardWire,enable_test_price_guard:true}},
    call:async(image,method)=>{setup.push(method);return 0;},
    callAs:async(who,image,method,asset)=>asset===4?10:0,
  }),assert.AssertionError);
  assert.deepEqual(setup,['configure_prices',...Array(4).fill('begin_prices')]);
});

function harness(options={}){
  const calls=[],records=new Map(),enabled=options.enabled??true;
  const actor={
    replace_with_stage:()=>parked,
    stage_replacement:()=>parked,
    stage_detail:k=>({receipt:k===old?parent:child,order:null}),
    order_status:()=>[{some:resting}],
  };
  const api=async(who,method,...args)=>{
    calls.push({who:who.toText(),method,args});
    assert.ok(Object.hasOwn(actor,method),'unexpected actor call '+method);
    return actor[method](...args);
  };
  const run=stageReplacementGateway({api,records,enabled,exchange,priceGuard:options.priceGuard,
    unknownMaker:()=>options.busy,unsettled:()=>options.unsettled});
  const stages=createStageGateway({api,records,stageReplacement:enabled,priceGuard:options.priceGuard,handles:true,stall:true,
    uint:BigInt,fields:()=>{},check:assert.ok,unknownMaker:()=>false});
  const desk={session:'local',stageReplacement:enabled,priceGuard:options.priceGuard,run};
  const post=item=>route(desk,origin,{method:'POST',url:'/api',
    headers:{origin,'content-type':'application/json','x-desk-session':'local'},body:JSON.stringify(item)});
  return {calls,records,actor,run,post,desk,stages,methods:()=>calls.map(c=>c.method)};
}

test('one exact update replaces a waiting FOK with a limit, duplicate approval is read only',async()=>{
  const h=harness();
  const response=await h.post(request);
  assert.equal(response.status,200);
  const reply=JSON.parse(response.body);
  assert.deepEqual(reply,rpc({code:0,...owner,receipt:parked,parent,successor:child}));
  assert.equal(outcome(request,reply),'parked');
  assert.equal(h.records.get(id).stage,'returned');
  assert.deepEqual(h.calls,[['replace_with_stage',args],['stage_detail',[old]],['stage_detail',[key]]]
    .map(([method,args])=>({method,args,who:owner.principal})));
  assert.deepEqual(rpc(await h.run(Object.fromEntries(Object.entries(request).reverse()))),reply);
  assert.deepEqual(h.methods().slice(3),['stage_replacement','stage_detail','stage_detail']);
});

test('lost update, missing evidence and inconsistent successor leave the exact request unresolved',async()=>{
  const h=harness();
  h.actor.replace_with_stage=()=>{throw Error('delivery uncertain');};
  await assert.rejects(h.run(request),/delivery uncertain/);
  h.actor.stage_replacement=()=>blank;
  assert.equal(outcome(request,await h.run(request)),'pending');
  assert.equal(outcome(query,await h.run(query)),'pending');
  assert.equal(h.records.get(id).stage,'unknown');
  h.actor.stage_replacement=()=>parked;
  const detail=h.actor.stage_detail;
  h.actor.stage_detail=k=>k===old?detail(k):{receipt:{...child,sequence:16n},order:null};
  assert.equal(outcome(query,await h.run(query)),'pending');
  assert.equal(h.records.get(id).stage,'unknown');
  h.actor.stage_detail=detail;
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.equal(h.records.get(id).stage,'returned');
  h.records.clear();
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.equal(h.records.size,0);
  assert.equal(h.methods().filter(m=>m==='replace_with_stage').length,1);
});

test('an actor preflight rejection is conclusive only with a matching returned command',async()=>{
  const h=harness();
  h.actor.replace_with_stage=()=>({...blank,code:14});
  h.actor.stage_replacement=()=>blank;
  const refused=await h.run(request);
  assert.equal(outcome(request,refused),'rejected');
  assert.deepEqual(await h.run(request),refused);
  assert.equal(outcome(query,await h.run(query)),'rejected');
  assert.equal((await h.post({...query,parentId:'13'})).status,400);
  h.records.clear();
  assert.equal(outcome(query,await h.run(query)),'pending');
  assert.deepEqual(h.methods(),['replace_with_stage','stage_replacement','stage_replacement']);
});

test('a committed funding refusal preserves the resting partial fills with no successor',async()=>{
  const h=harness();
  const item={...request,waiting:false,extended:true,deadline:'35000000000'};
  const refused={...parked,waiting:false,extended:true,deadline_ns:35_000_000_000n,code:6,parked:false,sequence:0n};
  h.actor.replace_with_stage=h.actor.stage_replacement=()=>refused;
  h.actor.stage_detail=()=>({receipt:noStage,order:null});
  const reply=await h.run(item);
  assert.deepEqual(reply,{code:0,...owner,receipt:refused,parent:{...resting,stage:noStage},successor:null});
  assert.equal(outcome(item,reply),'cancelled');
  assert.deepEqual(h.calls[0].args,[old,12n,false,...args.slice(3,9),35_000_000_000n,true]);
  assert.deepEqual(h.calls[1].args,[old]);
  assert.deepEqual(h.calls[2].args,[[old]]);
  h.records.clear();
  assert.deepEqual(await h.run({...item,type:query.type}),reply);
  assert.deepEqual(h.methods(),['replace_with_stage','stage_detail','order_status',
    'stage_replacement','stage_detail','order_status']);
});

test('one stage read joins a released parent, and a bad maker fee cannot clear recovery',async()=>{
  const h=harness(),item={...request,waiting:false},status={...query,waiting:false};
  const stage={...parent,status:18,order_id:12n,sequence:11n,source:1,round:4n,mark:parent.price,
    dispatch_ns:2_000_000_000n,observed_ns:3_000_000_000n,applied_ns:3_000_000_000n,
    final_ns:4_000_000_000n,gross:2_000_000n,fee:2_000n};
  const order={...resting.order,kind:0,created_ns:stage.final_ns,deadline_ns:stage.deadline_ns,fee:3_501n};
  h.actor.replace_with_stage=h.actor.stage_replacement=()=>({...parked,waiting:false});
  h.actor.stage_detail=k=>k===old?{receipt:stage,order:{some:{...order}}}:{receipt:child,order:null};
  assert.equal(outcome(item,await h.run(item)),'pending');
  assert.equal(h.records.get(id).stage,'unknown');
  order.fee=3_500n;
  const linked=await h.run(status);
  assert.deepEqual(linked.parent,{asset:1,order,stage});
  assert.equal(outcome(status,linked),'parked');
  assert.equal(h.records.get(id).stage,'returned');
  const details=h.actor.stage_detail;
  h.actor.stage_detail=k=>k===old?{receipt:noStage,order:null}:details(k);
  assert.equal(outcome(status,await h.run(status)),'pending');
  h.actor.stage_detail=details;
  h.records.clear();
  assert.deepEqual(await h.run(status),linked);
  order.fee=3_501n;
  const bad=await h.run(status);
  assert.equal(bad.parent,null);
  assert.equal(outcome(status,bad),'pending');
  assert.deepEqual(h.methods(),['replace_with_stage','stage_detail','stage_detail',
    ...Array(4).fill(['stage_replacement','stage_detail','stage_detail']).flat()]);
});

test('missing release evidence cannot fall back to an ordinary ticket for a known stage',async()=>{
  for(const [known,receipt] of [[true,noStage],[false,{...noStage,key:old}],[false,{...noStage,code:251}]]){
    const h=harness(),status={...query,waiting:false};
    if(known)h.records.set('Alice/'+old,{stage:'returned',item:{type:'stage'}});
    h.actor.stage_replacement=()=>({...parked,waiting:false,parked:false,code:6,sequence:0n});
    h.actor.stage_detail=()=>({receipt,order:null});
    assert.equal(outcome(status,await h.run(status)),'pending');
    assert.deepEqual(h.methods(),['stage_replacement','stage_detail']);
  }
});

test('scope, exact command and canonical Wire integers are checked before calling the exchange',async()=>{
  const h=harness();
  for(const changes of [{user:'Bo'},{principal:bo.toText()},{exchange:bo.toText()},{key:request.oldKey},
    {key:'0'},{oldKey:'07'},{parentId:12},{key:String(key+1n)},{amount:'0'},{amount:String(1n<<128n)},
    {asset:0},{side:'0'},{waiting:0},{extended:'true'},{epoch:'0'},{deadline:'2e10'},{price:123},{extra:false}])
    for(const item of [request,query])assert.equal((await h.post({...item,...changes})).status,400);
  assert.deepEqual(h.calls,[]);
  await h.run(request);
  const count=h.calls.length;
  for(const [k,v] of Object.entries({oldKey:'8',parentId:'13',waiting:false,amount:'1',price:'1',side:1,
    asset:2,epoch:'9',deadline:'1',extended:true})){
    assert.equal((await h.run({...request,[k]:v})).code,10);
    assert.equal((await h.post({...query,[k]:v})).status,400);
  }
  assert.equal(h.calls.length,count);
  h.actor.stage_replacement=()=>blank;
  await h.run({...query,user:'Bo',principal:bo.toText()});
  assert.equal(h.calls.at(-1).who,bo.toText());
  assert.equal(h.records.size,1);
});

test('local maker exclusions and reserved payout slots do not block owner queries',async()=>{
  for(const [options,code] of [[{busy:true},9],[{unsettled:true},9],[{},7],[{},10]]){
    const h=harness(options);
    if(code===7)for(let i=0;i<448;i++)h.records.set('Bo/'+i,{});
    if(code===10)h.records.set(id,{item:{type:'stage'}});
    const result=await h.run(request);
    assert.equal(outcome(request,result),'rejected');
    assert.equal(result.code,code);
    assert.deepEqual(h.calls,[]);
    if(code!==10)assert.equal(outcome(query,await h.run(query)),'parked');
  }
});

test('legacy images omit the capability and never dispatch a missing method',async()=>{
  const wire={replace_with_stage:true,stage_replacement:true,stage_detail:true,order_status:true};
  assert.ok(supportsStageReplacement(wire));
  for(const name of Object.keys(wire))assert.equal(supportsStageReplacement({...wire,[name]:undefined}),false);
  for(const enabled of [false,true]){
    const h=harness({enabled});
    const info=await route(h.desk,origin,{method:'GET',url:'/session',headers:{}});
    assert.deepEqual(JSON.parse(info.body),enabled?{session:'local',stageReplacement:true}:{session:'local'});
    if(!enabled){
      for(const item of [request,query])assert.equal((await h.post(item)).status,400);
      assert.deepEqual(h.calls,[]);
    }
  }
});

const lookup={type:'stageStatus',user:owner.user,key:request.key};
const standalone={...lookup,type:'stage',policy:'limit',asset:1,side:0,amount:request.amount,
  price:request.price,epoch:request.epoch,deadline:request.deadline};

test('a verified successor supports lookup and cancellation, never standalone replay',async()=>{
  const h=harness();
  await h.run(request);
  h.actor.cancel_stage=k=>{
    assert.equal(k,key);
    h.actor.stage_detail=k=>({receipt:k===old?parent:{...child,status:20,final_ns:when+3_000_000_000n},order:null});
    return 0;
  };
  assert.deepEqual(await h.stages.run(alice,standalone),{code:10,receipt:null});
  assert.deepEqual(await h.stages.run(alice,lookup),{code:0,receipt:child,replacement:true});
  const result=await h.stages.run(alice,{...lookup,type:'stageCancel'});
  assert.equal(result.code,0);
  assert.equal(result.receipt.status,20);
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.deepEqual(h.methods().slice(3,6),['stage_detail','cancel_stage','stage_detail']);
});

test('after a gateway reset a stage lookup distinguishes two origins with identical limit terms',async()=>{
  const h=harness();
  h.actor.stage_limit=()=>10;
  assert.deepEqual(await h.stages.run(alice,standalone),{code:10,receipt:null});
  assert.equal((await h.stages.run(alice,lookup)).replacement,true);
  h.actor.stage_replacement=()=>blank;
  assert.equal((await h.stages.run(alice,lookup)).replacement,false);
  for(const malformed of [{...parked,sequence:99n},{...parked,extended:true},{...blank,old_key:old}]){
    h.actor.stage_replacement=()=>malformed;
    assert.deepEqual(await h.stages.run(alice,lookup),{code:16,receipt:null});
  }
  const legacy=harness({enabled:false});
  assert.deepEqual(await legacy.stages.run(alice,lookup),{code:0,receipt:child});
  assert.deepEqual(legacy.methods(),['stage_detail']);
});

test('stage inspection cannot clear an unknown replacement or cancel an unverified successor',async()=>{
  const h=harness();
  h.actor.replace_with_stage=()=>{throw Error('delivery uncertain');};
  await assert.rejects(h.run(request),/delivery uncertain/);
  for(const type of ['stageStatus','stageCancel'])
    assert.deepEqual(await h.stages.run(alice,{...lookup,type}),{code:16,receipt:null});
  assert.equal(h.records.get(id).stage,'unknown');
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.equal((await h.stages.run(alice,lookup)).replacement,true);
  assert.ok(!h.methods().includes('cancel_stage'));
});

test('a released successor joins its own ticket and can be cancelled by public ID',async()=>{
  const h=harness();
  const ticket={...resting.order,key,id:21n,kind:0,status:1,filled:0n,remaining:child.amount,gross:0n,
    fee:0n,held:child.reserved,price:child.price,created_ns:when+2n,deadline_ns:child.deadline_ns};
  const released={...child,status:18,order_id:21n,source:1,round:9n,mark:child.price,dispatch_ns:when+1n,
    observed_ns:when+2n,applied_ns:when+2n,final_ns:when+2n};
  h.actor.stage_detail=k=>k===old?{receipt:parent,order:null}:{receipt:released,order:{some:{...ticket}}};
  h.actor.cancel_released=k=>{
    assert.equal(k,ticket.id);
    Object.assign(ticket,{status:3,held:0n});
    return 0;
  };
  const reply=await h.run(request);
  assert.equal(outcome(request,reply),'parked');
  assert.deepEqual(reply.successor,{...released,order:ticket});
  const cancel={...lookup,type:'cancelReleased',orderId:'21'};
  assert.equal((await h.stages.run(alice,{...cancel,orderId:'22'})).code,16);
  assert.equal((await h.stages.run(alice,cancel)).receipt.order.status,3);
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.equal(h.methods().filter(m=>m==='cancel_released').length,1);
});

test('concurrent identical submissions dispatch once and preserve all Wire bits',async()=>{
  const h=harness(),max=(1n<<128n)-1n;
  const item={...request,amount:String(max),price:String(max),deadline:String(key),epoch:String(key),
    parentId:String(key),extended:true};
  h.actor.replace_with_stage=()=>({...blank,code:5});
  h.actor.stage_replacement=()=>blank;
  await Promise.all([h.run(item),h.run({...item})]);
  assert.equal(h.methods().filter(m=>m==='replace_with_stage').length,1);
  assert.deepEqual(h.calls[0].args,[old,key,true,key,1,0,max,max,key,key,true]);
});

test('a lost standalone stage response cannot claim a successor on exact retry',async()=>{
  const h=harness();
  h.actor.stage_limit=()=>{throw Error('delivery uncertain');};
  await assert.rejects(h.stages.run(alice,standalone),/delivery uncertain/);
  assert.deepEqual(await h.stages.run(alice,standalone),{code:10,receipt:null});
  assert.equal((await h.stages.run(alice,lookup)).replacement,true);
  assert.equal(h.methods().filter(m=>m==='stage_limit').length,1);
});

const guarded={...request,rule:2,conversion:1,round:'9',mark:'1100000000',touch:'0'};
const guardStatus={...guarded,type:query.type};
const decision={...parked,rule:2};
const evidence={code:0,rule:2,asset:1,side:0,price:args[7],epoch:8n,round:9n,mark:args[7],touch:0n,
  observed_ns:when-2n,applied_ns:when-1n,source:1,now_ns:when,conversion:1};
function guardedHarness(){
  const h=harness({priceGuard:true});
  h.actor.replace_with_stage_guarded=h.actor.stage_replacement=()=>decision;
  h.actor.guard_evidence=()=>evidence;
  return h;
}

test('guarded replacement submits reviewed terms once and reads the original evidence on replay',async()=>{
  const h=guardedHarness();
  const response=await h.post(guarded);
  assert.equal(response.status,200);
  const reply=JSON.parse(response.body);
  assert.deepEqual(reply,rpc({code:0,...owner,receipt:decision,evidence,parent,successor:child}));
  assert.equal(outcome(guarded,reply),'parked');
  assert.deepEqual(h.calls[0],{who:owner.principal,method:'replace_with_stage_guarded',
    args:[...args,9n,args[7],0n]});
  const reordered=Object.fromEntries(Object.entries(guarded).reverse());
  assert.deepEqual(rpc(await h.run(reordered)),reply);
  h.records.clear();
  assert.deepEqual(rpc(await h.run(guardStatus)),reply);
  assert.deepEqual(h.calls.filter(c=>c.method==='guard_evidence'),
    Array(3).fill({who:owner.principal,method:'guard_evidence',args:[key]}));
  assert.deepEqual(h.methods().filter(m=>!['guard_evidence','stage_detail'].includes(m)),
    ['replace_with_stage_guarded','stage_replacement','stage_replacement']);
  assert.deepEqual(await h.stages.run(alice,lookup),{code:0,receipt:child,replacement:true});
  assert.deepEqual(h.methods().slice(-2),['stage_detail','stage_replacement']);
  const legacy=harness();
  legacy.actor.stage_replacement=()=>decision;
  assert.deepEqual(await legacy.stages.run(alice,lookup),{code:16,receipt:null});
});

test('guarded approval rejects a changed review and a legacy retry on the same key',async()=>{
  const h=guardedHarness();
  await h.run(guarded);
  const count=h.calls.length;
  for(const item of [request,{...guarded,epoch:'9'},{...guarded,round:'10'},
    {...guarded,mark:'1100000001'},{...guarded,touch:'1200000000'}]){
    assert.equal((await h.run(item)).code,10);
    assert.equal((await h.post({...item,type:query.type})).status,400);
  }
  assert.equal(h.calls.length,count);
  h.records.clear();
  for(const item of [query,{...guardStatus,round:'10'},{...guardStatus,touch:'1200000000'}])
    assert.equal(outcome(item,await h.run(item)),'pending');
  assert.equal(outcome(guardStatus,await h.run(guardStatus)),'parked');
  assert.equal(h.methods().filter(m=>m.startsWith('replace_with_stage')).length,1);
  const legacy=harness({priceGuard:true});
  assert.equal(outcome(request,await legacy.run(request)),'parked');
  assert.equal((await legacy.run(guarded)).code,10);
  assert.equal((await legacy.post(guardStatus)).status,400);
  assert.deepEqual(legacy.methods(),['replace_with_stage','stage_detail','stage_detail']);
});

test('missing capability or malformed guarded terms never fall back to a legacy method',async()=>{
  const oldDesk=harness(),h=guardedHarness();
  for(const item of [guarded,guardStatus]){
    assert.equal((await oldDesk.post(item)).status,400);
    for(const delta of [{rule:1},{conversion:2},{round:'0'},{round:String(key+1n)},
      {mark:'0'},{mark:'011'},{touch:undefined},{touch:0},{touch:String(1n<<128n)},{source:1}])
      assert.equal((await h.post({...item,...delta})).status,400);
  }
  assert.deepEqual(oldDesk.calls,[]);
  assert.deepEqual(h.calls,[]);
});

test('a lost guarded reply stays pending until the saved receipt and price evidence agree',async()=>{
  const h=guardedHarness();
  h.actor.replace_with_stage_guarded=()=>{throw Error('delivery uncertain');};
  await assert.rejects(h.run(guarded),/delivery uncertain/);
  h.actor.guard_evidence=()=>{throw Error('evidence unavailable');};
  await assert.rejects(h.run(guardStatus),/evidence unavailable/);
  assert.equal(h.records.get(id).stage,'unknown');
  for(const delta of [{rule:0},{conversion:0},{epoch:7n},{round:10n},{mark:evidence.mark+1n},
    {touch:1n},{side:1},{asset:2},{price:evidence.price-1n},{now_ns:when+1n},
    {applied_ns:when+1n},{observed_ns:when},{source:0},{code:26}]){
    h.actor.guard_evidence=()=>({...evidence,...delta});
    assert.equal(outcome(guardStatus,await h.run(guardStatus)),'pending',Object.keys(delta)[0]);
    assert.equal(h.records.get(id).stage,'unknown');
  }
  h.actor.guard_evidence=()=>evidence;
  assert.equal(outcome(guarded,await h.run(guarded)),'parked');
  assert.equal(h.records.get(id).stage,'returned');
  assert.equal(h.methods().filter(m=>m.startsWith('replace_with_stage')).length,1);
});

test('guard preflight and a committed cancellation have distinct recovery requirements',async()=>{
  for(const code of [12,22,23]){
    const h=guardedHarness();
    h.actor.replace_with_stage_guarded=()=>({...blank,code});
    h.actor.stage_replacement=()=>blank;
    assert.equal(outcome(guarded,await h.run(guarded)),'rejected');
    assert.equal(outcome(guardStatus,await h.run(guardStatus)),'rejected');
    h.records.clear();
    assert.equal(outcome(guardStatus,await h.run(guardStatus)),'pending');
    assert.deepEqual(h.methods(),['replace_with_stage_guarded','stage_replacement','stage_replacement']);
  }
  // A funding refusal after the cancellation has a passing price check.
  for(const [code,mark,touch] of [[6,args[7],0n],[24,10_999_999n,0n],
    [25,110_000_000_001n,0n],[26,1_000_000_000n,args[7]]]){
    const h=guardedHarness(),item={...guarded,mark:String(mark),touch:String(touch)};
    const refused={...decision,code,parked:false,sequence:0n};
    h.actor.replace_with_stage_guarded=h.actor.stage_replacement=()=>refused;
    h.actor.guard_evidence=()=>({...evidence,code:code===6?0:code,mark,touch});
    const reply=await h.run(item);
    assert.equal(outcome(item,reply),'cancelled');
    assert.deepEqual(reply.parent,parent);
    assert.equal(reply.successor,null);
    h.records.clear();
    assert.deepEqual(await h.run({...item,type:query.type}),reply);
    assert.deepEqual(h.calls.filter(c=>c.method==='stage_detail').map(c=>c.args),[[old],[old]]);
  }
});

test('a preflight key conflict after cache reset cannot hide the existing standalone stage',async()=>{
  const h=harness();
  h.actor.replace_with_stage=()=>({...blank,code:10});
  h.actor.stage_replacement=()=>blank;
  h.actor.cancel_stage=()=>14;
  assert.equal(outcome(request,await h.run(request)),'rejected');
  assert.deepEqual(await h.stages.run(alice,lookup),{code:0,receipt:child,replacement:false});
  assert.deepEqual(await h.stages.run(alice,{...lookup,type:'stageCancel'}),{code:14,receipt:child});
  assert.equal(outcome(query,await h.run(query)),'rejected');
});

test('failure reading a committed successor is recovered without another write',async()=>{
  const h=harness(),detail=h.actor.stage_detail;
  h.actor.stage_detail=k=>{
    if(k===key)throw Error('successor unavailable');
    return detail(k);
  };
  await assert.rejects(h.run(request),/successor unavailable/);
  assert.equal(h.records.get(id).stage,'unknown');
  h.actor.stage_detail=detail;
  assert.equal(outcome(query,await h.run(query)),'parked');
  assert.deepEqual(h.methods(),['replace_with_stage','stage_detail','stage_detail',
    'stage_replacement','stage_detail','stage_detail']);
});

test('desk only serves the browser modules for staged replacement',async()=>{
  const h=harness();
  for(const name of ['stage-replace','stage-replace-form','price-guard','stage-replace-gateway']){
    const response=await route(h.desk,origin,{method:'GET',url:'/'+name+'.mjs',headers:{}});
    assert.equal(response.status,name==='stage-replace-gateway'?404:200);
    if(response.status===200)assert.match(response.headers['content-type'],/^text\/javascript/);
  }
  assert.deepEqual(h.calls,[]);
});

test('reviewing a released sell checks both fee phases with one private query and no write',async()=>{
  const h=harness(),scope={...owner,book:{asset:1},wallet:{assets:assets.map(([,decimals])=>({decimals}))}};
  const stage={...parent,side:1,status:18,order_id:12n,source:1,round:4n,mark:parent.price,
    dispatch_ns:2_000_000_000n,observed_ns:3_000_000_000n,applied_ns:3_000_000_000n,
    final_ns:4_000_000_000n,reserved:parent.amount};
  const order={...resting.order,kind:0,status:1,side:1,held:resting.order.remaining,
    created_ns:stage.final_ns,deadline_ns:stage.deadline_ns};
  h.actor.stage_detail=()=>({receipt:stage,order:{some:order}});
  const read=async()=>rpc(await h.run({type:'stageReplaceParent',user:'Alice',key:String(old)}));
  const ok=await read();
  checkSaleParent(rpc(order),scope,ok);
  for(const bad of [{...ok,key:'44'},{...ok,exchange:'other'},{...ok,stage:null}])
    assert.throws(()=>checkSaleParent(rpc(order),scope,bad));
  assert.throws(()=>checkSaleParent({...rpc(order),filled:'1'},scope,ok));
  order.fee+=1n;
  const bad=await read();
  assert.throws(()=>checkSaleParent(rpc(order),scope,bad));
  h.actor.stage_detail=()=>({receipt:noStage,order:null});
  checkSaleParent(rpc(order),scope,await read());
  assert.deepEqual(h.methods(),Array(3).fill('stage_detail'));
  assert.equal(h.records.size,0);
});
