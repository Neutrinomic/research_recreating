// The caller comes from the same local identity selector as ordinary
// orders. No browser field can supply a price publication or trigger a worker.
import assert from 'node:assert/strict';
import {checkedStage,allowsStall,stageCode,stageWaiting,effectivePrice} from '../client/staging.mjs';
import {isBlankStageReplacement} from '../client/stage-replace.mjs';
import {assets} from './ledgers.mjs';

const limit=32;
const assetUnits=assets.map(([,decimals])=>({decimals}));
const failure=code=>({code,receipt:null});
const positive=n=>typeof n==='bigint' && n>0n;
const rpcShape=row=>JSON.parse(JSON.stringify(row,(_,v)=>typeof v==='bigint'?String(v):v));
const matches=(tx,terms)=>!terms || (tx.asset===terms.asset && tx.side===terms.side &&
  tx.amount===terms.amount && tx.price===terms.price && tx.epoch===terms.epoch &&
  tx.deadline_ns===terms.deadline && (stageCode(tx)>=17)===terms.limit && allowsStall(tx)===terms.stall);

// Keep the v8 receipt shape. A limit's private release evidence is immutable.
// Only its linked order can say how much is still reserved after a later fill.
function join({receipt,order}){
  if(stageCode(receipt)!==18){
    assert.equal(order,null,'unexpected staged ticket');
    return receipt;
  }
  const o=order?.some;
  assert.ok(o && o.kind===0 && o.route_peer===0n && o.id===receipt.order_id &&
    o.key===receipt.key && o.created_ns===receipt.final_ns && o.deadline_ns===receipt.deadline_ns &&
    o.side===receipt.side && o.amount===receipt.amount && o.price===effectivePrice(receipt) &&
    o.gross>=receipt.gross && o.fee>=receipt.fee && o.filled+o.remaining===o.amount &&
    o.held<=receipt.reserved && [1,2,3,4].includes(o.status),'invalid staged limit link');
  return {...receipt,order:o};
}
export {join as joinStage};

function valid(tx,strict=false) {
  if(tx?.code!==0 || ![1,2,3,4].includes(tx.asset) || ![0,1].includes(tx.side) ||
      ![tx.key,tx.ordinal,tx.sequence,tx.amount,tx.price,tx.reserved,tx.epoch,
        tx.created_ns,tx.deadline_ns].every(positive) ||
      !Number.isInteger(tx.status))return false;
  // Validate policy, timing, reserve, mark and residual price together.
  // RPC integers are decimal strings in the same checker used by the desk.
  try{
    const row=rpcShape(tx);
    checkedStage(row,{type:'stageStatus',key:String(tx.key)},assetUnits);
    return true;
  }catch(error){
    if(strict)throw error;
    return false;
  }
}

export function createStageGateway({api,records,unknownMaker,fields,check,uint,limits=true,handles=false,stall=false,stageReplacement=false,priceGuard=false}) {
  const refusals=new Map();

  async function page(who,before) {
    const data=await api(who,limits?'stage_list':'stage_page',before,limit);
    if(data.code!==0)return {...data,rows:[],next:0n};
    assert.ok(typeof data.revision==='bigint' && positive(data.now_ns) &&
      Array.isArray(data.rows) && data.rows.length<=limit);
    let previous;
    const rows=limits?data.rows.map(join):data.rows;
    for(const row of rows){
      assert.ok(valid(row) && (!before || row.ordinal<before) &&
        (!previous || row.ordinal+1n===previous),'invalid staged receipt page');
      previous=row.ordinal;
    }
    assert.ok(data.next===0n ? (!previous || previous===1n) :
      (data.rows.length===limit && data.next===previous && previous>1n),'invalid staged continuation');
    return limits?{...data,rows,...(stall?{stall:true}:{})}:{...data,limits:false};
  }

  async function history(who,{revision,markets},wallet) {
    if(!wallet.member)return [];
    const totals=wallet.assets.map(()=>0n),tickets=new Map();
    for(const market of markets)for(const order of market.orders){
      totals[order.side?market.asset:0]+=order.held;
      tickets.set(order.key,{asset:market.asset,order});
    }
    const rows=[],keys=new Set();
    let before=0n;
    do {
      const current=await page(who,before);
      assert.ok(current.code===0 && current.revision===revision,'staged history changed during export');
      if(before)assert.equal(current.rows[0]?.ordinal,before-1n,'missing staged receipts');
      for(const row of current.rows){
        // Every placement consumes a permanent journal entry. Closed
        // stages retain their original reserve for display only.
        assert.ok(rows.length<65_536 && !keys.has(row.key),'duplicate or excessive staged receipts');
        keys.add(row.key);
        if(stageWaiting(row))totals[row.side?row.asset:0]+=row.reserved;
        if(stageCode(row)===18){
          const ticket=tickets.get(row.key);
          assert.equal(ticket?.asset,row.asset,'missing staged limit');
          const {archived,...original}=ticket.order;
          // Time can cross the cutoff without a venue revision. Keep the
          // initial snapshot's status when both reads show the same hold.
          if(original.status===1&&row.order.status===4&&positive(original.held))
            row.order={...row.order,status:1};
          assert.deepEqual(original,{...row.order},'staged limit differs from account snapshot');
        }
        rows.push(row);
      }
      before=current.next;
    } while(before);
    assert.deepEqual(totals,wallet.assets.map(a=>a.held),'order and staging holds differ from wallet');
    return rows;
  }

  async function run(who,item) {
    const {user,type}=item;
    if(type==='stagePage'){
      fields(item,'type user before');
      return page(who,uint(item.before));
    }
    const key=uint(item.key),id=user+'/'+key;
    check(key>0n);
    const prior=records.get(id),owner=who.toText();
    // A refused replacement can conflict with a pre-existing stage after
    // a restart. Its cached refusal must not hide that stage or block exits.
    const preflight=prior?.item.type==='stageReplace'&&prior.result;
    async function lookup(entry,code=0,orderId) {
      if(preflight)entry=undefined;
      const tx=limits?join(await api(who,'stage_detail',key)):await api(who,'stage_status',key);
      if(tx.code===8){
        const last=refusals.get(owner);
        if(type==='stageStatus' && !entry && last?.key===key)return failure(last.code);
        return failure(8);
      }
      // A replacement may be inspected or cancelled by its successor key.
      // Only a verified decision grants that link, never a standalone retry.
      const successor=entry?.item.type==='stageReplace'&&entry.stage==='returned'&&entry.sequence===tx.sequence;
      if(tx.key!==key || (entry && (entry.item.type!=='stage'&&!successor ||
          entry.owner!==owner || !matches(tx,entry.terms))))return failure(16);
      if(orderId!==undefined&&(stageCode(tx)!==18 || tx.order_id!==orderId))return failure(16);
      if(!valid(tx,orderId!==undefined))return failure(16);
      const reply={code,receipt:tx};
      const uncertain=entry===prior&&entry?.item.type==='stage'&&entry.stage==='unknown';
      if(stageReplacement&&(type==='stageStatus'||uncertain)){
        // After a lost standalone reply the same terms may be a successor.
        // A stage alone cannot identify the command which created it.
        if(entry?.stage==='returned')reply.replacement=successor;
        else{
          const r=await api(who,'stage_replacement',key);
          if(r?.key!==key||r.code!==0)return failure(16);
          if(r.cancelled===true&&r.parked===true&&(r.rule===1||priceGuard&&r.rule===2)&&r.sequence===tx.sequence&&
              r.when_ns===tx.created_ns&&matches(tx,{...r,deadline:r.deadline_ns,limit:true,stall:r.extended}))
            reply.replacement=true;
          else if(isBlankStageReplacement(rpcShape(r),String(key)))
            reply.replacement=false;
          else return failure(16);
          if(uncertain&&reply.replacement){
            records.delete(id);
            return failure(10);
          }
        }
      }
      if(entry)entry.stage='returned';
      return reply;
    }
    if(type==='cancelReleased'){
      fields(item,'type user key orderId');
      check(handles && limits);
      const orderId=uint(item.orderId);
      check(orderId>0n);
      // Resolve both handles under the caller before writing. A public ID
      // must never be treated as a request key or a bulk cutoff.
      const before=await lookup(prior,0,orderId);
      if(!before.receipt)return before;
      const {order,...release}=before.receipt;
      // Expiry can be visible before a sweep commits the refund.
      if(!order.held)return {...before,code:order.status===2?13:0};
      const code=await api(who,'cancel_released',orderId);
      const after=await lookup(prior,code,orderId);
      if(after.receipt){
        const {order:next,...decision}=after.receipt;
        if(!Object.keys(release).every(k=>release[k]===decision[k]) ||
            next.remaining>order.remaining || next.gross<order.gross || next.fee<order.fee)return failure(16);
      }
      return after;
    }
    if(type==='stageStatus' || type==='stageCancel'){
      fields(item,'type user key');
      if(type==='stageStatus')return lookup(prior);
      if(prior?.item.type==='stageReplace'&&!prior.sequence&&!preflight)return failure(16);
      // Even a refused cancellation may have raced a fill or a refund.
      const code=await api(who,'cancel_stage',key);
      return lookup(prior,code);
    }
    check(type==='stage');
    const isLimit=item.policy==='limit',extended=item.stall===true;
    fields(item,'type user key asset side amount price epoch deadline'+(isLimit?' policy':'')+(extended?' stall':''));
    check(!isLimit||limits);
    check(!extended||stall&&limits);
    check([1,2,3,4].includes(item.asset) && [0,1].includes(item.side));
    const terms=Object.freeze({limit:isLimit,stall:extended,asset:item.asset,side:item.side,amount:uint(item.amount,128),
      price:uint(item.price,128),epoch:uint(item.epoch),deadline:uint(item.deadline)});
    if(prior){
      if(prior.item.type!=='stage' || prior.owner!==owner ||
          !Object.keys(terms).every(k=>terms[k]===prior.terms[k]))return failure(10);
      return lookup(prior);
    }
    const refuse=code=>{
      refusals.set(owner,{key,code});
      return failure(code);
    };
    if(unknownMaker(user))return refuse(9);
    if(records.size>=448)return refuse(7);
    // Pin before the only write. A throw or an unavailable lookup keeps
    // the key reserved. Exact replays only read the original receipt.
    const entry={user,owner,item:Object.freeze({...item}),terms,stage:'unknown'};
    records.set(id,entry);
    const {asset,side,amount,price,epoch,deadline}=terms;
    const method=(extended?'stage_stall_':'stage_')+(isLimit?'limit':'fok');
    const code=await api(who,method,asset,key,side,amount,price,epoch,deadline);
    if(code===0 || code===249)return lookup(entry);
    if(![1,2,3,4,5,6,7,10,12].includes(code)&&!(priceGuard&&[22,23,24,25,26].includes(code)))return failure(16);
    records.delete(id);
    return refuse(code);
  }
  return {run,history};
}
