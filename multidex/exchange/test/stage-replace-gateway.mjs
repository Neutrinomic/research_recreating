// The actor makes both decisions in one update. No standalone cancellation,
// placement, transfer, clock input or fallback to immediate replacement.
import {assessStageReplacement,boundStageReplacement,isAbsentParentStage} from '../client/stage-replace.mjs';
import {assets} from './ledgers.mjs';
import {joinStage} from './stages.mjs';

const units=assets.map(([,decimals])=>({decimals}));
export const supportsStageReplacement=wire=>Boolean(wire.replace_with_stage&&wire.stage_replacement&&
  wire.stage_detail&&wire.order_status);

export function createStageReplacementGateway({api,records,people,exchange,enabled,priceGuard=false,unknownMaker,unsettled,check,json}) {
  return async item=>{
    const {user,type}=item,who=people.get(user);
    check(enabled&&who);
    const scope={user,principal:who.toText(),exchange};
    if(type==='stageReplaceParent'){
      check(Object.keys(item).length===3&&typeof item.key==='string'&&
        /^[1-9]\d{0,19}$/.test(item.key)&&BigInt(item.key)<1n<<64n);
      const old=BigInt(item.key),origin=records.get(user+'/'+item.key);
      const stage=joinStage(await api(who,'stage_detail',old));
      if(origin?.stage==='returned'&&(origin.item.type==='stage'||origin.sequence))
        check(stage.code===0&&stage.key===old&&(!origin.sequence||origin.sequence===stage.sequence));
      return {...scope,key:item.key,stage};
    }
    check(boundStageReplacement(item,scope));
    const guarded=item.rule===2;
    check(!guarded || priceGuard);
    const request=Object.freeze({...item,type:'stageReplace'});
    const writing=type==='stageReplace';
    const refusal=code=>({code,...scope,request,receipt:null,parent:null,successor:null});
    const key=BigInt(request.key),old=BigInt(request.oldKey),id=user+'/'+key;
    if(writing&&!records.has(id)){
      if(unknownMaker(user))return refusal(9);
      if(records.size>=448)return refusal(7);
      if(await unsettled(who,user))return refusal(9);
    }
    let entry=records.get(id);
    // Both sets of fields must agree. A legacy request is a strict subset
    // of rule 2 and can never identify a reviewed price decision.
    if(entry&&(Object.keys(entry.item).length!==Object.keys(request).length||
        !Object.keys(request).every(k=>Object.hasOwn(entry.item,k)&&entry.item[k]===request[k]))){
      check(writing);
      return refusal(10);
    }

    // Pin the reviewed fields before dispatch. Duplicate submissions can
    // only read evidence, even when the update or a later query threw.
    const dispatch=writing&&!entry;
    let receipt;
    if(dispatch){
      const {asset,side,waiting,extended}=request;
      const terms=Object.freeze({asset,side,limit:true,stall:extended,amount:BigInt(request.amount),
        price:BigInt(request.price),epoch:BigInt(request.epoch),deadline:BigInt(request.deadline)});
      entry={user,owner:scope.principal,item:request,terms,stage:'unknown'};
      records.set(id,entry);
      const args=[old,BigInt(request.parentId),waiting,key,asset,side,
        terms.amount,terms.price,terms.epoch,terms.deadline,extended];
      receipt=guarded ? await api(who,'replace_with_stage_guarded',...args,
        BigInt(request.round),BigInt(request.mark),BigInt(request.touch)) :
        await api(who,'replace_with_stage',...args);
    }else{
      if(writing&&entry.result)return entry.result;
      receipt=await api(who,'stage_replacement',key);
    }

    const reply={code:0,...scope,receipt,parent:null,successor:null};
    if(receipt.cancelled){
      if(guarded)reply.evidence=await api(who,'guard_evidence',key);
      // One stage_detail read includes the final ticket for a released
      // parent. Only a confirmed absence needs a separate order lookup.
      const detail=await api(who,'stage_detail',old),joined=joinStage(detail);
      if(request.waiting)reply.parent=joined;
      else{
        const stage=detail.receipt,origin=records.get(user+'/'+old);
        const knownStage=origin?.stage==='returned'&&origin.item.type==='stage';
        const sequence=entry?.parentSequence??origin?.sequence;
        if(!knownStage&&!sequence&&isAbsentParentStage(JSON.parse(json(stage)))){
          const [ticket]=await api(who,'order_status',[old]);
          if(ticket?.some)reply.parent={...ticket.some,stage};
        }else if(joined.order&&(sequence===undefined||sequence===stage.sequence))
          reply.parent={asset:stage.asset,order:joined.order,stage};
      }
      if(receipt.parked)reply.successor=joinStage(await api(who,'stage_detail',key));
    }else if(dispatch)reply.request=request;
    else if(entry?.result)reply.entry={stage:'returned',item:entry.item,result:entry.result};

    // Validate every read, including after a gateway restart. An empty
    // owner read cannot clear uncertainty without the original rejection.
    const {kind}=assessStageReplacement(item,JSON.parse(json(reply)),{...scope,assets:units});
    if(kind==='pending')return {...reply,parent:null,successor:null};
    if(entry?.stage==='unknown'){
      entry.stage='returned';
      if(kind==='rejected')entry.result=reply;
      if(kind==='parked')entry.sequence=receipt.sequence;
      if(reply.parent?.stage)entry.parentSequence=reply.parent.stage.sequence;
    }
    return reply;
  };
}
