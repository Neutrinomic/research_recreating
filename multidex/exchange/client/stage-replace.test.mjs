import test from 'node:test';
import assert from 'node:assert/strict';
import {assessStageReplacement,boundStageReplacement} from './stage-replace.mjs';

const owner={user:'Alice',principal:'alice-id',exchange:'venue'};
const assets=[6,8,18,8,9].map((decimals,asset)=>({asset,decimals}));
const scope={...owner,wallet:{assets}};
const ns=s=>String(1_900_000_000_000_000_000n+BigInt(s)*1_000_000_000n);
const item={...owner,type:'stageReplace',oldKey:'9007199254740993',parentId:'12',waiting:true,
  key:'18446744073709551615',asset:1,side:0,amount:'100000000',price:'1100000000',
  epoch:'1',deadline:ns(18),extended:false};
const query=request=>({...request,type:'stageReplaceStatus'});
const waiting={code:0,asset:1,side:0,key:item.oldKey,status:4,sequence:'12',ordinal:'2',epoch:'1',
  created_ns:ns(0),final_ns:ns(3),deadline_ns:ns(15),order_id:'0',amount:'100000000',
  price:'1000000000',reserved:'10010000',gross:'0',fee:'0',source:0,round:'0',mark:'0',
  dispatch_ns:'0',observed_ns:'0',applied_ns:'0'};
const noStage=Object.fromEntries(Object.entries(waiting).map(([field,value])=>
  [field,field==='code'?8:typeof value==='number'?0:'0']));
const order={id:'12',key:item.oldKey,side:0,kind:0,status:3,route_peer:'0',created_ns:ns(0),
  deadline_ns:ns(15),amount:waiting.amount,price:waiting.price,filled:'50000000',remaining:'50000000',
  gross:'5000000',fee:'2500',held:'0'};
const successor={...waiting,key:item.key,status:17,sequence:'13',ordinal:'3',price:item.price,
  reserved:'11011000',created_ns:ns(3),deadline_ns:item.deadline,final_ns:'0'};
const outcome=(result,request=item)=>assessStageReplacement(request,result,scope);
function response(request=item,code=0){
  const {key,oldKey,parentId,waiting:privateStage,asset,side,amount,price,epoch,deadline,extended}=request;
  const receipt={code,cancelled:true,parked:code===0,key,rule:1,old_key:oldKey,parent_id:parentId,
    waiting:privateStage,asset,side,amount,price,epoch,deadline_ns:deadline,extended,sequence:code?'0':'13',
    revision:'144',when_ns:ns(3)};
  return {...owner,code:0,receipt,parent:privateStage?waiting:{asset,order,stage:noStage},
    successor:code?null:{...successor,asset,side,amount,price,deadline_ns:deadline,
      status:extended?49:17,reserved:side?amount:successor.reserved}};
}
function refusal(code){
  return {...owner,code:0,parent:null,successor:null,request:item,receipt:{code,cancelled:false,parked:false,
    key:item.key,rule:0,old_key:'0',parent_id:'0',waiting:false,asset:0,side:0,amount:'0',price:'0',
    epoch:'0',deadline_ns:'0',extended:false,sequence:'0',revision:'0',when_ns:'0'}};
}

test('stage replacement keeps exact types, account, phase and full-width integer strings',()=>{
  assert.ok(boundStageReplacement(item,scope)&&boundStageReplacement(query(item),scope));
  const max=String((1n<<128n)-1n);
  assert.ok(boundStageReplacement({...item,price:max,amount:max},scope));
  for(const field of Object.keys(item)){
    const copy={...item};
    delete copy[field];
    assert.equal(boundStageReplacement(copy,scope),false,field);
  }
  for(const patch of [{user:'Bo'},{principal:'bo-id'},{exchange:'other'},{type:'replace'},
    {parentId:12},{oldKey:'0'},{key:item.oldKey},{key:String(1n<<64n)},{amount:'01'},
    {price:String(1n<<128n)},{deadline:'0'},{epoch:1},{epoch:'0'},{waiting:1},{extended:'false'},
    {asset:'1'},{asset:5},{side:2},{policy:'fok'},{token:1}])
    assert.equal(boundStageReplacement({...item,...patch},scope),false,JSON.stringify(patch));
  assert.equal(boundStageReplacement(null,scope),false);
  assert.equal(boundStageReplacement(item,undefined),false);
});

test('both parent phases recover a fresh plain limit or one of the recorded cancellation-only outcomes',()=>{
  for(const privateStage of [true,false])for(const extended of [true,false]){
    for(const code of [0,3,5,6,7,12]){
      const request={...item,waiting:privateStage,extended,deadline:ns(code===12?3:extended?33:18)};
      const result=response(request,code);
      for(const check of [request,query(request)]){
        const decision=outcome(result,check);
        assert.equal(decision.kind,code?'cancelled':'parked');
        assert.equal(decision.code,code);
        assert.match(decision.message,code?/No successor was parked/:/Staged limit parked/);
      }
    }
  }
  for(const status of [4,20,36,52]){
    const parent={...waiting,status,deadline_ns:ns(status>=32?40:15)};
    assert.equal(outcome({...response(),parent}).kind,'parked');
  }
  for(const asset of [1,2,3,4]){
    const amount=String(10n**BigInt(assets[asset].decimals));
    const request={...item,asset,side:1,amount};
    const parent={...waiting,asset,side:1,amount,reserved:amount};
    assert.equal(outcome({...response(request),parent},query(request)).kind,'parked');
  }
});

test('an absent or inconsistent decision never resolves from related tickets alone',()=>{
  for(const code of [0,6]){
    const reply=response(item,code);
    const unresolved=patch=>assert.equal(outcome({...reply,...patch}).kind,'pending',JSON.stringify(patch));
    for(const patch of [{code:7},{principal:'bo-id'},{exchange:'other'},{user:'Bo'},{receipt:null},
      {receipt:refusal(0).receipt},{parent:null},{successor:code?successor:null}])unresolved(patch);
    for(const [k,v] of Object.entries({cancelled:false,parked:!!code,key:'42',old_key:'9007199254740992',
      parent_id:'13',waiting:false,amount:'1',price:'11',asset:2,side:1,epoch:'2',extended:true,
      deadline_ns:ns(19),rule:2,revision:'0',when_ns:ns(4),sequence:code?'13':'0',code:10}))
      unresolved({receipt:{...reply.receipt,[k]:v}});
    for(const [k,v] of Object.entries({key:'42',sequence:'11',epoch:'2',side:1,asset:2,status:1,
      reserved:'10000000',final_ns:ns(4),created_ns:String(BigInt(ns(0))+1n),deadline_ns:ns(3)}))
      unresolved({parent:{...waiting,[k]:v}});
    if(!code)for(const [k,v] of Object.entries({key:'42',sequence:'14',ordinal:'2',status:1,
      asset:3,side:1,amount:'1',price:'12',epoch:'2',created_ns:ns(4),deadline_ns:ns(17),
      order_id:'1',reserved:'11011001'}))unresolved({successor:{...successor,[k]:v}});
  }
  assert.equal(outcome(null).kind,'pending');
  const reply=response();
  assert.equal(outcome({...reply,receipt:{...reply.receipt,sequence:'12'},
    successor:{...successor,sequence:'12'}}).kind,'pending');
});

test('public IDs pin the cancelled remainder, with no fallback to a waiting sequence',()=>{
  const request={...item,waiting:false},reply=response(request);
  const inspect=patch=>outcome({...reply,parent:{asset:1,order:{...order,...patch},stage:noStage}},request).kind;
  assert.equal(inspect({kind:3,deadline_ns:'0'}),'parked');
  assert.equal(inspect({remaining:'10000000',filled:'90000000',gross:'9000000',fee:'4500'}),'parked');
  for(const patch of [{id:'13'},{key:'5'},{side:1},{kind:1},{status:1},{held:'1'},{remaining:'1'},
    {route_peer:'7'},{deadline_ns:ns(3)},{created_ns:ns(4)}])assert.equal(inspect(patch),'pending');
  assert.equal(outcome({...reply,parent:waiting},request).kind,'pending');
  assert.equal(outcome({...reply,parent:{asset:1,order}},request).kind,'pending');
  for(const stage of [null,{code:8},{...noStage,key:order.key},{...noStage,code:251},waiting])
    assert.equal(outcome({...reply,parent:{asset:1,order,stage}},request).kind,'pending');
  assert.equal(outcome({...reply,parent:{...waiting,status:18,order}},request).kind,'pending');
  assert.equal(outcome({...response(),parent:reply.parent}).kind,'pending');
});

test('a cancelled released sale must match the stage, effective floor and both fee phases',()=>{
  const request={...item,waiting:false,side:1};
  // One 10,214-atom taker fill and one 20,418-atom maker fill at 9.8.
  // Separately rounded proceeds are 1,000 + 2,000 with one fee atom each.
  const ticket={...order,side:1,price:'980000000',filled:'30632',remaining:'99969368',gross:'3000',fee:'2'};
  for(const stall of [false,true])for(const code of [0,6]){
    const stage={...waiting,status:stall?50:18,side:1,sequence:'5',reserved:ticket.amount,order_id:ticket.id,
      source:stall?3:1,round:'2',mark:'1000000000',price:stall?'800000000':ticket.price,
      created_ns:ns(stall?-15:-2),deadline_ns:ns(stall?15:13),dispatch_ns:ns(stall?-17:-1),
      observed_ns:ns(stall?-16:0),applied_ns:ns(stall?-16:0),final_ns:ticket.created_ns,gross:'1000',fee:'1'};
    const base=response(request,code),original={...ticket,deadline_ns:stage.deadline_ns};
    const inspect=(release,order)=>outcome({...base,parent:{asset:1,order,stage:release}},query(request)).kind;
    const accepted=code?'cancelled':'parked';
    assert.equal(inspect(stage,original),accepted);
    for(const patch of [{fee:'3'},{filled:'30633',remaining:'99969367'}]){
      // Aggregate ticket checks allow these totals. The split rules do not.
      assert.equal(inspect(noStage,{...original,...patch}),accepted);
      assert.equal(inspect(stage,{...original,...patch}),'pending');
    }
    for(const patch of [{key:'1'},{asset:2},{order_id:'13'},{gross:'3001'},{fee:'2'},{order:original},
      {status:17},{final_ns:ns(1)},{reserved:'1'},...(code?[]:[{sequence:'13'},{ordinal:'3'}])])
      assert.equal(inspect({...stage,...patch},original),'pending');
    if(stall)assert.equal(inspect(stage,{...original,price:stage.price}),'pending');
  }
});

test('recovery can verify the original decision after release, expiry or another cancellation',()=>{
  const reply=response();
  const released={...successor,status:18,order_id:'14',source:1,round:'2',mark:successor.price,
    dispatch_ns:ns(4),observed_ns:ns(5),applied_ns:ns(5),final_ns:ns(6),
    order:{...order,id:'14',key:item.key,created_ns:ns(6),deadline_ns:item.deadline,
      price:item.price,gross:'5500000',fee:'2750',status:1,held:'5505500'}};
  for(const [stage,status] of [[released,/partially filled/],
    [{...successor,status:21,final_ns:ns(18)},/expired/],[{...successor,status:20,final_ns:ns(6)},/cancelled/]]){
    const decision=outcome({...reply,successor:stage},query(item));
    assert.equal(decision.kind,'parked');
    assert.match(decision.message,status);
  }
  for(const final_ns of [String(BigInt(ns(6))-1n),ns(18)]){
    const stage={...successor,status:20,final_ns};
    assert.equal(outcome({...reply,successor:stage},query(item)).kind,'pending');
  }
  const resting={...item,waiting:false};
  const earlier={...released,order_id:'12',order:{...released.order,id:'12'}};
  assert.equal(outcome({...response(resting),successor:earlier},query(resting)).kind,'pending');
});

test('only an exact direct refusal or matching returned preflight plus blank query resolves rejection',()=>{
  const {request,...missing}=refusal(0);
  const status=entry=>outcome({...missing,entry},query(item)).kind;
  assert.equal(status(undefined),'pending');
  for(const code of [7,9,10])assert.equal(outcome({...missing,request,code,receipt:null}).kind,'rejected');
  for(const code of [1,4,5,7,8,10,13,14]){
    const result=refusal(code),entry={stage:'returned',item,result};
    assert.equal(outcome(result).kind,'rejected');
    assert.equal(status(entry),'rejected');
    assert.equal(outcome(result,query(item)).kind,'pending');
    assert.equal(outcome({...result,receipt:{...result.receipt,old_key:item.oldKey}}).kind,'pending');
    assert.equal(outcome({...result,request:{...item,waiting:false}}).kind,'pending');
    for(const change of [{stage:'unknown'},{item:{...item,extended:true}},{result:response()},
      {result:{...result,exchange:'other'}},{result:{...result,request:{...item,deadline:ns(17)}}}])
      assert.equal(status({...entry,...change}),'pending');
  }
  for(const code of [0,3,6,12,16,251])assert.equal(outcome(refusal(code)).kind,'pending');
});

test('the original guarded evidence decides recovery even after the publication moves',()=>{
  for(const [mark,touch,code] of [['1000000000','0',0],['1000000000','0',6],['1','0',24],
    ['110000000001','0',25],['1000000000','1100000000',26]]){
    const approval={...item,rule:2,conversion:1,round:'2',mark,touch};
    const base=response(approval,code),receipt={...base.receipt,rule:2};
    const evidence={rule:2,conversion:1,round:'2',mark,touch,asset:1,side:0,epoch:item.epoch,price:item.price,
      source:1,observed_ns:ns(0),applied_ns:ns(1),now_ns:ns(3),code:code===6?0:code};
    const reply={...base,evidence,receipt};
    const inspect=(patch={})=>outcome({...reply,...patch},query(approval)).kind;
    assert.equal(inspect(),code?'cancelled':'parked');
    for(const patch of [{rule:1},{conversion:2},{round:'5'},{epoch:'3'},{mark:'9'},{touch:'4'},
      {price:'1'},{source:0},{observed_ns:ns(-180)},{now_ns:ns(4)},{code:7}])
      assert.equal(inspect({evidence:{...evidence,...patch}}),'pending');
    assert.equal(inspect({receipt:base.receipt}),'pending');
    assert.equal(inspect({evidence:null}),'pending');
    assert.equal(outcome(reply,query(item)).kind,'pending');
  }
});

test('guarded deadline or quote refusal requires a returned request with unchanged approval',()=>{
  const request={...item,rule:2,conversion:1,round:'2',mark:'1000000000',touch:'0'};
  for(const code of [12,22,23]){
    const result={...refusal(code),request};
    assert.equal(outcome(result,request).kind,'rejected');
    assert.equal(outcome({...result,evidence:{}},request).kind,'pending');
    const entry={stage:'returned',item:request,result};
    const blank={...refusal(0),request:undefined,entry};
    assert.equal(outcome(blank,query(request)).kind,'rejected');
    assert.equal(outcome(blank,query({...request,round:'3'})).kind,'pending');
  }
  for(const code of [24,25,26])assert.equal(outcome({...refusal(code),request},request).kind,'pending');
});
