import {boundGuard,checkedGuardEvidence} from './price-guard.mjs';

// A cancelled order and a matching new order are not proof that the two
// belonged to the same decision. Only the owner's decision binds both.
export const boundReplacement=item=>item?.type==='replace'&&'principal' in item;
export const replacementSlot=scope=>'icrc-desk.replace.'+scope?.exchange+'.'+scope?.principal;
const check=ok=>{
  if(!ok)throw Error('Replacement receipt unavailable or inconsistent. Check the original request again. Do not send again.');
};
const uint=(s,bits=64)=>typeof s==='string'&&/^[1-9]\d{0,38}$/.test(s)&&BigInt(s)<1n<<BigInt(bits);
const terms=['type','user','key','token','oldKey','amount','price','deadline','principal','exchange','oldId','side'];
const guarded=[...terms,'rule','conversion','epoch','round','mark','touch'];
export function replacementTerms(item,scope){
  check(boundReplacement(item)&&boundGuard(item));
  const keys=item.rule===2?guarded:terms;
  check(Object.keys(item).length===keys.length&&keys.every(k=>Object.hasOwn(item,k))&&
    ['user','principal','exchange'].every(k=>typeof item[k]==='string'&&item[k].trim()&&item[k]===scope?.[k])&&
    [1,2,3,4].includes(item.token)&&[0,1].includes(item.side)&&
    uint(item.oldId)&&uint(item.oldKey)&&uint(item.key)&&item.oldKey!==item.key&&
    uint(item.amount,128)&&uint(item.price,128)&&(item.deadline==='0'||uint(item.deadline)));
}

export function replacementDecision(item,scope,reply){
  replacementTerms(item,scope);
  check(reply?.user===scope.user&&reply.principal===scope.principal&&reply.exchange===scope.exchange&&reply.market===item.token&&reply.code===0);
  const {receipt:r,order:o,related}=reply,old=related?.order;
  check(r?.rule===(item.rule??1)&&r.key===item.key&&r.old_key===item.oldKey&&r.side===item.side&&r.asset===item.token&&
    r.amount===item.amount&&r.price===item.price&&r.deadline_ns===item.deadline&&
    uint(r.revision)&&uint(r.when_ns)&&r.cancelled===true&&r.placed===(r.code===0)&&
    ([0,3,5,6,7,12].includes(r.code)||r.rule===2&&[24,25,26].includes(r.code))&&checkedGuardEvidence(item,reply));
  check(related?.asset===item.token&&old?.id===item.oldId&&old.key===item.oldKey&&old.side===item.side&&
    old.status===3&&old.held==='0');
  if(r.placed)check(o?.key===item.key&&uint(o.id)&&BigInt(o.id)>BigInt(old.id)&&o.side===item.side&&
    o.amount===item.amount&&o.price===item.price&&o.deadline_ns===item.deadline&&o.kind===0&&o.route_peer==='0');
  else check(o===null&&Array.isArray(reply.fills)&&reply.fills.length===0);
  return {code:r.code,cancelled:true,placed:r.placed};
}

// A preflight rejection makes no exchange decision. A blank receipt by
// itself cannot distinguish that outcome from a request still in flight.
export function replacementResponse(item,scope,reply,ack){
  const r=reply?.receipt,entry=reply?.entry;
  if(r?.cancelled===false){
    replacementTerms(item,scope);
    check(!Object.hasOwn(reply,'evidence')&&
      reply.user===scope.user&&reply.principal===scope.principal&&reply.exchange===scope.exchange&&
      reply.code===0&&reply.market===item.token&&r.key===item.key&&r.rule===0&&r.code===0&&
      r.placed===false&&r.old_key==='0'&&r.asset===0&&r.side===0&&r.amount==='0'&&r.price==='0'&&
      r.deadline_ns==='0'&&r.revision==='0'&&r.when_ns==='0'&&entry?.stage==='returned'&&
      entry.user===item.user&&JSON.stringify(entry.item)===JSON.stringify(item));
    const result=entry.result;
    check([1,2,3,4,5,6,7,8,9,10,12,13,14,18,22,23,251].includes(result?.code)&&
      (result.cancelled===false&&result.placed===false||
        [4,9].includes(result.code)&&result.cancelled===undefined&&result.placed===undefined));
    if(ack)check(ack.code===result.code&&ack.cancelled===result.cancelled&&ack.placed===result.placed);
    return result;
  }
  const result=replacementDecision(item,scope,reply);
  if(ack)check(ack.code===result.code&&ack.cancelled===true&&ack.placed===result.placed);
  return result;
}
