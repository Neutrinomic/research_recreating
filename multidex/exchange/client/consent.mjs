import {boundReplacement,replacementSlot,replacementTerms} from './replacement.mjs';
import {boundStageReplacement} from './stage-replace.mjs';
import {recoveryRequest,sameOrder} from './recovery.mjs';
import {poolAction,validatePoolIntent,originalPoolIntent} from './pools.mjs';

// Both replacement modes compete for the same owner slot. Status reads
// never qualify as instructions, even if they contain all the same terms.
const replacement=item=>boundReplacement(item)||item?.type==='stageReplace';
function validateReplacement(item,current){
  if(item?.type!=='stageReplace')return replacementTerms(item,current);
  if(!boundStageReplacement(item,current))throw Error('Staged replacement terms changed.');
}

// One origin, installation and caller. A page may inspect an existing
// receipt without becoming the signer of the original request.
function read(store,slot,user) {
  const serialized=store.getItem(slot);
  if(!serialized)return null;
  const item=JSON.parse(serialized);
  if(item.user!==user||typeof item.key!=='string'||!/^[1-9]\d{0,19}$/.test(item.key))
    throw Error('Unrecognised local receipt');
  return item;
}

export function pending(slot,user,current) {
  if(!user||!slot)return null;
  try {
    const exit=readExit(current);
    if(exit){
      if(exit.item.user!==user)throw Error('Withdrawal account changed.');
      return exit.item;
    }
    return pendingBehindExit(slot,user,current);
  }catch{
    return {unreadable:true};
  }
}

// For a status check only. Admission always consults pending(), including
// the independent withdrawal even after the stage marker is gone.
export function pendingBehindExit(slot,user,current) {
  if(!user||!slot)return null;
  try {
    const shared=read(localStorage,slot,user),selected=read(sessionStorage,slot,user);
    if(current?.principal&&current?.exchange){
      const backup=JSON.parse(localStorage.getItem(replacementSlot(current)));
      if(shared?.type==='stageReplace'||backup?.item?.type==='stageReplace'){
        validateReplacement(backup.item,current);
        const same=other=>JSON.stringify(other)===JSON.stringify(backup.item);
        if(backup.item.type!=='stageReplace'||!same(read(localStorage,backup.slot,user))||
           (shared&&!same(shared)))throw Error('Staged replacement marker changed.');
        return backup.item;
      }
      if(!shared&&backup!==null){
        validateReplacement(backup.item,current);
        return backup.item;
      }
    }
    // A wallet may have returned the direct deposit block after confirmation.
    if(shared?.type==='push'&&shared.key===selected?.key&&selected.block)
      return {...shared,block:selected.block};
    return shared||selected||cancellations(slot,user)[0]||null;
  } catch {
    // Unreadable state cannot authorize a fresh instruction.
    return {unreadable:true};
  }
}

// A reconnected tab has a fresh session slot. Coordinate the short
// storage change across both sessions for the same wallet and exchange.
function walletLock(slot,current,operation){
  return navigator.locks.request(slot,()=>current?.principal&&current?.exchange?
    navigator.locks.request(replacementSlot(current),operation):operation());
}

// Keep an independently reviewed withdrawal across desk sessions. Either
// decision can settle first without consuming the other recovery marker.
export const exitSlot=current=>replacementSlot(current)+'.withdrawal';
const fields=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
function validExit(record,current){
  if(!fields(record,['item','stage','fee','ledger']))return false;
  const {item,stage,fee,ledger}=record;
  if(stage?.type!=='stageReplace'||!boundStageReplacement(stage,current)||
     !fields(item,['type','user','key','token','amount','expires'])||
     item.type!=='withdraw'||item.user!==stage.user||!positive(item.key)||
     item.key===stage.key||item.key===stage.oldKey||![0,1,2,3,4].includes(item.token)||
     !positive(item.amount,128)||BigInt(item.amount)>48n*10n**25n||!positive(item.expires))return false;
  const asset=current.wallet?.assets?.[item.token];
  return asset?.asset===item.token&&positive(fee,128)&&fee===asset.fee&&
    text(ledger)&&ledger===current.ledgers?.[item.token];
}

export function readExit(current){
  if(!current?.principal||!current.exchange)return null;
  const saved=localStorage.getItem(exitSlot(current));
  if(saved===null)return null;
  const record=JSON.parse(saved);
  if(!validExit(record,current))throw Error('Withdrawal terms changed. Check the original account.');
  return record;
}

export function claimExit(slot,item,stage,current,valid){
  return walletLock(slot,current,async()=>{
    if(!valid()||!slot||!current||readExit(current))return false;
    const asset=current.wallet?.assets?.[item?.token];
    const record={item,stage,fee:asset?.fee,ledger:current.ledgers?.[item?.token]};
    if(!validExit(record,current)||asset.frozen||!positive(asset.free,128)||
       BigInt(item.amount)+BigInt(asset.fee)>BigInt(asset.free)||
       !Array.isArray(current.history)||current.history.some(tx=>tx.key===item.key||
         tx.status>0&&tx.status<4&&!tx.refusedByWallet))return false;
    const same=other=>JSON.stringify(other)===JSON.stringify(stage);
    if(!same(pending(slot,item.user,current))||cancellations(slot,item.user).length)return false;
    const selected=read(sessionStorage,slot,item.user);
    if(selected&&!same(selected))return false;
    const backup=JSON.parse(localStorage.getItem(replacementSlot(current)));
    if(backup&&(!fields(backup,['slot','item'])||!text(backup.slot)||!same(backup.item)||
       cancellations(backup.slot,item.user).length))return false;
    if(!backup){
      // The gateway can rediscover an unknown stage in a new tab. Keep
      // that read-only warning across another restart, even if the payout
      // settles first and the gateway has since forgotten the stage.
      if(!same(selected)||localStorage.getItem(slot)!==null)return false;
      const owner=replacementSlot(current);
      localStorage.setItem(owner,JSON.stringify({slot,item:stage}));
      try{localStorage.setItem(slot,JSON.stringify(stage));}
      catch(error){localStorage.removeItem(owner);throw error;}
      sessionStorage.removeItem(slot);
    }
    localStorage.setItem(exitSlot(current),JSON.stringify(record));
    return true;
  });
}

export function finishExit(slot,record,current){
  return walletLock(slot,current,async()=>{
    const saved=readExit(current);
    if(!saved||!validExit(record,current)||JSON.stringify(saved)!==JSON.stringify(record))
      throw Error('Pending withdrawal changed. Check the original receipt.');
    localStorage.removeItem(exitSlot(current));
  });
}

// Never hold a browser lock across an actor call. A failed write rejects
// admission. Closing the tab after the write leaves the original intent.
export function claim(slot,item,valid,current) {
  return walletLock(slot,current,async()=>{
    if(!valid()||pending(slot,item.user,current))return false;
    // Keep the original marker readable by the old desk. Save its binding
    // first so failing either write never grants permission to trade.
    if(item.type==='order'&&current)
      localStorage.setItem(slot+'.orderOwner',JSON.stringify(recoveryRequest(item,current)));
    if(poolAction(item)){
      validatePoolIntent(item,current);
      if(item.closureGeneration)return false;
      localStorage.setItem(slot+'.poolOwner',JSON.stringify(item));
    }
    if(replacement(item)){
      validateReplacement(item,current);
      const backup=replacementSlot(current);
      localStorage.setItem(backup,JSON.stringify({slot,item}));
      try{localStorage.setItem(slot,JSON.stringify(item));}
      catch(e){localStorage.removeItem(backup);throw e;}
      return true;
    }
    localStorage.setItem(slot,JSON.stringify(item));
    return true;
  });
}

// Compare the key inside the same critical section used by admission.
// A result for the previous request cannot acknowledge a new instruction.
export function acknowledge(slot,user,key,generation) {
  return navigator.locks.request(slot,async()=>{
    for(const store of [localStorage,sessionStorage]){
      const saved=read(store,slot,user);
      if(replacement(saved)||poolAction(saved)||saved?.type==='closeUnusedOrder'||saved?.type==='order'&&localStorage.getItem(slot+'.orderOwner'))continue;
      // Staged cancellation uses the order's key. Only the matching
      // review may acknowledge it, including after a later tab retries.
      if(saved?.key===key && (saved.type==='stageCancel'?saved.generation:undefined)===generation)
        store.removeItem(slot);
    }
  });
}

// A successful transfer receipt survives changes to the wallet and pool.
// Only the originating desk session and exact review can clear its marker.
export function poolBinding(slot,item,current){
  validatePoolIntent(item,current);
  if(localStorage.getItem(slot)!==JSON.stringify(item)||
      localStorage.getItem(slot+'.poolOwner')!==JSON.stringify(originalPoolIntent(item)))
    throw Error('Pending pool request changed. Check the original account.');
}

export function claimPoolClosure(slot,previous,closureGeneration,current,valid){
  return navigator.locks.request(slot,async()=>{
    if(!valid()||previous.closureGeneration===closureGeneration)return;
    poolBinding(slot,previous,current);
    const marker={...previous,closureGeneration};
    validatePoolIntent(marker,current);
    localStorage.setItem(slot,JSON.stringify(marker));
    return marker;
  });
}

export function finishPool(slot,item,current,valid){
  return navigator.locks.request(slot,async()=>{
    if(!valid())throw Error('Pool context changed. Check the request again.');
    poolBinding(slot,item,current);
    localStorage.removeItem(slot);
    localStorage.removeItem(slot+'.poolOwner');
  });
}

// A late order response cannot clear a close from another tab under the
// same key. Legacy placements used the session and username in the slot
// without an extra binding. A close always stores the complete scope.
export function orderBinding(slot,item,current){
  const request=recoveryRequest(item,current);
  const saved=read(localStorage,slot,item.user);
  const raw=localStorage.getItem(slot+'.orderOwner'),owner=JSON.parse(raw);
  if(!saved||saved.type!==item.type||saved.generation!==item.generation||
      !sameOrder(recoveryRequest(saved,current).order,request.order)||
      raw!==null&&(!owner||owner.type!=='orderRecovery'||owner.user!==request.user||owner.exchange!==request.exchange||
        owner.principal!==request.principal||!sameOrder(owner.order,request.order)))
    throw Error('Pending order changed. Check the original account before continuing.');
  return request;
}

export function claimClosure(slot,previous,marker,current,valid){
  return navigator.locks.request(slot,async()=>{
    if(!valid()||marker.type!=='closeUnusedOrder'||marker.generation===previous.generation)return false;
    const request=orderBinding(slot,previous,current);
    if(!sameOrder(request.order,recoveryRequest(marker,current).order))return false;
    // Replace the marker atomically before sending. No browser lock is
    // held across dispatch and a lost reply leaves a read-only recovery.
    localStorage.setItem(slot,JSON.stringify(marker));
    return true;
  });
}

export function finishOrder(slot,item,current){
  return navigator.locks.request(slot,async()=>{
    orderBinding(slot,item,current);
    localStorage.removeItem(slot);
    localStorage.removeItem(slot+'.orderOwner');
  });
}

// Public IDs and request keys are different namespaces. Keep the ID and
// immutable ticket terms together, even across a reload or a fresh review.
const positive=(v,bits=64)=>typeof v==='string'&&/^[1-9]\d{0,38}$/.test(v)&&BigInt(v)<(1n<<BigInt(bits));
const text=v=>typeof v==='string'&&v.trim().length>0;
const releasedTerms=['orderId','principal','exchange','asset','side','amount','price','epoch','deadline','policy','stall','effective'];
function validCancellation(r,user){
  if(!r||!text(user)||r.user!==user||!positive(r.key)||!text(r.generation)||
     !Number.isInteger(r.token)||r.token<1||r.token>4)return false;
  if(r.type==='cancel')return r.orderId===undefined;
  return r.type==='cancelReleased'&&r.policy==='limit'&&r.token===r.asset&&
    (r.side===0||r.side===1)&&text(r.principal)&&text(r.exchange)&&
    positive(r.orderId)&&positive(r.epoch)&&positive(r.deadline)&&
    [r.amount,r.price,r.remaining,r.held].every(n=>positive(n,128))&&
    (r.stall===undefined?r.effective===undefined:
      r.stall===true&&positive(r.effective,128)&&(r.side?
        BigInt(r.effective)>=BigInt(r.price):BigInt(r.effective)<=BigInt(r.price)))&&
    BigInt(r.remaining)<=BigInt(r.amount);
}
function sameTarget(a,b){
  return a.type===b.type&&a.key===b.key&&a.token===b.token&&
    (a.type==='cancel'||releasedTerms.every(k=>a[k]===b[k]));
}

// A cancellation can reduce exposure while a payment is unresolved. Keep
// its receipt separate even when the order and payment keys are equal.
export function cancellations(slot,user) {
  if(!slot||!user)return [];
  const saved=localStorage.getItem(slot+'.cancellations');
  if(saved===null)return [];
  const rows=JSON.parse(saved);
  if(!Array.isArray(rows)||!rows.every(r=>validCancellation(r,user))||
     new Set(rows.map(r=>r.key)).size!==rows.length)throw Error('Unreadable cancellation history');
  const ids=rows.filter(r=>r.type==='cancelReleased').map(r=>r.orderId);
  if(new Set(ids).size!==ids.length)throw Error('Duplicate released order ID');
  return rows;
}

export function claimCancel(slot,item,valid,previous) {
  return navigator.locks.request(slot,async()=>{
    if(!valid()||!validCancellation(item,item.user))return false;
    const rows=cancellations(slot,item.user);
    const saved=rows.find(r=>r.key===item.key);
    if(saved?.generation!==previous||saved&&
        (!sameTarget(saved,item)||saved.generation===item.generation))return false;
    const {type,user,key,token,generation}=item;
    const marker={type,user,key,token,generation};
    if(type==='cancelReleased'){
      if(rows.some(r=>r.key!==key&&r.orderId===item.orderId))return false;
      // Fills can reduce the open exposure between explicit reviews.
      if(saved&&(BigInt(item.remaining)>BigInt(saved.remaining)||BigInt(item.held)>BigInt(saved.held)))return false;
      for(const field of [...releasedTerms,'remaining','held'])marker[field]=item[field];
    }
    localStorage.setItem(slot+'.cancellations',JSON.stringify([
      ...rows.filter(r=>r.key!==key),marker]));
    return true;
  });
}

export function acknowledgeCancel(slot,item) {
  return navigator.locks.request(slot,async()=>{
    const rows=cancellations(slot,item.user);
    const keep=rows.filter(r=>r.generation!==item.generation||!sameTarget(r,item));
    if(rows.length===keep.length)return;
    if(keep.length)localStorage.setItem(slot+'.cancellations',JSON.stringify(keep));
    else localStorage.removeItem(slot+'.cancellations');
  });
}

// A gateway restart changes the session, while the exchange and caller
// can stay the same. Never release either marker by key alone.
export function finishReplacement(slot,item,current){
  return walletLock(slot,current,async()=>{
    validateReplacement(item,current);
    const key=replacementSlot(current);
    const backup=JSON.parse(localStorage.getItem(key));
    const same=other=>JSON.stringify(other)===JSON.stringify(item);
    const saved=read(localStorage,slot,item.user);
    const selected=read(sessionStorage,slot,item.user);
    // A server-side unknown operation can be rediscovered by a new tab
    // with only a session marker. A shared approval always has both copies.
    if((item.type==='stageReplace'&&saved&&!backup)||(saved&&!same(saved))||(backup&&(!same(backup.item)||!same(read(localStorage,backup.slot,item.user))))||
       (!backup&&!same(saved)&&!same(selected)))
      throw Error('Pending replacement changed. Check the original account again.');
    if(backup){
      localStorage.removeItem(backup.slot);
      localStorage.removeItem(key);
    }
    if(saved)localStorage.removeItem(slot);
    if(same(selected))sessionStorage.removeItem(slot);
  });
}
