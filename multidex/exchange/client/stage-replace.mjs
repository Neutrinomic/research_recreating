import {checkedTicket} from './recovery.mjs';
import {checkedStage,stageCode,stageStatus} from './staging.mjs';
import {boundGuard,checkedGuardEvidence,priceErrors} from './price-guard.mjs';

const terms=['type','user','principal','exchange','oldKey','parentId','waiting','key',
  'asset','side','amount','price','epoch','deadline','extended'];
const guarded=[...terms,'rule','conversion','round','mark','touch'];
const identity=['user','principal','exchange'];
const positive=(v,bits=64)=>typeof v==='string'&&/^[1-9]\d{0,38}$/.test(v)&&BigInt(v)<1n<<BigInt(bits);
const scoped=(value,scope)=>identity.every(k=>typeof value?.[k]==='string'&&
  value[k].trim().length>0&&value[k]===scope?.[k]);
const same=(value,expected)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===Object.keys(expected).length&&
  Object.keys(expected).every(k=>Object.hasOwn(value,k)&&value[k]===expected[k]);

export function boundStageReplacement(item,scope){
  const keys=item?.rule===2?guarded:terms;
  return scoped(item,scope)&&boundGuard(item)&&Object.keys(item).length===keys.length&&keys.every(k=>Object.hasOwn(item,k))&&
    ['stageReplace','stageReplaceStatus'].includes(item.type)&&[1,2,3,4].includes(item.asset)&&
    [0,1].includes(item.side)&&typeof item.waiting==='boolean'&&typeof item.extended==='boolean'&&
    item.oldKey!==item.key&&['oldKey','parentId','key','epoch','deadline'].every(k=>positive(item[k]))&&
    positive(item.amount,128)&&positive(item.price,128);
}

const reasons={
  ...priceErrors,
  1:'Authentication required.',3:'Trading is paused.',4:'Account unavailable.',
  5:'Invalid request or unsupported quantity.',6:'Insufficient spendable funds.',
  7:'Exchange busy or capacity reached.',8:'Parent unavailable.',9:'Another request is pending.',
  10:'Request key, parent or pricing epoch conflict.',12:'Invalid or expired successor deadline.',
  13:'Parent expired, closed or changed phase.',14:'The waiting order is still committed.'
};
const pending=()=>({kind:'pending',message:'Staged replacement unconfirmed. Check status for the original request. Do not send it again.'});
const blank=(key,code)=>({key,code,cancelled:false,parked:false,rule:0,old_key:'0',parent_id:'0',
  waiting:false,asset:0,side:0,amount:'0',price:'0',epoch:'0',deadline_ns:'0',extended:false,
  sequence:'0',revision:'0',when_ns:'0'});
export const isBlankStageReplacement=(receipt,key)=>same(receipt,blank(key,0));

// stage_detail uses the empty StageReceipt with code 8 for an ordinary
// ticket. A missing or malformed response cannot stand in for that result.
const noStage={code:8,asset:0,side:0,status:0,source:0,key:'0',sequence:'0',ordinal:'0',epoch:'0',
  created_ns:'0',deadline_ns:'0',final_ns:'0',order_id:'0',round:'0',dispatch_ns:'0',observed_ns:'0',
  applied_ns:'0',amount:'0',price:'0',reserved:'0',gross:'0',fee:'0',mark:'0'};
export const isAbsentParentStage=stage=>same(stage,noStage);

// An empty owner query alone is also possible before execution or after
// rollback. Only a returned update with the exact approval proves refusal.
function preflight(item,result){
  if(result.parent!==null||result.successor!==null||Object.hasOwn(result,'evidence'))return pending();
  const approval={...item,type:'stageReplace'};
  if(item.type==='stageReplaceStatus'){
    const entry=result.entry;
    if(result.code!==0||!isBlankStageReplacement(result.receipt,item.key)||entry?.stage!=='returned'||
      !same(entry.item,approval)||entry.result?.code!==0)return pending();
    result=entry.result;
  }
  if(!scoped(result,item)||!same(result.request,approval)||result.parent!==null||result.successor!==null||
    Object.hasOwn(result,'evidence'))
    return pending();
  const code=result.code===0?result.receipt?.code:result.code;
  if(result.code===0){
    const early=[1,4,5,7,8,10,13,14,23].includes(code)||item.rule===2&&[12,22].includes(code);
    if(!early||!same(result.receipt,blank(item.key,code)))return pending();
  }else if(![7,9,10].includes(code)||result.receipt!==null)return pending();
  return {kind:'rejected',code,message:'Staged replacement refused before cancellation. '+reasons[code]};
}

const withinCancellationWindow=stage=>BigInt(stage.created_ns)+3_000_000_000n<=BigInt(stage.final_ns)&&
  BigInt(stage.final_ns)<BigInt(stage.deadline_ns);
function cancelledParent(item,parent,when,assets){
  const {oldKey,parentId,asset,side}=item;
  if(parent?.asset!==asset)return false;
  if(item.waiting){
    checkedStage(parent,{type:'stageStatus',key:oldKey},assets);
    return parent.sequence===parentId&&parent.side===side&&parent.epoch===item.epoch&&
      [4,20].includes(stageCode(parent))&&parent.final_ns===when&&withinCancellationWindow(parent);
  }
  const {order,stage}=parent;
  if(!same(parent,{asset,order,stage})||order?.id!==parentId||order.status!==3||order.held!=='0'||![0,3].includes(order.kind))
    return false;
  if(!isAbsentParentStage(stage)){
    // The release fixes the effective limit and the taker portion of
    // proceeds and fees. Later fills must satisfy the maker bounds.
    if(stage?.asset!==asset||stageCode(stage)!==18||'order' in stage)return false;
    checkedStage({...stage,order},{type:'stageStatus',key:oldKey},assets);
  }
  // Fills can advance after review. Validate the final remainder against
  // the ticket's own quantity, independently of the full new quantity.
  checkedTicket(order,{type:'order',user:item.user,key:oldKey,token:asset,side,kind:order.kind,
    amount:order.amount,price:order.price,deadline:order.deadline_ns});
  return BigInt(order.created_ns)<=BigInt(when)&&
    (order.deadline_ns==='0'||BigInt(when)<BigInt(order.deadline_ns));
}

export function assessStageReplacement(item,result,scope){
  if(!boundStageReplacement(item,scope)||!scoped(result,scope))return pending();
  const {receipt:r,parent,successor}=result;
  if(r?.cancelled!==true)return preflight(item,result);
  if(result.code!==0||![0,3,5,6,7,12,24,25,26].includes(r.code)||!positive(r.revision)||!positive(r.when_ns)||
    !checkedGuardEvidence(item,result)||
    !same(r,{code:r.code,cancelled:true,parked:r.code===0,key:item.key,rule:item.rule??1,old_key:item.oldKey,
      parent_id:item.parentId,waiting:item.waiting,asset:item.asset,side:item.side,amount:item.amount,
      price:item.price,epoch:item.epoch,deadline_ns:item.deadline,extended:item.extended,
      sequence:r.code===0?r.sequence:'0',revision:r.revision,when_ns:r.when_ns}))return pending();
  const assets=scope.wallet?.assets??scope.assets;
  try{
    if(!cancelledParent(item,parent,r.when_ns,assets))return pending();
    if(!r.parked){
      if(successor!==null)return pending();
      return {kind:'cancelled',code:r.code,message:'Parent cancelled. No successor was parked. '+reasons[r.code]};
    }
    // The successor may already have released or closed by the time the
    // owner recovers it. Bind its original terms and report its current state.
    checkedStage(successor,{...item,policy:'limit',stall:item.extended||undefined},assets);
    if(successor.sequence!==r.sequence||successor.created_ns!==r.when_ns||
      stageCode(successor)===20&&!withinCancellationWindow(successor))return pending();
    const origin=item.waiting?parent:parent.stage;
    if(BigInt(r.sequence)<=BigInt(origin.sequence)||BigInt(successor.ordinal)<=BigInt(origin.ordinal))return pending();
    if(!item.waiting&&successor.order&&BigInt(successor.order.id)<=BigInt(item.parentId))return pending();
    const state=stageStatus(successor.status,successor.order,successor.source);
    const detail=state==='Held'?'Waiting for a later price round.':'Current status is '+state.toLowerCase()+'.';
    return {kind:'parked',code:0,message:'Parent cancelled. Staged limit parked. '+detail};
  }catch{
    return pending();
  }
}
