// The gateway pins owner, policy and exact terms before a write. Exercise
// transport failures independently of the installed matching scenarios.
import assert from 'node:assert/strict';
import test from 'node:test';
import {alice,bo} from '../test/ledgers.mjs';
import {createStageGateway} from '../test/stages.mjs';

const key=9_007_199_254_740_993n,start=1_900_000_000_000_000_000n;
const deadline=start+15_000_000_000n;
const fok={type:'stage',user:'Alice',key:String(key),asset:1,side:0,amount:'200000000',
  price:'10100000000',epoch:'1',deadline:String(deadline)};
const limit={...fok,policy:'limit'};
const lookup={type:'stageStatus',user:'Alice',key:fok.key};
const waiting={code:0,key,asset:1,side:0,ordinal:1n,sequence:1n,status:17,epoch:1n,
  amount:200_000_000n,price:10_100_000_000n,reserved:202_202_000n,created_ns:start,
  deadline_ns:deadline,order_id:0n,source:0,round:0n,mark:0n,gross:0n,fee:0n,
  dispatch_ns:0n,observed_ns:0n,applied_ns:0n,final_ns:0n};
const released={...waiting,status:18,order_id:3n,source:1,round:2n,mark:9_300_000_000n,
  dispatch_ns:start+1n,observed_ns:start+2n,applied_ns:start+3n,final_ns:start+4n,
  gross:100_000_000n,fee:100_000n};
const resting={key,id:3n,side:0,kind:0,status:1,route_peer:0n,amount:waiting.amount,
  price:waiting.price,created_ns:released.final_ns,deadline_ns:deadline,filled:100_000_000n,
  remaining:100_000_000n,gross:released.gross,fee:released.fee,held:101_101_000n};
const detail=(receipt,order)=>({receipt,order:order?{some:order}:null});

function fixture(reply,limits=true,handles=false,stall=false){
  const calls=[],records=new Map();
  const gateway=createStageGateway({
    api:async(who,method,...args)=>{
      calls.push([who,method,...args]);
      return reply(who,method,...args);
    },
    records,limits,handles,stall,unknownMaker:()=>false,check:assert.ok,
    uint(value,bits=64){
      assert.match(value,/^(0|[1-9]\d{0,38})$/);
      assert.ok(BigInt(value)<1n<<BigInt(bits));
      return BigInt(value);
    },
    fields:(item,names)=>assert.deepEqual(Object.keys(item).sort(),names.split(' ').sort()),
  });
  return {...gateway,calls,records};
}

test('a v8 desk rejects partial-fill consent before dispatch and reads original FOK receipts',async()=>{
  const held={...waiting,status:1};
  const page={code:0,revision:1n,now_ns:start+1n,rows:[held],next:0n};
  const {run,calls,records}=fixture((who,method)=>{
    if(method==='stage_fok')return 0;
    if(method==='stage_status')return held;
    assert.equal(method,'stage_page');
    return page;
  },false);
  await assert.rejects(run(alice,limit));
  assert.equal(calls.length,0);
  assert.equal(records.size,0);
  assert.deepEqual(await run(alice,fok),{code:0,receipt:held});
  assert.deepEqual(await run(alice,{type:'stagePage',user:'Alice',before:'0'}),{...page,limits:false});
  assert.deepEqual(calls.map(c=>c[1]),['stage_fok','stage_status','stage_page']);
});

test('a lost staged reply pins the original policy and replays only the owner lookup',async()=>{
  for(const [request,other,write,status] of [[limit,fok,'stage_limit',17],[fok,limit,'stage_fok',1]]){
    let response={...waiting,status:status===17?1:17};
    const {calls,records,run}=fixture((who,method)=>{
      if(method===write)throw Error('Reply lost after commit');
      assert.equal(method,'stage_detail');
      return detail(response);
    });
    await assert.rejects(run(alice,request),/Reply lost/);
    for(const changed of [other,{...request,amount:'1'},{...request,deadline:String(deadline+1n)}])
      assert.deepEqual(await run(alice,changed),{code:10,receipt:null});
    assert.deepEqual(calls,[[alice,write,1,key,0,waiting.amount,waiting.price,1n,deadline]]);
    assert.deepEqual(await run(alice,lookup),{code:16,receipt:null});
    assert.equal(records.get('Alice/'+key).stage,'unknown');
    response={...waiting,status};
    assert.deepEqual(await run(alice,request),{code:0,receipt:response});
    assert.equal(records.get('Alice/'+key).stage,'returned');
    assert.deepEqual(calls.slice(1),[[alice,'stage_detail',key],[alice,'stage_detail',key]]);
  }
});

test('two owners can use the same key with different policies and cancel only their own remainder',async()=>{
  const held={...waiting,status:1,sequence:2n};
  // Another half-unit trades as maker before cancellation. The private
  // release values stay fixed while the linked ticket gains the later fill.
  const closed={...resting,status:3,held:0n,filled:150_000_000n,remaining:50_000_000n,
    gross:150_500_000n,fee:125_250n};
  let order=resting;
  const {run,calls}=fixture((who,method)=>{
    if(method==='stage_detail')return who===alice?detail(released,order):detail(held);
    if(method==='cancel_stage'){
      assert.equal(who,alice);
      order=closed;
    }else assert.equal(method,who===alice?'stage_limit':'stage_fok');
    return 0;
  });
  assert.deepEqual(await run(alice,limit),{code:0,receipt:{...released,order:resting}});
  assert.deepEqual(await run(bo,{...fok,user:'Bo'}),{code:0,receipt:held});
  const result={code:0,receipt:{...released,order:closed}};
  assert.deepEqual(await run(alice,{...lookup,type:'stageCancel'}),result);
  assert.deepEqual(await run(alice,lookup),result);
  assert.deepEqual(await run(bo,{...lookup,user:'Bo'}),{code:0,receipt:held});
  assert.deepEqual(calls.slice(4),[[alice,'cancel_stage',key],[alice,'stage_detail',key],
    [alice,'stage_detail',key],[bo,'stage_detail',key]]);
});

test('history counts the waiting reserve and the live remainder once each at one revision',async()=>{
  const pending={...waiting,key:key+1n,ordinal:2n,sequence:2n};
  const {history}=fixture((who,method,...args)=>{
    assert.deepEqual([who,method,...args],[alice,'stage_list',0n,32]);
    return {code:0,revision:9n,next:0n,now_ns:start+5n,rows:[detail(pending),detail(released,resting)]};
  });
  const markets=[{asset:1,orders:[resting]}];
  const read=(held,revision=9n)=>history(alice,{revision,markets},
    {member:true,assets:[held,0n,0n,0n,0n].map(held=>({held}))});
  const expected=pending.reserved+resting.held;
  assert.deepEqual(await read(expected),[pending,{...released,order:resting}]);
  await assert.rejects(read(expected,10n));
  for(const held of [resting.held,pending.reserved,expected+released.reserved])await assert.rejects(read(held));
});

test('expiry between queries does not release a hold and archived tickets retain their link',async()=>{
  let current={...resting,status:4};
  const {history}=fixture(()=>({code:0,revision:9n,next:0n,now_ns:deadline,rows:[detail(released,current)]}));
  const read=order=>history(alice,{revision:9n,markets:[{asset:1,orders:[order]}]},
    {member:true,assets:[order.held,0n,0n,0n,0n].map(held=>({held}))});
  assert.deepEqual(await read(resting),[{...released,order:resting}]);
  current={...current,held:0n};
  await assert.rejects(read(resting));
  assert.deepEqual(await read({...current,archived:true}),[{...released,order:current}]);
  const archived={...current,archived:true};
  current={...current,id:99n};
  await assert.rejects(read(archived),/invalid staged limit link/);
});

test('history compares all ticket fields across decoded map prototypes',async()=>{
  const ticket=Object.assign(Object.create(null),resting);
  const {history}=fixture(()=>({code:0,revision:8n,now_ns:start+7n,
    next:0n,rows:[detail(released,ticket)]}));
  const state={revision:8n,markets:[{asset:1,orders:[{...resting,archived:false}]}]};
  const wallet={member:true,assets:[{held:resting.held},{held:0n}]};
  const rows=await history(alice,state,wallet);
  assert.equal(rows[0].order.held,101_101_000n);
  ticket.fee+=1n;
  await assert.rejects(history(alice,state,wallet),/invalid staged receipt page/);
  // Even an internally consistent receipt must match the account snapshot.
  Object.assign(ticket,{fee:resting.fee,status:3,held:0n});
  await assert.rejects(history(alice,state,wallet),/differs from account snapshot/);
});

const byId={...lookup,type:'cancelReleased',orderId:'3'};
const closed={...resting,status:3,held:0n};
const filled={...resting,status:2,filled:resting.amount,remaining:0n,held:0n,
  gross:201_000_000n,fee:150_500n};

test('ID cancellation requires the new method and canonical nonzero u64 identifiers',async()=>{
  const legacy=fixture(()=>assert.fail());
  await assert.rejects(legacy.run(alice,byId));
  assert.deepEqual(legacy.calls,[]);
  const {run,calls}=fixture(()=>assert.fail(),true,true);
  for(const field of ['key','orderId']){
    for(const v of [3,'03','-1','0','3.0',String(1n<<64n)])
      await assert.rejects(run(alice,{...byId,[field]:v}));
  }
  await assert.rejects(run(alice,{...byId,cutoff:'3'}));
  assert.deepEqual(calls,[]);
});

test('ID cancellation requires both owner handles and a valid joined limit before dispatch',async()=>{
  let tx=detail(released,resting);
  const {run,calls,records}=fixture((who,method,k)=>{
    assert.deepEqual([method,k],['stage_detail',key]);
    return who===bo?detail({code:8}):tx;
  },true,true);
  assert.deepEqual(await run(bo,{...byId,user:'Bo'}),{code:8,receipt:null});
  const mismatch={code:16,receipt:null};
  assert.deepEqual(await run(alice,{...byId,orderId:String(key)}),mismatch);
  for(tx of [detail(waiting),detail({...released,status:2}),
    detail({...released,key:3n},{...resting,key:3n})])
    assert.deepEqual(await run(alice,byId),mismatch);
  for(tx of [detail(released,{...resting,id:4n}),detail(released,{...resting,held:resting.held-1n}),
    detail(released,{...resting,status:3}),detail(released,{...resting,kind:2})])
    await assert.rejects(run(alice,byId));
  tx=detail(released,resting);
  records.set('Alice/'+key,{item:limit,owner:bo.toText(),stage:'unknown'});
  assert.deepEqual(await run(alice,byId),mismatch);
  assert.equal(records.get('Alice/'+key).stage,'unknown');
  assert.ok(calls.every(([,method])=>method==='stage_detail'));
});

test('the maximum ID reaches one exact update and a committed cancellation replays read-only',async()=>{
  const id=(1n<<64n)-1n,request={...byId,orderId:String(id)};
  const receipt={...released,order_id:id};
  let order={...resting,id};
  const {run,calls}=fixture((who,method)=>{
    if(method==='stage_detail')return detail(receipt,order);
    order={...closed,id};
    return 0;
  },true,true);
  const expected={code:0,receipt:{...receipt,order:{...closed,id}}};
  assert.deepEqual(await run(alice,request),expected);
  assert.deepEqual(await run(alice,request),expected);
  const read=[alice,'stage_detail',key];
  assert.deepEqual(calls,[read,[alice,'cancel_released',id],read,read]);
});

test('a later fill wins cancellation and visible expiry still requires a committed release',async()=>{
  for(const [initial,code,final] of [
    [resting,13,filled],
    [{...resting,status:4},0,{...closed,status:4}],
  ]){
    let order=initial;
    const {run,calls}=fixture((who,method)=>{
      if(method==='stage_detail')return detail(released,order);
      order=final;
      return code;
    },true,true);
    const reply={code,receipt:{...released,order:final}};
    assert.deepEqual(await run(alice,byId),reply);
    assert.deepEqual(await run(alice,byId),reply);
    assert.deepEqual(calls.map(c=>c[1]),['stage_detail','cancel_released','stage_detail','stage_detail']);
  }
});

test('a lost ID cancellation reply is recovered through the original key without a second write',async()=>{
  let order=resting;
  const {run,calls}=fixture((who,method)=>{
    if(method==='stage_detail')return detail(released,order);
    order=closed;
    throw Error('Reply lost after cancellation');
  },true,true);
  await assert.rejects(run(alice,byId),/Reply lost/);
  assert.deepEqual(await run(alice,lookup),{code:0,receipt:{...released,order:closed}});
  assert.deepEqual(calls,[[alice,'stage_detail',key],[alice,'cancel_released',3n],[alice,'stage_detail',key]]);
});

test('ID cancellation preserves refusals and rejects changed IDs or release evidence after dispatch',async()=>{
  const before=detail(released,resting);
  for(const next of [before,detail({...released,order_id:4n},{...closed,id:4n}),
    detail({...released,round:3n},closed)]){
    let current=before;
    const {run,calls}=fixture((who,method)=>{
      if(method==='stage_detail')return current;
      current=next;
      return next===before?251:0;
    },true,true);
    assert.deepEqual(await run(alice,byId),next===before?
      {code:251,receipt:{...released,order:resting}}:{code:16,receipt:null});
    assert.deepEqual(calls.map(c=>c[1]),['stage_detail','cancel_released','stage_detail']);
  }
});

test('stall gateway pins explicit consent and recovers a lost reply without a second write',async()=>{
  for(const [request,write,status] of [[limit,'stage_stall_limit',49],[fok,'stage_stall_fok',33]]){
    const until=start+30_000_000_000n;
    const item={...request,stall:true,deadline:String(until)};
    const legacy=fixture(()=>assert.fail(),true,true);
    await assert.rejects(legacy.run(alice,item));
    assert.deepEqual(legacy.calls,[]);
    let receipt={...waiting,status,deadline_ns:until};
    const {calls,records,run}=fixture((who,method)=>{
      if(method===write)throw Error('Reply lost after commit');
      assert.equal(method,'stage_detail');
      return detail(receipt);
    },true,true,true);
    for(const stall of [1,false,'true'])await assert.rejects(run(alice,{...item,stall}));
    await assert.rejects(run(alice,item),/Reply lost/);
    const {stall,...short}=item;
    assert.deepEqual(await run(alice,short),{code:10,receipt:null});
    assert.deepEqual(calls,[[alice,write,1,key,0,waiting.amount,waiting.price,1n,until]]);
    receipt={...receipt,status:status===49?33:49};
    assert.deepEqual(await run(alice,lookup),{code:16,receipt:null});
    assert.equal(records.get('Alice/'+key).stage,'unknown');
    receipt={...receipt,status:status===49?57:35,source:5,final_ns:start+15_000_000_000n};
    assert.deepEqual(await run(alice,item),{code:0,receipt});
    assert.equal(records.get('Alice/'+key).stage,'returned');
    assert.deepEqual(calls.slice(1),[[alice,'stage_detail',key],[alice,'stage_detail',key]]);
  }
});

test('stall ID cancellation checks the effective price before a write',async()=>{
  const until=start+30_000_000_000n;
  const receipt={...released,status:50,source:3,dispatch_ns:start-1n,
    observed_ns:start,applied_ns:start,mark:9_810_000_000n,final_ns:deadline,deadline_ns:until};
  const order={...resting,deadline_ns:until,created_ns:deadline,price:10_006_200_000n,held:100_162_062n};
  let active=resting;
  const {run,calls}=fixture((who,method)=>{
    if(method==='stage_detail')return detail(receipt,active);
    assert.equal(method,'cancel_released');
    active={...order,status:3,held:0n};
    return 0;
  },true,true,true);
  for(active of [{...order,price:receipt.price},{...order,held:resting.held},
    {...order,price:order.price+1n}])await assert.rejects(run(alice,byId));
  assert.deepEqual(calls.map(c=>c[1]),['stage_detail','stage_detail','stage_detail']);
  active=order;
  const after=await run(alice,byId);
  assert.equal(after.receipt.order.status,3);
  assert.equal(after.receipt.price,receipt.price);
  assert.equal(after.receipt.order.price,order.price);
  assert.deepEqual(calls.slice(3).map(c=>c[1]),['stage_detail','cancel_released','stage_detail']);
});

test('a sell with impossible proceeds cannot authorize a by-ID cancellation',async()=>{
  for(const stall of [false,true]){
    const until=stall?start+30_000_000_000n:deadline;
    const receipt={...released,side:1,reserved:waiting.amount,price:8_000_000_000n,
      ...(stall?{status:50,source:3,dispatch_ns:start-1n,mark:10_000_000_000n,
        final_ns:deadline,deadline_ns:until}:{})};
    const order={...resting,side:1,held:resting.remaining,created_ns:receipt.final_ns,
      price:stall?9_800_000_000n:receipt.price,deadline_ns:until};
    for(const gross of [1_000_000n,stall?80_000_000n:79_000_000n]){
      const fee=gross/1000n;
      const {run,calls}=fixture(()=>detail({...receipt,gross,fee},{...order,gross,fee}),true,true,true);
      await assert.rejects(run(alice,byId),/mismatched staged order/);
      assert.deepEqual(calls,[[alice,'stage_detail',key]]);
    }
  }
});
