// Installed C13 controls. The pool, ledgers and generated Wire codecs stay
// unchanged. Each trial substitutes only decoded responses to local queries.
import assert from 'node:assert/strict';
import {pocket} from '../upgrades/pocket.mjs';
import {releases,V5} from './images.mjs';
import {observe} from './observe.mjs';
import {orderFixture} from './order-exit.mjs';
export {args} from './order-exit.mjs';

// Keep the actual caller with the response. In particular the public book
// and an LP's book use the same method and can have identical contents.
function altered({pic,wire},changes,edited) {
  const callers=new WeakMap();
  const view={...wire};
  for(const [name,project] of Object.entries(changes)) {
    const method=wire[name];
    assert.equal(method.mode,'query');
    view[name]={...method,decodeResponse(raw) {
      const actual=method.decodeResponse(raw);
      const altered=project(actual,callers.get(raw));
      if(altered!==actual) edited.add(name);
      return altered;
    }};
  }
  return {wire:view,pic:{client:pic.client,async queryCall(request) {
    const raw=await pic.queryCall(request);
    callers.set(raw,request.sender.toText());
    return raw;
  }}};
}

export async function seed(ctx) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const images=await releases('direct');
  const {gov,targets:[target]}=await orderFixture(ctx,images);
  const {id:pool,owners,ledgers,roles,lp,trader}=target;
  const input={pic:ctx.pic,wire:images.source.wire,pool,gov,owners,ledgers,roles};
  const before=await observe(input);
  const {positions,orders}=before.business.lp;
  assert.deepEqual(orders.upper.map(r=>[r.position,r.order,r.limit,r.input0,r.input1]),
    [['2','1',120,'2999','0'],['3','2',120,'2999','0']]);
  assert.deepEqual(orders.lower,[]);
  assert.equal(positions.length,3);
  assert.equal(before.business.receipts.open.length,1);
  assert.equal(before.mode,0);
  assert.equal(before.paused,false);

  const passed=[];
  async function reject(label,changes,reason) {
    const edited=new Set();
    const replacements=altered(input,changes,edited);
    await assert.rejects(observe({...input,...replacements}),{name:'AssertionError',message:reason},label);
    assert.deepEqual([...edited].sort(),Object.keys(changes).sort(),label+' must alter the intended replies');
    passed.push(label);
  }
  const by=(principal,change)=>(row,who)=>who===principal.toText()?change(row):row;
  const book=(label,edit)=>reject(label,{limit_orders:by(gov,b=>({...b,upper:edit(b.upper)}))},
    /public resting orders/);
  const first=patch=>([a,b])=>[{...a,...patch},b];
  await book('Missing',([a])=>[a]);
  await book('Duplicate',([a])=>[a,a]);
  await book('Sibling',first({position:1n}));
  await book('WrongId',first({order:99n}));
  await book('WrongSide',first({upper_order:false}));
  await book('Input',first({input1:1n}));
  await book('SwapTime',rows=>rows.toReversed());
  await reject('WrongOwner',{limit_orders:by(lp,b=>({...b,upper:b.upper.slice(1)}))},/owner resting orders/);
  await reject('Newest',{sorted_user_limit_orders:by(lp,rows=>rows.toReversed())},/newest orders/);

  const p=positions.find(p=>p.id==='2');
  const progress={position:2n,order:1n,state:2,limit:120,upper_order:true,placed:BigInt(p.placed),
    attempts:0,retry_at:0n,remaining:p.liquidity.map(BigInt)};
  const pending={some:{...progress,state:5,attempts:1,retry_at:progress.placed+10000000000n}};
  await reject('Selected',{limit_order_queue:q=>({...q,stack:[progress]})},/drain order queue/);
  await reject('Executing',{limit_order_queue:q=>({...q,pending})},/drain order queue/);
  await reject('Mixed',{limit_order_queue:()=>({pending,stack:[{...progress,order:2n,position:3n}]})},
    /drain order queue/);
  await reject('SelectedLock',{position:p=>p.id===2n?{...p,state:2}:p},/drain order queue/);
  await reject('ExecutingLock',{position:p=>p.id===2n?{...p,state:5}:p},/drain order queue/);
  await reject('Unlinked',{position:p=>p.id===2n?{...p,state:0}:p},/unexpected unlocked order/);
  await reject('FalseFailure',{failed_limit_orders:by(trader,()=>[{...progress,state:6}])},/failed order count/);
  const converted=row=>({...row,tick:180});
  await reject('NewMatch',{metadata:converted,market_snapshot:r=>({some:converted(r.some)})},
    /converted order/);
  const history=(label,change)=>reject(label,{order_history:by(lp,page=>
    page.rows.length?change(page):page)},/order history/);
  await history('Gap',page=>({...page,rows:page.rows.slice(1)}));
  await history('WrongEvent',page=>({...page,rows:page.rows.map(row=>({...row,position:1n}))}));
  await history('Terminal',page=>({...page,rows:page.rows.map(row=>({...row,
    state:{some:4},exit:{some:9n},settled:true}))}));
  await history('Loop',page=>({...page,next:{some:0n}}));
  await reject('FalseExit',{order_result:by(lp,()=>({request:9n,position:2n,state:4}))},/order result/);
  await reject('WrongReceipt',{liquidity_receipt:by(lp,r=>r.order===1n?{...r,paid0:1n}:r)},
    /order receipt/);
  await reject('WrongStatus',{operation:by(lp,r=>r.id===6n?{...r,settled:false}:r)},
    /order operation/);

  // Both projections agree on the wrong amount. The verifier still has
  // independent evidence from the liquidity, range and original placement.
  const wrongPrincipal=p=>p.id===2n?{...p,principal0:p.principal0+1n}:p;
  await reject('WrongPrincipal',{position:wrongPrincipal,
    position_page:page=>({...page,rows:page.rows.map(wrongPrincipal)})},/current order principal/);
  const wrongInput=page=>({...page,rows:page.rows.map(item=>{
    const {record}=item;
    const detail=record.liquidity?.some;
    if(detail?.op!==7 || detail.order!==1n) return item;
    const commit=detail.commit.some;
    const order_input={some:{amount0:3000n,amount1:0n}};
    return {...item,record:{...record,liquidity:{some:{...detail,commit:{some:{...commit,order_input}}}}}};
  })});
  await reject('WrongOriginal',{transaction_archive:wrongInput,get_pending_sync_data:wrongInput},
    /original order input/);

  assert.equal(new Set(passed).size,passed.length);
  assert.deepEqual(await observe(input),before,'controls must leave the entire inventory unchanged');
  console.log('UPGRADE14_CONTROLS',JSON.stringify({count:passed.length,passed}));
  return 'Rejected '+passed.length+' changed order observations on a local registered pool.';
}
