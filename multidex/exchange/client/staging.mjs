import {atoms,bidHold,display,pricing} from './amounts.mjs';
import {checkedPrices} from './marks.mjs';

const SECOND=1_000_000_000n;
const states=['','Held','Filled','Killed','Cancelled','Expired','Disconnected','Paused','Pricing epoch reset','Credit unavailable'];
// The same policy bits survive release, cancellation, expiry and archival.
export const allowsStall=r=>r?.status>=32;
export const stageCode=r=>allowsStall(r)?r.status-32:r?.status;
const isLimit=r=>stageCode(r)>=17;
const waiting=r=>stageCode(r)===1||stageCode(r)===17;
export {waiting as stageWaiting};
const heldAmount=r=>waiting(r)?r.reserved:r?.order?.held??'0';
const cancellable=r=>waiting(r)||heldAmount(r)!=='0';
export const stageName=r=>(isLimit(r)?'Staged limit':'Staged FOK')+(allowsStall(r)?' · Stall allowed':'');
export function stageStatus(status,order,source){
  if(status===57&&source===5)return 'No valid reference';
  if(status===57&&[3,4].includes(source))return 'Could not trade';
  status=stageCode({status});
  if(status!==18)return states[status>=17?status-16:status];
  if(order.status===1)return order.filled==='0'?'Resting':'Partially filled';
  return ['','','Filled','Cancelled','Expired'][order.status];
}
const sources=['—','Primary','Anchor fallback','Stall · Prior primary','Stall · Prior anchor','Stall · No trade'];
export const stageSource=r=>sources[r.source];
const market=n=>Number.isInteger(n)&&n>=1&&n<=4;
const u=(v,bits=64)=>typeof v==='string'&&/^(0|[1-9]\d{0,38})$/.test(v)&&BigInt(v)<1n<<BigInt(bits);
const keyValid=k=>u(k)&&k!=='0';
const qty=(n,a)=>display(n,a.decimals)+' '+a.symbol;
const unitPrice=n=>display(n,8)+' ckUSDC';
const pair=a=>a.symbol+' / ckUSDC';
const commitment='While waiting, cancellation is blocked for the first 3 seconds after acceptance and while a later round is active.';
const permission='Partial fills are allowed. The remainder can trade as a maker at your limit until the original deadline. Cancelling it preserves earlier fills.';
const stallCommitment='Cancellation is blocked for 3 seconds after acceptance and during a later active round until 15 seconds after acceptance.';
const stallHelp='A later accepted round still takes priority when the worker runs. If none is available from 15 seconds after acceptance, the stall policy applies.';
const stallTerms=(limit,side)=>limit?
  'Match customer orders only. '+(side?'Sell at or above 98%':'Buy at or below 102%')+
    ' of a prior test reference up to 180 seconds old. Your tighter limit wins. No valid reference means a full refund.':
  'Kill the order and return the entire reserve without trading.';
const stallNote='The test assumes 1 USD = 1 ckUSDC. Partial fills are allowed. Any remainder rests at the effective limit until expiry.';
const cleanup='The controller or publishers can delay a round. A late cleanup can keep funds reserved beyond the deadline, but execution stops at expiry.';
export function limitWaitTerms(stall){
  return (stall?stallHelp+' '+stallNote+' '+stallCommitment:
    'At ordinary release, a test USD report controls timing only. A round must start after acceptance. '+
    'Execution uses the live ckUSDC book within your limit. '+permission+' '+commitment)+' '+cleanup;
}
const amounts=['amount','price','reserved','gross','fee','mark'];
const evidence=['dispatch_ns','observed_ns','applied_ns','round'];
const stampFields=['key','ordinal','sequence','epoch','created_ns','deadline_ns'];
function check(ok){
  if(!ok)throw Error('Incomplete or mismatched staged order. Check the original key again.');
}
const residual=(r,decimals)=>r.side?BigInt(r.order.remaining):
  bidHold(BigInt(r.order.remaining),BigInt(r.order.price),decimals);

// Keep all eight decimal places. The receipt always carries the submitted
// price. Only a prior reference can tighten the price of a linked ticket.
export function effectivePrice(r){
  const price=BigInt(r.price);
  if(r.source!==3&&r.source!==4)return price;
  const mark=BigInt(r.mark);
  const bound=r.side?(mark*98n+99n)/100n:mark*102n/100n;
  return (r.side?bound>price:bound<price)?bound:price;
}

export function stageFunding(draft,{current,user,market:asset,releaseEstimate=false}){
  if(!user||current?.user!==user||current.book.asset!==asset||!market(asset))throw Error('Refresh the selected market.');
  const {side,seconds,policy='fok'}=draft;
  if(!['fok','limit'].includes(policy))throw Error('Choose an execution policy.');
  if(![0,1].includes(side)||![5,10,15,30].includes(seconds))throw Error('Choose a side and expiry.');
  const assets=current.wallet.assets,base=assets[asset],cash=assets[0],source=side?base:cash;
  const amount=atoms(draft.amount,base.decimals),price=atoms(draft.limit,8);
  const quote=pricing(amount,price,base.decimals);
  const reserved=side?amount:quote.hold;
  if(reserved>BigInt(source.free)){
    if(releaseEstimate)throw Error('Only '+qty(source.free,source)+' estimated after cancellation. '+
      'This limit requires '+qty(reserved,source)+', a shortfall of '+qty(reserved-BigInt(source.free),source)+'.');
    throw Error('Only '+qty(source.free,source)+' is free. Reduce the amount and review again.');
  }
  return {asset,side,amount,price,base,cash,source,reserved,quote,policy};
}

export function stageReview(draft,scope,mark,key,date){
  const {asset,side,amount,price,base,cash,source,reserved,quote,policy}=stageFunding(draft,scope);
  if(!keyValid(key)||mark?.asset!==asset||mark.code!==0||!keyValid(mark.epoch)||!keyValid(mark.now_ns))
    throw Error('A configured pricing epoch and current market time are required.');
  const deadline=String(BigInt(mark.now_ns)+BigInt(draft.seconds)*SECOND);
  if(!keyValid(deadline))throw Error('Invalid staged expiry.');
  const item={type:'stage',user:scope.user,key,asset,side,amount:String(amount),price:String(price),epoch:mark.epoch,deadline};
  const partial=policy==='limit';
  if(partial)item.policy=policy;
  if(draft.seconds===30)item.stall=true;
  // A better sale price can increase its fee in cash. The upper bound
  // on a sale is a rate taken from proceeds, never a fixed cash debit.
  const pairs=[['Market',pair(base)],['Execution',(side?'Sell':'Buy')+(partial?' · Staged limit':' · Staged FOK')],
    [partial?'Maximum quantity':'Exact quantity',qty(amount,base)],['Base atoms',String(amount)],
    [side?'Minimum price':'Maximum price',unitPrice(price)],
    ...(item.stall?[['At 15 seconds',stallTerms(partial,side)]]:[]),
    ...(partial?[['Partial fills','Allowed'],['Maker fee','0.05% of gross, rounded down per fill']]:[]),
    ['Maximum fee',side?'0.10% of sale proceeds':qty(quote.taker,cash)],
    ['Taker fee','0.10% of gross, rounded down per fill'],
    ['Available',qty(source.free,source)],['Reserved',qty(reserved,source)],
    ['Free after reservation',qty(BigInt(source.free)-reserved,source)],
    ['Pricing epoch',mark.epoch],['Expiry',date(deadline)],['Deadline in IC nanoseconds',deadline]];
  return {item,pairs};
}

// A release cannot be treated as a full refund or a full execution.
// The linked ticket owns any residual hold, even when expiry is visible
// before the sweep that returns those funds.
function checkLimitOrder(r,assets){
  const o=r.order;
  check(o?.kind===0&&o.route_peer==='0'&&o.id===r.order_id&&o.key===r.key&&
    o.side===r.side&&o.price===String(effectivePrice(r))&&o.amount===r.amount&&o.created_ns===r.final_ns&&
    o.deadline_ns===r.deadline_ns&&[1,2,3,4].includes(o.status)&&
    [o.filled,o.remaining,o.held,o.gross,o.fee].every(n=>u(n,128)));
  const [filled,remaining,held,gross,fee]=[o.filled,o.remaining,o.held,o.gross,o.fee].map(BigInt);
  const decimals=assets[r.asset].decimals,initial=BigInt(r.gross),initialFee=BigInt(r.fee);
  pricing(BigInt(r.amount),BigInt(o.price),decimals);
  check(filled+remaining===BigInt(r.amount)&&(o.status===2)===(remaining===0n)&&
    (filled===0n)===(gross===0n)&&gross>=initial&&fee>=initialFee&&
    initialFee<=initial/1000n&&initial-1000n*initialFee<=128n*999n&&
    fee-initialFee<=(gross-initial)/2000n);
  if(o.status===1)check(held>0n);
  if(held)check((o.status===1||o.status===4)&&remaining>0n&&
    held===(r.side?remaining:pricing(remaining,BigInt(o.price),decimals).hold));
  const atLimit=filled*BigInt(o.price)/(10n**BigInt(decimals+2));
  if(!r.side)check(gross<=atLimit&&gross+fee+held<=BigInt(r.reserved));
  else if(filled){
    // Each positive slice pays floor(g/d) in fees, so g-(d-1)*fee
    // is at least one. Only the taker pass is limited to 127 makers.
    // Later maker fills can span several compacted books.
    const takers=initial-999n*initialFee;
    const makers=gross-initial-1999n*(fee-initialFee);
    const slices=(takers<127n?takers:127n)+makers;
    const maxFills=slices<filled?slices:filled;
    // Rounding down per slice can lose at most one less than the
    // number of fills compared with pricing the full quantity once.
    check(maxFills>0n&&atLimit<=gross+maxFills-1n);
  }
}

export function checkedStage(r,expected,assets){
  const status=stageCode(r),stall=allowsStall(r);
  check(r?.code===0&&market(r.asset)&&assets[r.asset]&&[0,1].includes(r.side)&&
    Number.isInteger(r.status)&&(status>=1&&status<=9||status>=17&&status<=25&&status!==19));
  check(stampFields.every(k=>keyValid(r[k]))&&['final_ns','order_id',...evidence].every(k=>u(r[k]))&&
    amounts.every(k=>u(r[k],128))&&r.key===expected.key&&r.amount!=='0'&&r.price!=='0');
  if(expected.type!=='stageStatus'){
    for(const k of ['asset','side','amount','price','epoch'])check(r[k]===expected[k]);
    check(r.deadline_ns===expected.deadline&&expected.policy===(isLimit(r)?'limit':undefined)&&
      expected.stall===(stall?true:undefined));
    if(expected.effective!==undefined)check(r.order?.price===expected.effective);
  }
  const created=BigInt(r.created_ns),deadline=BigInt(r.deadline_ns),final=BigInt(r.final_ns);
  const gross=BigInt(r.gross),fee=BigInt(r.fee),amount=BigInt(r.amount),price=BigInt(r.price);
  const limit=pricing(amount,price,assets[r.asset].decimals);
  const duration=deadline-created;
  check(duration>0n&&duration<=60n*SECOND&&(duration>15n*SECOND)===stall&&
    BigInt(r.reserved)===(r.side?amount:limit.hold));
  check(waiting(r)?!final:final>=created);
  if(status===5||status===21)check(final>=deadline);
  const timeout=r.source===3||r.source===4,noTrade=r.source===5;
  if(timeout||noTrade){
    check(stall&&final>=created+15n*SECOND&&final<deadline);
    check(noTrade?status===3||status===25:status===18||status===25);
  }
  const released=!noTrade&&[2,3,18].includes(status);
  check((r.order_id!=='0')===released);
  if(!noTrade&&(released||status===9||status===25)){
    const dispatch=BigInt(r.dispatch_ns),observed=BigInt(r.observed_ns),applied=BigInt(r.applied_ns);
    check((timeout||[1,2].includes(r.source))&&r.round!=='0'&&r.mark!=='0'&&dispatch>0n&&
      (timeout?dispatch<=created:created<dispatch)&&dispatch<=applied&&observed>0n&&
      observed<=applied&&applied<=final&&final<deadline);
    if(timeout)check(BigInt(r.mark)*(r.side?98n:102n)<1n<<128n);
    check(final-observed<=180n*SECOND);
    if(r.source===1||r.source===3)check(observed>=dispatch);
  }else check((r.source===0||noTrade)&&r.mark==='0'&&evidence.every(k=>r[k]==='0'));
  if(status!==18)check(r.order===undefined);
  if(status===18)checkLimitOrder(r,assets);
  else if(status===2){
    check(gross>0n&&fee<=gross/1000n);
    // Each maker gross rounds down separately. At most 128 book slots
    // can participate, so a sale can lose at most 127 atoms to rounding.
    check(gross-1000n*fee<=128n*999n);
    check(r.side?gross+127n>=limit.gross:gross<=limit.gross&&gross+fee<=limit.hold);
  }else check(!gross&&!fee);
  if(expected.type==='cancelReleased'){
    check(status===18&&r.order_id===expected.orderId&&(!stall||r.order.price===expected.effective)&&
      BigInt(r.order.remaining)<=BigInt(expected.remaining)&&
      BigInt(r.order.held)<=BigInt(expected.held));
  }
  return r;
}

export function checkedStageRows(rows,assets,now,before='0'){
  check(Array.isArray(rows)&&keyValid(now)&&u(before));
  let ordinal=BigInt(before),sequence;
  const keys=new Set();
  for(const r of rows){
    checkedStage(r,{type:'stageStatus',key:r.key},assets);
    check(!keys.has(r.key)&&(!ordinal||ordinal===BigInt(r.ordinal)+1n)&&
      (!sequence||BigInt(r.sequence)<sequence)&&BigInt(r.created_ns)<=BigInt(now)&&BigInt(r.final_ns)<=BigInt(now));
    keys.add(r.key);
    ordinal=BigInt(r.ordinal);
    sequence=BigInt(r.sequence);
  }
  return rows;
}

export function checkedStagePage(page,assets,prior){
  const before=prior?.next??'0';
  if(prior&&prior.revision!==page.revision)throw Error('Staged orders changed. Refresh the list before continuing.');
  check(page.code===0&&u(page.revision)&&u(page.next)&&Array.isArray(page.rows)&&page.rows.length<=32);
  if(prior)check(before!=='0'&&page.rows.length>0&&BigInt(page.now_ns)>=BigInt(prior.now_ns));
  const rows=[...(prior?.rows??[]),...page.rows];
  checkedStageRows(rows,assets,page.now_ns);
  const last=rows.at(-1)?.ordinal;
  check(page.next==='0'?(!last||last==='1'):page.rows.length===32&&last===page.next&&last!=='1');
  return {...page,rows};
}

export function stageOutcome(result,item,assets,date,fail){
  const {code,receipt}=result;
  const byId=item.type==='cancelReleased',cancel=item.type==='stageCancel'||byId;
  if(byId&&(receipt===null||code!==0&&code!==13)){
    check(Number.isInteger(code)&&code>=0&&code<=255);
    return {final:false,issue:true,message:'Cancellation unconfirmed. '+(code?fail(code)+' ':'')+
      'Check the original request key and order ID again.',pairs:[['Order ID','#'+item.orderId],['Request key',item.key]]};
  }
  if(receipt===null&&Number.isInteger(code)&&code>0&&code<=255){
    if(cancel||[8,16].includes(code))return {final:false,issue:true,
      message:'No staged order receipt yet. Check the original key again. Do not send it again.',pairs:[['Request key',item.key]]};
    check([1,2,3,4,5,6,7,9,10,12,22,23,24,25,26].includes(code));
    const why=code===10?'Key or pricing epoch conflict. Refresh and review again.':fail(code);
    return {final:true,issue:true,message:'Staged order refused. '+why,pairs:[['Request key',item.key]]};
  }
  check(code===0||byId&&code===13||item.type==='stageCancel'&&[13,14].includes(code));
  const r=checkedStage(receipt,item,assets);
  if(byId&&code===13)check(r.order.status===2);
  const base=assets[r.asset],cash=assets[0],source=r.side?base:cash;
  const partial=isLimit(r),held=BigInt(heldAmount(r)),state=stageStatus(r.status,r.order,r.source);
  const filled=BigInt(r.order?.filled??(stageCode(r)===2?r.amount:0));
  const gross=BigInt(r.order?.gross??r.gross),fee=BigInt(r.order?.fee??r.fee);
  const spent=r.side?filled:gross+fee;
  const received=r.side?gross-fee:filled;
  const available=BigInt(r.reserved)-spent-held;
  const closed=r.order&&!held&&[3,4].includes(r.order.status);
  const returned=closed?residual(r,base.decimals):0n;
  check(returned<=available);
  const when=ns=>ns==='0'?'—':date(ns);
  const pairs=[['Status',state],['Market',pair(base)],['Execution',(r.side?'Sell':'Buy')+' · '+stageName(r)],
    [partial?'Maximum quantity':'Exact quantity',qty(r.amount,base)],
    [allowsStall(r)?'Submitted limit':r.side?'Minimum price':'Maximum price',unitPrice(r.price)],
    ...(allowsStall(r)?[['Stall threshold',date(BigInt(r.created_ns)+15n*SECOND)]]:[]),
    ...(allowsStall(r)&&r.order?[['Effective limit',unitPrice(r.order.price)]]:[]),
    ...(partial?[['Filled',qty(filled,base)],['Remaining',qty(BigInt(r.amount)-filled,base)]]:[]),
    ['Reserved',qty(r.reserved,source)],['Still held',qty(held,source)],
    ['Spent',qty(spent,source)],['Received',qty(received,r.side?cash:base)],
    ['Released reserve',qty(available,source)],
    ...(closed?[['Returned on close',qty(returned,source)]]:[]),
    ['Gross',qty(gross,cash)],[partial?'Total fee':'Taker fee',qty(fee,cash)],
    ...(r.order?[['Taker fee',qty(r.fee,cash)],['Maker fee',qty(fee-BigInt(r.fee),cash)]]:[]),
    ['Accepted',date(r.created_ns)],['Expiry',date(r.deadline_ns)],[r.order?'Released to book':'Finalized',when(r.final_ns)],
    ['Pricing epoch',r.epoch],['Round',r.round==='0'?'—':'#'+r.round],['Source',stageSource(r)],
    ['Test indication',r.mark==='0'?'—':display(r.mark,8)+' USD'],
    ['Dispatched',when(r.dispatch_ns)],['Observed',when(r.observed_ns)],['Applied',when(r.applied_ns)],
    ['Order ID',r.order_id==='0'?'—':'#'+r.order_id],['Sequence',r.sequence],['Request key',r.key]];
  if(waiting(r))pairs.push(['Earliest cancellation',date(BigInt(r.created_ns)+3n*SECOND)]);
  let message=(partial?'Staged limit ':'Staged order ')+state.toLowerCase()+'. ';
  if(waiting(r))message+=qty(r.reserved,source)+' reserved. '+
    (allowsStall(r)?stallCommitment+' '+stallHelp+' '+stallTerms(partial,r.side):commitment);
  else {
    if(r.source===3||r.source===4)message+='Stall policy applied. ';
    if(r.source===5)message+='No later round was available at the stall decision. ';
    if(filled)message+='Received '+qty(received,r.side?cash:base)+' · Fee '+qty(fee,cash)+'. ';
    if(held)message+=qty(held,source)+' still held. '+(r.order.status===4?
      'Execution stopped. Release the hold or check again after cleanup.':
      'The remainder may fill at '+unitPrice(r.order.price)+' until expiry.');
    else if(!filled)message+='No fill. The entire reserve was released.';
    else if(r.order&&r.order.remaining!=='0')message+='Only the unspent reserve was returned.';
  }
  if(byId&&closed)message+=' Returned on close · '+qty(returned,source)+'.';
  if(byId&&r.order.status===2)message+=' The remaining quantity filled before cancellation.';
  if(cancel&&held)message=(code===14?'Cancellation blocked. ':'Cancellation unconfirmed. Check status again. ')+message;
  return {r,pairs,message,final:!(cancel&&held&&code!==14),
    issue:cancel&&held>0n||[3,5,6,7,8,9,21,22,23,24,25].includes(stageCode(r))||r.order?.status===4};
}

export function setupStaging({snapshot,post,key,date,lines,table,describe,inspect,refresh,releaseAccess=()=>({}),selectionChanged}){
  const $=id=>document.getElementById(id);
  const review=$('reviewStage'),load=$('stageRefresh'),more=$('stageMore'),cancel=$('stageCancel');
  const cancelReleased=$('stageCancelReleased'),lookup=$('stageKey');
  const side=$('stageSide'),limit=$('stageLimit'),amount=$('stageAmount'),duration=$('stageDuration'),policy=$('stagePolicy');
  const stallOption=$('stageStall');
  let turn=0,waiting=false,unready=true,blocked=true,epoch,page,selected,pin,owner;
  const set=(id,text)=>{$(id).textContent=text;};
  const draft=()=>({side:Number(side.value),limit:limit.value,amount:amount.value,seconds:Number(duration.value),policy:policy.value});
  function controls(disabled=unready,pending=blocked){
    unready=disabled;
    blocked=pending;
    load.disabled=more.disabled=$('stageLookup').disabled=unready||waiting;
    for(const button of $('stageRows').querySelectorAll('button'))button.disabled=unready||waiting;
    review.disabled=blocked||waiting||!epoch||!!snapshot().current?.wallet.paused;
    const changed=!cancellable(selected)||lookup.value.trim()!==selected.key;
    cancel.disabled=blocked||waiting||changed;
    const access=selected?.order&&cancellable(selected)?releaseAccess(selected):{};
    cancelReleased.hidden=!access.supported;
    cancelReleased.disabled=unready||waiting||changed||!access.enabled;
    selectionChanged?.();
  }
  function forgetPage(){
    page=null;
    more.hidden=true;
    $('stageRows').replaceChildren();
    set('stageListNotice','Refresh for private staged orders across all markets.');
  }
  function clear(){
    turn++;
    selected=pin=epoch=null;
    owner=null;
    waiting=false;
    forgetPage();
    $('stageDetail').open=false;
    $('stageResult').hidden=cancel.hidden=cancelReleased.hidden=true;
    side.value='0';duration.value='15';policy.value='fok';policy.disabled=false;
    stallOption.hidden=stallOption.disabled=true;
    set('stageCommitment',commitment+' '+cleanup);
    set('stageQuantityLabel','Exact quantity');set('reviewStage','Review staged FOK');
    set('stagePolicyHelp','Only the full amount can execute. No remainder rests.');
    amount.value=limit.value=$('stageKey').value='';
    for(const id of ['stageEstimate','stageMessage','stageReceipt','stageAvailable','stageEpoch','stageNotice'])
      $(id).replaceChildren();
    controls(true,true);
  }
  function render(){
    const scope=snapshot();
    if(!scope.current)return;
    const a=scope.current.wallet.assets[Number(side.value)?scope.market:0];
    const partial=policy.value==='limit',stall=duration.value==='30';
    set('stageQuantityLabel',partial?'Maximum quantity':'Exact quantity');
    set('reviewStage',partial?'Review staged limit':'Review staged FOK');
    set('stagePolicyHelp',stall?stallHelp+' '+stallTerms(partial,Number(side.value))+(partial?' '+stallNote:''):
      partial?permission:'Only the full amount can execute. No remainder rests.');
    set('stageCommitment',(stall?stallCommitment:commitment)+' '+cleanup);
    set('stageAvailable','Free · '+qty(a.free,a));
    set('stageLimitLabel',(side.value==='1'?'Minimum':'Maximum')+' price · ckUSDC');
    set('stageEpoch',epoch?'Pricing epoch · '+epoch:'Refresh to check the pricing epoch.');
    if(amount.value&&limit.value)try{
      const {reserved,source}=stageFunding(draft(),scope);
      set('stageEstimate','Reserve '+qty(reserved,source)+' · Free after reservation '+
        qty(BigInt(source.free)-reserved,source));
    }catch(error){set('stageEstimate',error.message);}
    else set('stageEstimate','Enter a quantity and a price to see the required reserve.');
  }
  function showPage(data,assets){
    page=data;
    table('stageRows',['Request key','Market','Order','Still held','Status','Expiry','Action'],data.rows.map(r=>{
      const check=document.createElement('button');
      check.type='button';check.textContent='Check';
      check.onclick=()=>inspect(r.key);
      const base=assets[r.asset];
      return [r.key,pair(base),stageName(r)+' · '+(r.side?'Sell ':'Buy ')+qty(r.amount,base)+' at '+unitPrice(r.price)+
        (allowsStall(r)&&r.order?' · Effective '+unitPrice(r.order.price):''),
        qty(heldAmount(r),r.side?base:assets[0]),stageStatus(r.status,r.order,r.source),date(r.deadline_ns),check];
    }),'No staged orders for this identity.');
    more.hidden=data.next==='0';
    set('stageListNotice',data.rows.filter(cancellable).length+' held among '+data.rows.length+
      ' shown · All markets · '+date(data.now_ns)+(more.hidden?'':' · Older receipts available'));
    const updated=selected&&data.rows.find(r=>r.key===selected.key);
    if(updated&&(updated.status!==selected.status||updated.order))
      result(stageOutcome({code:0,receipt:updated},{type:'stageStatus',key:updated.key},assets,date),updated.key);
  }
  function result(outcome,id){
    if(page?.rows.some(r=>r.key===id&&(r.status!==outcome.r?.status||
      r.order?.status!==outcome.r?.order?.status||r.order?.filled!==outcome.r?.order?.filled||
      r.order?.held!==outcome.r?.order?.held)))forgetPage();
    selected=outcome.r;
    const {user,current}=snapshot();
    owner=current&&{user,principal:current.principal,exchange:current.exchange};
    $('stageDetail').open=true;
    $('stageResult').hidden=false;
    $('stageKey').value=id;
    set('stageMessage',outcome.message);
    lines('stageReceipt',outcome.pairs);
    cancel.hidden=!cancellable(selected);
    controls();
    const action=selected?.order?.status===4?'Review release':'Review cancellation';
    cancel.textContent=cancelReleased.hidden?action:action+' by key';
    cancelReleased.textContent=action+' by order ID';
  }
  async function fetchPage(older){
    if(waiting||unready||older&&!page)return;
    const saved=++turn;
    waiting=true;controls();
    if(!older){epoch=null;forgetPage();}
    set('stageNotice','Checking staged orders…');
    try{
      if(!older)await refresh(false);
      if(saved!==turn)return;
      const scope=snapshot();
      const request={type:'stagePage',user:scope.user,before:older?page.next:'0'};
      const reply=await post(request);
      if(saved!==turn||scope.current!==snapshot().current)return;
      const assets=scope.current.wallet.assets;
      const data=checkedStagePage(reply,assets,older?page:null);
      policy.disabled=data.limits===false;
      if(policy.disabled)policy.value='fok';
      stallOption.hidden=stallOption.disabled=data.stall!==true;
      if(stallOption.disabled&&duration.value==='30')duration.value='15';
      showPage(data,assets);
      if(!older){
        set('stageNotice','Checking the pricing epoch…');
        const prices=await post({type:'prices',market:scope.market});
        if(saved!==turn||scope.current!==snapshot().current)return;
        const {mark}=checkedPrices(prices,scope.market);
        epoch=mark.epoch==='0'?null:mark.epoch;
      }
      set('stageNotice',epoch?'':'Prices are not configured. Immediate orders remain available.');
    }catch(error){
      if(saved!==turn)return;
      if(older)forgetPage();
      set('stageNotice','Refresh staged orders again. '+error.message);
    }finally{
      if(saved===turn){waiting=false;render();controls();}
    }
  }
  load.onclick=()=>fetchPage(false);
  more.onclick=()=>fetchPage(true);
  $('stageForm').oninput=event=>{
    if(event.target===side)amount.value=limit.value='';
    pin=null;
    render();
  };
  $('stageForm').onsubmit=async event=>{
    event.preventDefault();
    if(review.disabled)return;
    const saved=++turn,scope=snapshot(),inputs=draft();
    waiting=true;controls();
    try{
      if(inputs.seconds===30&&stallOption.disabled)throw Error('Refresh to check stall policy support.');
      stageFunding(inputs,scope);
      set('stageNotice','Checking epoch and time for this review…');
      const opened=performance.now();
      const prices=await post({type:'prices',market:scope.market});
      if(saved!==turn)return;
      if(scope.current!==snapshot().current||JSON.stringify(inputs)!==JSON.stringify(draft())||blocked)
        throw Error('Order or account changed. Review the current terms again.');
      if(performance.now()-opened>=Math.min(inputs.seconds,15)*1000)
        throw Error('Review expired. Check balances before starting another request.');
      const {mark}=checkedPrices(prices,scope.market);
      if(mark.epoch!==epoch){epoch=null;throw Error('Pricing epoch changed. Refresh staged orders and review again.');}
      const {item,pairs}=stageReview(inputs,scope,mark,key(),date);
      pin={item,opened,now:BigInt(mark.now_ns),inputs:JSON.stringify(inputs)};
      set('stageNotice','');
      describe(item,item.stall?'Allow this order to use the stall policy?':'Wait for the next price round?',
        item.stall?stallHelp+' '+(item.policy==='limit'?stallNote+' ':'Only the full quantity can execute on a fresh round. ')+
        stallCommitment+' '+cleanup:
        'At ordinary release, a test USD report controls timing only. A round must start after acceptance. Execution uses the live ckUSDC book within your limit. '+
        'No conversion or guaranteed fill at release. '+(item.policy==='limit'?permission+' ':'')+
        commitment+' A controller or publisher can delay a round. '+
        'The deadline stops execution, but delayed cleanup can keep funds reserved longer.',
        pairs,item.policy==='limit'?'Confirm staged limit':'Confirm staged FOK');
    }catch(error){if(saved===turn)set('stageNotice',error.message);}
    finally{if(saved===turn){waiting=false;render();controls();}}
  };
  lookup.oninput=()=>{pin=null;controls();};
  $('stageHistory').onsubmit=event=>{
    event.preventDefault();
    const id=$('stageKey').value.trim();
    if(!keyValid(id))return result({message:'Enter a nonzero 64-bit staged order key.',pairs:[]},id);
    inspect(id);
  };
  cancel.onclick=()=>cancelReview(false);
  cancelReleased.onclick=()=>cancelReview(true);
  function cancelReview(byId){
    if((byId?cancelReleased:cancel).disabled||!cancellable(selected)||lookup.value.trim()!==selected.key)return;
    const {user,current,market}=snapshot(),r=selected,base=current.wallet.assets[r.asset];
    const item={type:byId?'cancelReleased':'stageCancel',user,key:r.key,asset:r.asset,side:r.side,amount:r.amount,
      price:r.price,epoch:r.epoch,deadline:r.deadline_ns,generation:crypto.randomUUID()};
    if(isLimit(r))item.policy='limit';
    if(allowsStall(r)){
      item.stall=true;
      if(r.order)item.effective=r.order.price;
    }
    if(byId){
      const {enabled,previous}=releaseAccess(r);
      if(!enabled||stageCode(r)!==18||current.user!==user)return;
      Object.assign(item,{token:r.asset,orderId:r.order_id,remaining:r.order.remaining,held:r.order.held,
        principal:current.principal,exchange:current.exchange,previous});
      pin={item,selected,market,current};
    }
    if(r.order){
      const expired=r.order.status===4;
      const verb=expired?'Release hold':'Cancel remainder';
      describe(item,byId?(expired?'Release the hold for':'Cancel the remainder of')+' order #'+r.order_id+'?':
          expired?'Release this expired hold?':'Cancel the remaining quantity?',
        'Earlier fills are final. Only the unspent reserve can be returned. '+
        (expired?'Execution has stopped.':'A fill may still settle before cancellation and reduce the amount returned.')+
        (byId?' This affects only the displayed order ID.':''),
        [['Market',pair(base)],['Order ID','#'+r.order_id],['Side',r.side?'Sell':'Buy'],
          ...(item.stall?[['Submitted limit',unitPrice(r.price)],['Effective limit',unitPrice(r.order.price)]]:
            [['Limit',unitPrice(r.price)]]),
          ['Filled',qty(r.order.filled,base)],['Remaining',qty(r.order.remaining,base)],
          ['Reserved',qty(r.order.held,r.side?base:current.wallet.assets[0])],['Expiry',date(r.deadline_ns)],
          ['Deadline in IC nanoseconds',r.deadline_ns]],
        byId?verb+' by ID':verb);
      return;
    }
    describe(item,'Cancel this staged order?',(item.stall?stallCommitment:commitment)+
      ' A fill that settles first is final. Check the original receipt to verify the result.',
      [['Market',pair(base)],['Order',(r.side?'Sell ':'Buy ')+qty(r.amount,base)+' at '+unitPrice(r.price)],
        ['Reserved',qty(r.reserved,r.side?base:current.wallet.assets[0])],
        ['Earliest cancellation',date(BigInt(r.created_ns)+3n*SECOND)],['Expiry',date(r.deadline_ns)]],
      'Cancel staged order');
  }
  function valid(item){
    if(item.type==='cancelReleased'){
      const {user,current,market}=snapshot();
      if(pin?.item!==item||pin.selected!==selected||pin.market!==market||pin.current!==current||
         item.user!==user||current.user!==user||item.principal!==current.principal||item.exchange!==current.exchange||
         selected.key!==item.key||lookup.value.trim()!==item.key||selected.order?.id!==item.orderId||
         selected.order.remaining!==item.remaining||selected.order.held!==item.held)return false;
      const {enabled,previous}=releaseAccess(selected);
      return enabled&&previous===item.previous;
    }
    return pin?.item===item&&pin.inputs===JSON.stringify(draft())&&epoch===item.epoch&&
      pin.now+BigInt(Math.floor(performance.now()-pin.opened))*1_000_000n+
        (item.stall?15n*SECOND:0n)<BigInt(item.deadline);
  }
  function committed(item){
    forgetPage();
    if(item.type==='stage'){
      amount.value=limit.value='';policy.value='fok';pin=null;
      if(duration.value==='30')duration.value='15';
      render();
    }
  }
  function selectedParent(){
    const {user,current}=snapshot();
    if(!waiting&&selected&&lookup.value.trim()===selected.key&&owner?.user===user&&
       current?.principal===owner.principal&&current?.exchange===owner.exchange)return selected;
  }
  return {render,controls,clear,result,valid,committed,selectedParent};
}
