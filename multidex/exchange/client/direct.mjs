import {atoms,display} from './amounts.mjs';

const SECOND=1_000_000_000n;
const MAX_AMOUNT=10n**28n;
const unsigned=s=>typeof s==='string' && /^(0|[1-9]\d{0,38})$/.test(s) && BigInt(s)<1n<<128n;
const keyValid=s=>unsigned(s)&&BigInt(s)>0n&&BigInt(s)<1n<<64n;
const qty=(n,a)=>display(n,a.decimals)+' '+a.symbol;
const reasons=['Settled','Insufficient depth within the price limit','Minimum output missed',
  'Self-cross with your own resting order','Trade too small to settle'];
export const directReason=reason=>reasons[reason]??'Unknown reason';

export function directTerms(draft,{current,user,market},now) {
  const assets=current?.wallet.assets;
  if(!user||!assets?.[market]||current.user!==user||current.book.asset!==market||
    !Number.isInteger(market)||market<1||market>4)throw Error('Refresh the selected market.');
  const {side,mode,seconds}=draft;
  if(![0,1].includes(side)||!['exact','partial'].includes(mode)||![30,60,120].includes(seconds))
    throw Error('Check the swap direction, execution and expiry.');
  const source=assets[side?market:0],destination=assets[side?0:market];
  const input=atoms(draft.input,source.decimals);
  if(input>BigInt(source.free))throw Error('Only '+qty(source.free,source)+' is free. Reduce the input and preview again.');
  const limit=atoms(draft.limit,8);
  const minimum=atoms(draft.minimum,destination.decimals);
  if(input>MAX_AMOUNT||minimum>MAX_AMOUNT)throw Error('Input or minimum exceeds the exchange limit.');
  return {type:'directQuote',user,asset:market,side,exact:mode==='exact',
    input:String(input),limit:String(limit),minimum:String(minimum),deadline:String(now+BigInt(seconds)*SECOND)};
}

// Check each slice independently. An average execution price can hide a
// price outside the limit, and fees round down separately for every fill.
function checkPlan(r,scale,require){
  require(Array.isArray(r.plan)&&r.plan.length>0);
  const limit=BigInt(r.limit),fields=['amount','price','gross','fee'];
  let base=0n,gross=0n,fee=0n,previous;
  for(const fill of r.plan){
    require(fill&&fields.every(k=>unsigned(fill[k]))&&Object.keys(fill).length===fields.length);
    const amount=BigInt(fill.amount),price=BigInt(fill.price);
    const value=BigInt(fill.gross),charge=BigInt(fill.fee);
    require(amount>0n&&price>0n&&value>0n&&value===amount*price/scale&&charge===value/1000n);
    require(r.side?price>=limit:price<=limit);
    if(previous!==undefined)require(r.side?price<=previous:price>=previous);
    previous=price;
    base+=amount;gross+=value;fee+=charge;
  }
  require(base===BigInt(r.base)&&gross===BigInt(r.gross)&&fee===BigInt(r.fee));
}

// A response is conclusive only for the terms it identifies. In particular,
// a successful lookup by key alone cannot clear a different pending request.
export function checkedDirect(r,expected,assets){
  const quote=expected.type==='directQuote';
  const require=ok=>{if(!ok)throw Error(quote?'Incomplete or mismatched direct swap preview. Request a fresh preview.':
    'Incomplete or mismatched direct swap receipt. Check the original key again.');};
  require(r?.code===0&&Number.isInteger(r.asset)&&r.asset>=1&&r.asset<=4&&assets[r.asset]&&
    [0,1].includes(r.side)&&typeof r.exact==='boolean');
  require(quote?r.key==='0':keyValid(r.key)&&r.key===expected.key);
  if(expected.type!=='directStatus'){
    for(const k of ['asset','side','exact','input','limit','minimum'])require(r[k]===expected[k]);
    require(r.deadline_ns===expected.deadline);
  }
  for(const field of ['input','limit','minimum','base','gross','fee','target','spent','received',
                      'remaining','deadline_ns','created_ns','first_fill','last_fill'])require(unsigned(r[field]));
  const input=BigInt(r.input),limit=BigInt(r.limit),minimum=BigInt(r.minimum);
  const base=BigInt(r.base),gross=BigInt(r.gross),fee=BigInt(r.fee);
  const spent=BigInt(r.spent),received=BigInt(r.received),remaining=BigInt(r.remaining);
  require(input>0n&&input<=MAX_AMOUNT&&limit>0n&&minimum>0n&&minimum<=MAX_AMOUNT&&input===spent+remaining);
  require(keyValid(r.created_ns)&&keyValid(r.deadline_ns)&&BigInt(r.created_ns)<BigInt(r.deadline_ns));
  const scale=10n**BigInt(assets[r.asset].decimals+2);
  const target=r.side?input:r.exact?(input*1000n/1001n)*scale/limit:0n;
  require(BigInt(r.target)===target&&target<=MAX_AMOUNT&&base<=MAX_AMOUNT);
  if(quote)require(unsigned(r.free_input)&&unsigned(r.free_output)&&BigInt(r.free_input)>=input);
  if(quote&&r.status===2)checkPlan(r,scale,require);
  else require(r.plan===undefined||Array.isArray(r.plan)&&r.plan.length===0);
  if(quote||r.status===5)require(r.first_fill==='0'&&r.last_fill==='0');
  else require(keyValid(r.first_fill)&&keyValid(r.last_fill)&&BigInt(r.first_fill)<=BigInt(r.last_fill));
  if(r.status===5){
    require([1,2,3,4].includes(r.reason)&&!spent&&!received&&!base&&!gross&&!fee);
  }else{
    require(r.status===2&&r.reason===0&&base>0n&&gross>0n&&received>=minimum&&fee<=gross/1000n);
    require(!r.exact||base===target);
    require(r.side?spent===base&&received===gross-fee:spent===gross+fee&&received===base);
    // A sale may lose up to N-1 atoms versus the combined floor.
    const fills=quote?BigInt(r.plan.length):BigInt(r.last_fill)-BigInt(r.first_fill)+1n;
    const atLimit=base*limit/scale;
    require(fills<=base&&fills<=gross&&gross-1000n*fee<=999n*fills);
    require(r.side?gross+fills-1n>=atLimit:gross<=atLimit);
  }
  return r;
}

export function directNumbers(r,assets,date,preview=false){
  const base=assets[r.asset],cash=assets[0],source=r.side?base:cash,destination=r.side?cash:base;
  const rows=[
    ['Market',base.symbol+' / '+cash.symbol],
    ['Execution',(r.side?'Sell':'Buy')+' · '+(r.exact?'Exact':'Partial allowed')],
    [r.side?'Sell up to':'Maximum debit',qty(r.input,source)],
    [r.side?'Minimum price':'Maximum price',display(r.limit,8)+' ckUSDC'],
    ['Minimum output',qty(r.minimum,destination)],
  ];
  if(r.exact)rows.push(['Exact target',qty(r.target,base)]);
  rows.push(
    [preview?'Expected spend':'Spent',qty(r.spent,source)],
    [preview?'Expected receipt':'Received',qty(r.received,destination)],
    ['Gross',qty(r.gross,cash)],['Taker fee',qty(r.fee,cash)],['Unused input',qty(r.remaining,source)]);
  if(preview){
    rows.push(['Expected free '+source.symbol,qty(BigInt(r.free_input)-BigInt(r.spent),source)],
      ['Expected free '+destination.symbol,qty(BigInt(r.free_output)+BigInt(r.received),destination)]);
    if(r.status===2)r.plan.forEach((fill,i)=>{
      rows.push(['Planned fill '+(i+1),qty(fill.amount,base)+' at '+display(fill.price,8)+' '+cash.symbol+
        ' · Gross '+qty(fill.gross,cash)+' · Fee '+qty(fill.fee,cash)]);
    });
  }else{
    if(r.status===2)rows.push(['Fill IDs',r.first_fill===r.last_fill?'#'+r.first_fill:'#'+r.first_fill+' – #'+r.last_fill]);
    rows.push(['Processed',date(r.created_ns)],['Request key',r.key]);
  }
  rows.push(['Expiry',date(r.deadline_ns)]);
  return rows;
}

// A missing read might precede settlement. Only a pinned terminal receipt or
// a definitive admission refusal may release the shared browser consent slot.
export function directOutcome(result,item,assets,date,fail){
  const {code,receipt}=result;
  if(receipt===null&&Number.isInteger(code)&&code>0&&code<=255){
    if([8,16].includes(code))return {
      final:false,issue:true,message:'No direct swap receipt yet. Check the original key again.',pairs:[['Request key',item.key]],
    };
    return {final:true,issue:true,message:'Direct swap refused. '+fail(code),pairs:[['Request key',item.key]]};
  }
  if(code!==0)throw Error('Direct swap result unavailable. Check the original key again.');
  const r=checkedDirect(receipt,item,assets);
  const pairs=directNumbers(r,assets,date);
  const outcome=r.status===5?'Direct swap killed. '+directReason(r.reason)+'. No trade.':'Direct swap settled.';
  const summary=pairs.filter(([label])=>['Spent','Received','Gross','Taker fee','Unused input','Request key'].includes(label))
    .map(([label,value])=>label+' '+value).join(' · ');
  return {final:true,issue:r.status===5,heading:outcome,message:outcome+' '+summary,pairs};
}

export function setupDirect({post,snapshot,key,clock,date,fail,describe,lines,inspect}){
  const $=id=>document.getElementById(id);
  const form=$('directSwap'),preview=$('directQuote'),review=$('reviewDirect');
  const side=$('directSide'),mode=$('directMode'),expiry=$('directExpiry');
  const estimate=$('directEstimate'),notice=$('directNotice');
  let serial=0,quote,waiting=false,blocked=true,expiryTimer;
  function inform(message='',issue=false){
    notice.textContent=message;
    notice.classList.toggle('issue',issue);
  }
  function controls(disabled=blocked){
    blocked=disabled;
    preview.disabled=blocked||waiting;
    review.disabled=blocked||!quote;
  }
  function invalidate(){
    serial++;
    clearTimeout(expiryTimer);
    quote=null;
    waiting=false;
    estimate.hidden=true;
    estimate.replaceChildren();
    inform();
    controls();
  }
  function amountsClear(){
    for(const id of ['directInput','directLimit','directMinimum'])$(id).value='';
    invalidate();
  }
  function clear(){
    amountsClear();
    side.value='0';
    mode.value='exact';
    expiry.value='60';
    for(const id of ['directBase','directAvailable','directHelp','directInputLabel','directLimitLabel',
                      'directMinimumLabel','directMessage','directReceipt'])$(id).replaceChildren();
    $('directKey').value='';
    $('directResult').hidden=true;
  }
  function render(){
    const {market,current}=snapshot();
    if(!current||current.book.asset!==market)return;
    const base=current.wallet.assets[market],cash=current.wallet.assets[0];
    const sell=side.value==='1',exact=mode.value==='exact';
    const source=sell?base:cash;
    $('directBase').textContent=base.symbol;
    $('directInputLabel').textContent=sell?'Sell up to · '+base.symbol:'Maximum debit · ckUSDC';
    $('directLimitLabel').textContent=(sell?'Minimum':'Maximum')+' price · ckUSDC';
    $('directMinimumLabel').textContent='Minimum output · '+(sell?cash:base).symbol;
    $('directAvailable').textContent='Free · '+qty(source.free,source);
    const rule=sell?(exact?'Sell the full amount or cancel.':'Sell up to this amount. Unfilled tokens stay free.'):
      (exact?'The budget and price cap set a fixed quantity. Fill it all or cancel. Better prices leave cash unused.':
        'Spend up to the budget at eligible prices. Rounding or limited depth can leave cash unused.');
    $('directHelp').textContent=rule+' The 0.10% fee per fill '+(sell?'comes out of the proceeds.':'is included in the budget.')+
      ' Enter a positive minimum for the entire swap after fees.';
  }
  function draft(){
    return {side:Number(side.value),mode:mode.value,seconds:Number(expiry.value),
      input:$('directInput').value,limit:$('directLimit').value,minimum:$('directMinimum').value};
  }
  form.oninput=event=>{
    if(event.target===side)amountsClear();
    else invalidate();
    render();
  };
  $('directDetail').ontoggle=()=>{if(!$('directDetail').open)invalidate();};
  function active(saved){
    const now=snapshot();
    return saved.serial===serial&&saved.current===now.current&&saved.terms.user===now.user&&
      saved.terms.asset===now.market&&JSON.stringify(draft())===saved.draft;
  }
  function expired(){
    invalidate();
    inform('Preview expired. Request a fresh preview before reviewing.',true);
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if(blocked||waiting)return;
    invalidate();
    const turn=serial;
    try{
      const scope=snapshot(),inputs=draft();
      const terms=directTerms(inputs,scope,clock());
      const saved={terms,serial:turn,current:scope.current,draft:JSON.stringify(inputs)};
      waiting=true;
      controls();
      inform('Checking your balance and the current order book…');
      const result=await post(terms);
      if(!active(saved))return;
      if(result.code)return inform('Preview refused. '+fail(result.code),true);
      const assets=scope.current.wallet.assets;
      const r=checkedDirect(result.receipt,terms,assets);
      const left=BigInt(terms.deadline)-clock();
      if(left<=0n)return expired();
      const warning=r.status===5?'No fill expected. '+directReason(r.reason)+'. Conditions may change before execution.':'';
      const pairs=directNumbers(r,assets,date,true);
      quote={...saved,pairs,warning};
      expiryTimer=setTimeout(()=>{if(turn===serial)expired();},Number(left/1_000_000n));
      inform(warning||'Preview only. Prices and depth can change before execution.',!!warning);
      estimate.hidden=false;
      lines('directEstimate',pairs);
    }catch(error){
      if(turn===serial)inform(error.message,true);
    }finally{
      if(turn===serial){waiting=false;controls();}
    }
  };
  review.onclick=()=>{
    if(blocked||!quote)return;
    if(!active(quote)||clock()>=BigInt(quote.terms.deadline))return expired();
    const item={...quote.terms,type:'direct',key:key()};
    const base=quote.current.wallet.assets[item.asset].symbol;
    const detail='The book is checked again on submission. A self-cross or missed minimum kills the entire swap. '+
      'No remainder rests. The 0.10% taker fee is rounded down per fill.';
    describe(item,'Swap '+(item.side?base+' for ckUSDC':'ckUSDC for '+base)+'?',
      (quote.warning?quote.warning+' ':'')+detail,quote.pairs.map(row=>[...row]),'Confirm direct swap');
  };
  function result(outcome,id){
    $('directKey').value=id;
    $('directMessage').textContent=outcome.heading||outcome.message;
    $('directMessage').classList.toggle('issue',outcome.issue);
    lines('directReceipt',outcome.pairs);
    $('directResult').hidden=false;
  }
  $('directHistory').onsubmit=event=>{
    event.preventDefault();
    const id=$('directKey').value.trim();
    if(!keyValid(id))return result({message:'Enter a nonzero 64-bit swap key.',issue:true,pairs:[]},id);
    inspect(id);
  };
  return {render,clear,amountsClear,invalidate,controls,result};
}
