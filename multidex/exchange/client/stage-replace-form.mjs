import {bidHold,display} from './amounts.mjs';
import {stageFunding,stageReview,stageName,stageWaiting,checkedStage,limitWaitTerms} from './staging.mjs';
import {checkedPrices} from './marks.mjs';
import {boundStageReplacement,isAbsentParentStage} from './stage-replace.mjs';
import {guardReview,guardRead,priceErrors} from './price-guard.mjs';

const SECOND=1_000_000_000n;
const qty=(n,a)=>display(n,a.decimals)+' '+a.symbol;
const positive=s=>typeof s==='string'&&/^[1-9]\d{0,38}$/.test(s)&&BigInt(s)<1n<<128n;
const changed='Original order or account changed. Select the order again.';
const expired='Review expired. Check balances and review again.';

function original({row,waiting},{user,current,market}){
  if(!row||!user||current?.user!==user||current.book.asset!==market||current.wallet.paused)
    throw Error(changed);
  const assets=current.wallet.assets,base=assets[market],source=row.side?base:assets[0];
  const held=waiting?row.reserved:row.held;
  if(waiting){
    checkedStage(row,{type:'stageStatus',key:row.key},assets);
    if(!stageWaiting(row)||row.asset!==market)
      throw Error('Check a waiting order in the selected market.');
  }else if(row.status!==1||!current.book.orders.includes(row)||![0,1].includes(row.side)||
      !positive(row.price)||!positive(row.remaining)||!positive(row.held)||
      BigInt(held)!==(row.side?BigInt(row.remaining):bidHold(BigInt(row.remaining),BigInt(row.price),base.decimals)))
    throw Error(changed);
  const phase=waiting?'Waiting · '+stageName(row)+' · Sequence '+row.sequence:'Resting · Order #'+row.id;
  const exposure=(row.side?'Sell ':'Buy ')+qty(waiting?row.amount:row.remaining,base)+' at '+display(row.price,8)+' ckUSDC';
  return {held,phase,exposure,source};
}

// Preview only the hold for the selected order. A fill before cancellation
// can reduce this estimate. The exchange decides funding at commit.
function estimate(parent,fields,scope){
  const {current,market}=scope,{row}=parent;
  const info=original(parent,scope),{held,source}=info;
  if(![5,10,15,30].includes(fields.seconds))throw Error('Choose a deadline for the new limit.');
  const {wallet}=current,assets=wallet.assets.slice();
  assets[row.side?market:0]={...source,free:String(BigInt(source.free)+BigInt(held))};
  const estimated={...scope,current:{...current,wallet:{...wallet,assets}},releaseEstimate:true};
  return {...info,estimated,order:{...fields,side:row.side,policy:'limit'}};
}

// Only a resting sale can have proceeds from two distinct fee phases.
// Compare the joined immutable release with exactly the selected snapshot.
export function checkSaleParent(row,current,result){
  if(result?.user!==current.user||result.principal!==current.principal||
      result.exchange!==current.exchange||result.key!==row.key)throw Error(changed);
  const {stage}=result;
  if(isAbsentParentStage(stage))return;
  checkedStage(stage,{type:'stageStatus',key:row.key},current.wallet.assets);
  if(stage.asset!==current.book.asset||stage.side!==1||stage.order?.status!==1||
    !['id','key','kind','status','side','price','amount','filled','remaining','fee','gross','held',
      'created_ns','deadline_ns'].every(k=>stage.order[k]===row[k]))throw Error(changed);
}

function priceWarnings(book,side,price){
  const best=(side?book.bids:book.asks)?.[0];
  const limit=BigInt(price),crosses=quote=>side?limit<=BigInt(quote):limit>=BigInt(quote);
  const warnings=[];
  if(best&&crosses(best.price)){
    const bp=BigInt(best.price);
    warnings.push(['Book at review','Crosses the displayed book. The book can change before release.']);
    if((side?bp-limit:limit-bp)*100n>=bp*5n)
      warnings.push(['Price warning','Limit is at least 5% through the best '+(side?'bid':'ask')+
        ' of '+display(bp,8)+' ckUSDC. Check the price and quantity.']);
  }
  if(book.orders.some(o=>o.status===1&&o.side!==side&&crosses(o.price)))
    warnings.push(['Self-trade prevention','Your opposing orders may be cancelled at release. You cannot trade with yourself.']);
  return warnings;
}

export function stagedReplacementReview(parent,fields,scope,mark,key,date,guard=null){
  const {row,waiting}=parent,{current}=scope,{principal,exchange}=current;
  const {held,phase,exposure,source,estimated,order}=estimate(parent,fields,scope);
  if(row.deadline_ns!=='0'&&BigInt(row.deadline_ns)<=BigInt(mark.now_ns))
    throw Error('The original deadline has passed. Check the original receipt.');
  const {item:stage,pairs}=stageReview(order,estimated,mark,key,date);
  const {policy,stall,...terms}=stage;
  const approval={...terms,type:'stageReplace',principal,exchange,oldKey:row.key,
    parentId:waiting?row.sequence:row.id,waiting,extended:stall===true};
  const {item,pairs:review,refusal,expires}=guardReview(approval,guard);
  if(!boundStageReplacement(item,current)||waiting&&item.epoch!==row.epoch)throw Error(changed);
  if(item.rule===2&&(mark.published!==item.round||mark.price!==item.mark||mark.source!==guard.source||
    mark.observed_ns!==guard.observed_ns||mark.applied_ns!==guard.applied_ns))throw Error(priceErrors[23]);
  const labels={'Maximum quantity':'Full new quantity','Available':'Estimated after release',
    'Free after reservation':'Estimated free after reservation'};
  const show=refusal?pairs.filter(([label])=>['Market','Execution','Maximum quantity','Base atoms',
    'Minimum price','Maximum price','Pricing epoch','Expiry','Deadline in IC nanoseconds'].includes(label)):pairs;
  return {item,refusal,expires,pairs:[
    ['Original',phase],['Original key',item.oldKey],['Open at review',exposure],
    ['Original hold',qty(held,source)],['Original expiry',row.deadline_ns==='0'?'Until cancelled':date(row.deadline_ns)],
    ...(waiting?[['Earliest cancellation',date(BigInt(row.created_ns)+3n*SECOND)]]:[]),
    ['New request key',item.key],['Deadline from review',fields.seconds+' seconds'+(stall?' · Stall policy allowed':' · No stall policy')],
    ...review,...(refusal?[]:priceWarnings(current.book,item.side,item.price)),
    ...show.map(([label,text])=>[labels[label]||label,text])
  ]};
}

export function setupStageReplacement({enabled,guardEnabled,snapshot,selectedParent,post,key,date,describe,feedback}){
  const $=id=>document.getElementById(id);
  const form=$('stageReplace'),waiting=$('stageReplaceParent'),resting=$('stageReplaceResting');
  const review=$('reviewStageReplace'),notice=$('stageReplaceNotice'),duration=$('stageNewDuration');
  const amount=$('stageNewQuantity'),price=$('stageNewPrice'),order=$('original');
  const draft=()=>({amount:amount.value,limit:price.value,seconds:Number(duration.value)});
  const chosen=isWaiting=>isWaiting?selectedParent():
    snapshot().current?.book.orders.find(r=>r.status===1&&r.key===order.value);
  let parent,pin,blocked=true,checking=false;
  function controls(disabled=blocked){
    blocked=disabled;
    const {current}=snapshot(),unavailable=blocked||!!current?.wallet.paused;
    waiting.hidden=!enabled()||!stageWaiting(selectedParent());
    resting.hidden=!enabled();
    waiting.disabled=waiting.hidden||unavailable;
    resting.disabled=resting.hidden||unavailable||!chosen(false);
    review.disabled=unavailable||!parent||checking;
  }
  function clear(){
    form.hidden=true;
    parent=pin=undefined;checking=false;
    amount.value=price.value=duration.value='';
    notice.textContent=$('stageOriginal').textContent=$('stageNewPolicy').textContent='';
    controls();
  }
  function policy(){
    pin=undefined;
    notice.textContent='';
    $('stageNewPolicy').textContent=limitWaitTerms(duration.value==='30');
  }
  function choose(button){
    if(button.disabled||!enabled())return;
    clear();
    try{
      const scope=snapshot(),isWaiting=button===waiting;
      const selection={row:chosen(isWaiting),waiting:isWaiting,current:scope.current};
      const {held,phase,exposure,source}=original(selection,scope);
      parent=selection;
      $('stageOriginal').textContent=phase+' · Key '+parent.row.key+' · '+exposure+' · Held '+qty(held,source);
      $('stageNewPriceLabel').textContent=(parent.row.side?'Minimum':'Maximum')+' price · ckUSDC';
      policy();
      $('stageDetail').open=true;form.hidden=false;controls();
      amount.focus();
    }catch(error){feedback(error.message,true);}
  }
  waiting.onclick=()=>choose(waiting);
  resting.onclick=()=>choose(resting);
  $('leaveStageReplace').onclick=()=>{
    const button=parent?.waiting?waiting:resting;
    clear();button.focus();
  };
  form.oninput=policy;
  function matches(saved){
    const {user,current,market}=snapshot();
    return enabled()&&!form.hidden&&parent===saved.parent&&current===saved.parent.current&&
      current?.user===user&&current.book.asset===market&&chosen(parent.waiting)===parent.row&&
      saved.fields===JSON.stringify(draft());
  }
  function timely(saved){
    // The 30-second choice must still have over 15 seconds left at
    // dispatch. A slow price read uses up review time too.
    return performance.now()-saved.opened<Math.min(Math.min(saved.seconds,15)*1000,saved.expires);
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(review.disabled||!parent)return;
    const scope=snapshot(),fields=draft();
    const saved={parent,fields:JSON.stringify(fields),seconds:fields.seconds,opened:performance.now()};
    pin=undefined;checking=true;controls();
    try{
      if(!matches(saved))throw Error(changed);
      const {order,estimated}=estimate(parent,fields,scope);
      const {asset,side,price}=stageFunding(order,estimated);
      notice.textContent='Checking the current price epoch and deadline…';
      const [prices,sale,guard]=await Promise.all([
        post({type:'prices',market:scope.market}),
        !parent.waiting&&parent.row.side===1?
          post({type:'stageReplaceParent',user:scope.user,key:parent.row.key}):null,
        guardEnabled()?guardRead(post,{user:scope.user,asset,side,price:String(price)},scope.current):null
      ]);
      if(blocked||!matches(saved))throw Error(changed);
      if(!parent.waiting&&parent.row.side===1)checkSaleParent(parent.row,scope.current,sale);
      const {mark}=checkedPrices(prices,scope.market);
      const {item,pairs,refusal,expires}=stagedReplacementReview(parent,fields,scope,mark,key(),date,guard);
      const next={...saved,item,expires};
      if(!timely(next))throw Error(expired);
      pin=next;
      notice.textContent='';
      if(refusal)return describe(item,'Cancel without a new order?',
        'This limit fails the price check. If cancellation succeeds, the original remainder will be cancelled and no successor will be parked. Earlier fills stand. Go back to edit the limit or cancel directly.',
        pairs,'Submit replacement');
      describe(item,'Cancel and stage a new limit?',
        'Cancellation is final even if the new limit fails. Earlier fills stand and may reduce the funds released. '+
        'The full new quantity loses priority. '+(item.waiting?
          'Only this waiting order can be cancelled. A later active round can block cancellation. ':
          'Only the open remainder of this order ID can be cancelled. ')+limitWaitTerms(item.extended),
        pairs,item.extended?'Cancel and allow stall policy':'Cancel and stage limit');
    }catch(error){if(parent===saved.parent)notice.textContent=error.message;}
    finally{if(parent===saved.parent){checking=false;controls();}}
  };
  const valid=item=>pin?.item===item&&matches(pin)&&timely(pin)&&boundStageReplacement(item,snapshot().current);
  return {clear,controls,valid};
}
