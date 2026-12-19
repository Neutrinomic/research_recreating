import {atoms,display} from './amounts.mjs';

const MAX_AMOUNT=10n**28n, U128=1n<<128n, U64=1n<<64n, SECOND=1_000_000_000n;
const unsigned=s=>typeof s==='string'&&/^(0|[1-9]\d{0,38})$/.test(s)&&BigInt(s)<U128;
const keyValid=s=>unsigned(s)&&BigInt(s)>0n&&BigInt(s)<U64;
const marketValid=n=>Number.isInteger(n)&&n>=1&&n<=4;
const quantity=(n,asset)=>display(n,asset.decimals)+' '+asset.symbol;
const reasons=['Settled','Insufficient depth or sale proceeds','Absolute minimum missed',
  'Proportional minimum missed','Your own order blocks the swap','Trade too small to settle'];
export const partialReason=reason=>reasons[reason]??'Unknown reason';

export function partialTerms(draft,{current,user,market},now){
  const assets=current?.wallet.assets;
  if(!user||!marketValid(market)||!assets?.[market]||current.user!==user||current.book.asset!==market)
    throw Error('Refresh the selected market.');
  const {target,seconds}=draft;
  if(!marketValid(target)||!assets[target]||target===market)throw Error('Choose a different asset to receive.');
  if(![30,60,120].includes(seconds)||now<=0n)throw Error('Check the swap expiry.');
  const deadline=now+BigInt(seconds)*SECOND;
  if(deadline>=U64)throw Error('Check the swap expiry.');
  const parse=(name,text,scale)=>{
    try{return atoms(text,scale);}
    catch(error){throw Error(name+' · '+error.message);}
  };
  const requested=parse('Sale amount',draft.requested,assets[market].decimals);
  const floor=parse('Minimum sale price',draft.floor,8),cap=parse('Maximum purchase price',draft.cap,8);
  const absolute=parse('Absolute minimum',draft.absolute,assets[target].decimals);
  const full=parse('Minimum for full sale',draft.full,assets[target].decimals);
  if([requested,absolute,full].some(n=>n>MAX_AMOUNT))throw Error('Amount exceeds the exchange limit.');
  // The private quote projects releases and rechecks the full authorization.
  // Local balances can predate an expiry or a passive fill.
  return {type:'partialQuote',user,source:market,target,requested:String(requested),floor:String(floor),
    cap:String(cap),absolute:String(absolute),full:String(full),deadline:String(deadline)};
}

const terms=['requested','floor','cap','absolute','full'];
const movements=['sold','received','sale_gross','sale_fee','buy_gross','buy_fee','residual'];
const ids=['first_fill','last_sale','last_fill'];
const balances=['free_source','free_target','free_quote'];
const fields=['amount','price','gross','fee'];

// A quoted leg discloses every price, quantity and charge. Committed
// receipts retain aggregate amounts and a contiguous range of fill IDs.
function checkLeg(r,sale,scale,preview,require){
  const plan=sale?r.sale_plan:r.buy_plan;
  const amount=BigInt(sale?r.sold:r.received),limit=BigInt(sale?r.floor:r.cap);
  const gross=BigInt(sale?r.sale_gross:r.buy_gross),fee=BigInt(sale?r.sale_fee:r.buy_fee);
  if(!preview){
    const count=sale?BigInt(r.last_sale)-BigInt(r.first_fill)+1n:BigInt(r.last_fill)-BigInt(r.last_sale);
    require(count>0n&&count<=amount&&count<=gross);
    // Each floor can discard less than one atom per execution.
    require(fee<=gross/1000n&&gross-fee*1000n<=999n*count);
    const bound=amount*limit/scale;
    require(sale?gross+count-1n>=bound:gross<=bound);
    return;
  }
  require(plan.length>0);
  let size=0n,value=0n,charges=0n,previous;
  for(const fill of plan){
    require(fill&&Object.keys(fill).length===4&&fields.every(k=>unsigned(fill[k])));
    const n=BigInt(fill.amount),price=BigInt(fill.price);
    const g=BigInt(fill.gross),f=BigInt(fill.fee);
    require(n>0n&&price>0n&&g>0n&&g===n*price/scale&&f===g/1000n);
    require(sale?price>=limit:price<=limit);
    if(previous!==undefined)require(sale?price<=previous:price>=previous);
    previous=price;
    size+=n;value+=g;charges+=f;
  }
  require(size===amount&&value===gross&&charges===fee);
  if(sale){
    // Removing even one atom from the final sale slice must leave the
    // purchase underfunded. This also catches over-selling on fee plateaus.
    const last=plan.at(-1),smaller=(BigInt(last.amount)-1n)*BigInt(last.price)/scale;
    const reduced=gross-fee-BigInt(last.gross)+BigInt(last.fee)+smaller-smaller/1000n;
    require(reduced<BigInt(r.buy_gross)+BigInt(r.buy_fee));
  }
}

export function checkedPartial(r,expected,assets){
  const preview=expected.type==='partialQuote';
  const require=ok=>{if(!ok)throw Error(preview?'Incomplete or mismatched partial swap preview. Request a fresh preview.':
    'Incomplete or mismatched partial swap receipt. Check the original sale key again.');};
  require(r?.code===0&&marketValid(r.source)&&marketValid(r.target)&&r.source!==r.target&&
    assets[r.source]&&assets[r.target]);
  require(preview?r.sell_key==='0'&&r.buy_key==='0':
    keyValid(r.sell_key)&&keyValid(r.buy_key)&&r.sell_key!==r.buy_key&&r.sell_key===expected.key);
  if(expected.type!=='partialStatus'){
    require(preview||r.buy_key===expected.buyKey);
    for(const k of ['source','target',...terms])require(r[k]===expected[k]);
    require(r.deadline_ns===expected.deadline);
  }
  require(keyValid(r.created_ns)&&keyValid(r.deadline_ns)&&BigInt(r.created_ns)<BigInt(r.deadline_ns));
  for(const k of [...terms,...movements,...ids,...balances])require(unsigned(r[k]));
  require(terms.every(k=>BigInt(r[k])>0n));
  const requested=BigInt(r.requested),absolute=BigInt(r.absolute),full=BigInt(r.full);
  const sold=BigInt(r.sold),received=BigInt(r.received);
  require([requested,absolute,full,received].every(n=>n<=MAX_AMOUNT)&&sold<=requested);
  require(Array.isArray(r.sale_plan)&&Array.isArray(r.buy_plan));
  if(preview){
    require(BigInt(r.free_source)>=requested&&BigInt(r.free_target)+received<U128&&
      BigInt(r.free_quote)+BigInt(r.residual)<U128);
  }else require(balances.every(k=>r[k]==='0'));
  if(!preview||r.status===5)require(!r.sale_plan.length&&!r.buy_plan.length);
  if(preview||r.status===5)require(ids.every(k=>r[k]==='0'));
  else require(ids.every(k=>keyValid(r[k])));
  if(r.status===5){
    require([1,2,3,4,5].includes(r.reason)&&movements.every(k=>r[k]==='0'));
    return r;
  }
  // These products can exceed u128 even for fully admissible terms.
  require(r.status===2&&r.reason===0&&sold>0n&&received>=absolute&&received*requested>=full*sold);
  const cost=BigInt(r.buy_gross)+BigInt(r.buy_fee);
  require(cost>0n&&cost+BigInt(r.residual)===BigInt(r.sale_gross)-BigInt(r.sale_fee));
  checkLeg(r,true,10n**BigInt(assets[r.source].decimals+2),preview,require);
  checkLeg(r,false,10n**BigInt(assets[r.target].decimals+2),preview,require);
  return r;
}

export function partialNumbers(r,assets,date,preview=false){
  const cash=assets[0],source=assets[r.source],target=assets[r.target];
  const money=n=>quantity(n,cash),sell=n=>quantity(n,source),buy=n=>quantity(n,target);
  const price=n=>display(n,8)+' '+cash.symbol;
  const rows=[
    ['Sell up to',sell(r.requested)],['Minimum sale price',price(r.floor)],['Maximum purchase price',price(r.cap)],
    ['Absolute minimum',buy(r.absolute)],['Minimum for full sale',buy(r.full)],
    [preview?'Expected sale':'Sold',sell(r.sold)],[preview?'Expected receipt':'Received',buy(r.received)],
    ['Unused source',sell(BigInt(r.requested)-BigInt(r.sold))],['Surplus',money(r.residual)],
    ['Sale gross',money(r.sale_gross)],['Sale fee',money(r.sale_fee)],
    ['Net sale proceeds',money(BigInt(r.sale_gross)-BigInt(r.sale_fee))],
    ['Purchase gross',money(r.buy_gross)],['Purchase fee',money(r.buy_fee)],
    ['Purchase cost',money(BigInt(r.buy_gross)+BigInt(r.buy_fee))],['Existing ckUSDC at risk',money(0n)],
    ['Expiry',date(r.deadline_ns)],
  ];
  if(preview){
    rows.push(['Expected free '+source.symbol,sell(BigInt(r.free_source)-BigInt(r.sold))],
      ['Expected free '+target.symbol,buy(BigInt(r.free_target)+BigInt(r.received))],
      ['Expected free '+cash.symbol,money(BigInt(r.free_quote)+BigInt(r.residual))]);
    for(const [name,plan,format] of [['sale',r.sale_plan,sell],['purchase',r.buy_plan,buy]])
      plan.forEach((f,i)=>rows.push(['Planned '+name+' '+(i+1),format(f.amount)+' at '+price(f.price)+
        ' · Gross '+money(f.gross)+' · Fee '+money(f.fee)]));
  }else{
    if(r.status===2){
      const range=(a,b)=>a===b?'#'+a:'#'+a+' – #'+b;
      rows.push(['Sale fill IDs',range(r.first_fill,r.last_sale)],
        ['Purchase fill IDs',range(String(BigInt(r.last_sale)+1n),r.last_fill)]);
    }
    rows.push(['Processed',date(r.created_ns)],['Request key',r.sell_key],['Buy request key',r.buy_key]);
  }
  return rows;
}

export function partialOutcome(result,item,assets,date,fail){
  const {code,receipt}=result;
  if(receipt===null&&Number.isInteger(code)&&code>0&&code<=255){
    const pairs=[['Request key',item.key]];
    if(item.buyKey)pairs.push(['Buy request key',item.buyKey]);
    if([8,16].includes(code))return {
      final:false,issue:true,message:'No partial swap receipt yet. Check the original sale key again.',pairs};
    return {final:true,issue:true,message:'Partial swap refused. '+fail(code),pairs};
  }
  if(code!==0)throw Error('Partial swap result unavailable. Check the original sale key again.');
  const r=checkedPartial(receipt,item,assets);
  const pairs=partialNumbers(r,assets,date);
  const heading=r.status===5?'Partial swap killed. '+partialReason(r.reason)+'. Neither leg filled.':'Partial swap settled.';
  const summary=pairs.filter(([label])=>['Sold','Received','Unused source','Surplus','Sale fee','Purchase fee','Request key'].includes(label))
    .map(([label,value])=>label+' '+value).join(' · ');
  return {final:true,issue:r.status===5,heading,message:heading+' '+summary,pairs};
}

export function setupPartial({post,snapshot,key,clock,date,fail,describe,lines,inspect,sale}){
  const $=id=>document.getElementById(id);
  const form=$('partialSwap'),detail=$('partialDetail'),target=$('partialTarget');
  const preview=$('partialQuote'),review=$('reviewPartial'),notice=$('partialNotice');
  const estimate=$('partialEstimate'),expiry=$('partialExpiry'),separate=$('partialSale');
  let serial=0,quote,waiting=false,blocked=true,timer;
  function inform(message='',issue=false){
    notice.textContent=message;
    notice.classList.toggle('issue',issue);
  }
  function controls(disabled=blocked){
    blocked=disabled;
    preview.disabled=blocked||waiting;
    review.disabled=blocked||!quote;
    separate.disabled=blocked;
  }
  function invalidate(){
    serial++;
    clearTimeout(timer);
    quote=null;
    waiting=false;
    estimate.hidden=true;
    estimate.replaceChildren();
    inform();
    controls();
  }
  function amountsClear(){
    for(const k of terms)$('partial'+k[0].toUpperCase()+k.slice(1)).value='';
    invalidate();
  }
  function clear(){
    amountsClear();
    expiry.value='60';
    target.replaceChildren();
    detail.open=false;
    for(const id of ['partialAvailable','partialAbsoluteLabel','partialFullLabel','partialMessage','partialReceipt'])
      $(id).replaceChildren();
    $('partialKey').value='';
    $('partialResult').hidden=true;
  }
  function render(){
    const {market,current}=snapshot();
    if(!current||current.book.asset!==market)return;
    const assets=current.wallet.assets;
    if(!target.options.length)
      for(const row of assets)if(row.asset&&row.asset!==market)target.add(new Option(row.symbol,row.asset));
    const symbol=assets[Number(target.value)].symbol;
    $('partialAvailable').textContent='Last free balance · '+quantity(assets[market].free,assets[market]);
    $('partialAbsoluteLabel').textContent='Absolute minimum · '+symbol;
    $('partialFullLabel').textContent='Minimum for full sale · '+symbol;
  }
  function draft(){
    return {target:Number(target.value),seconds:Number(expiry.value),
      requested:$('partialRequested').value,floor:$('partialFloor').value,cap:$('partialCap').value,
      absolute:$('partialAbsolute').value,full:$('partialFull').value};
  }
  form.oninput=event=>{
    invalidate();
    if(event.target===target){
      for(const name of ['partialCap','partialAbsolute','partialFull'])$(name).value='';
      render();
    }
  };
  detail.ontoggle=()=>{if(!detail.open)invalidate();};
  function active(saved){
    const scope=snapshot();
    return saved.serial===serial&&saved.current===scope.current&&saved.terms.user===scope.user&&
      saved.terms.source===scope.market&&saved.draft===JSON.stringify(draft());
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
      const scope=snapshot(),inputs=draft(),terms=partialTerms(inputs,scope,clock());
      const saved={terms,serial:turn,current:scope.current,draft:JSON.stringify(inputs)};
      waiting=true;
      controls();
      inform('Checking both books and your free balances…');
      const result=await post(terms);
      if(!active(saved))return;
      if(result.code)return inform('Preview refused. '+fail(result.code),true);
      const assets=scope.current.wallet.assets;
      const r=checkedPartial(result.receipt,terms,assets);
      const left=BigInt(terms.deadline)-clock();
      if(left<=0n)return expired();
      const warning=r.status===5?'No fill expected. '+partialReason(r.reason)+'. Conditions may change before execution.':'';
      const pairs=partialNumbers(r,assets,date,true);
      quote={...saved,pairs,warning};
      timer=setTimeout(()=>{if(turn===serial)expired();},Number(left/1_000_000n));
      inform(warning||'Preview only. Nothing is reserved. The exchange checks both books again on submission.',!!warning);
      estimate.hidden=false;
      lines('partialEstimate',pairs);
    }catch(error){
      if(turn===serial)inform(error.message,true);
    }finally{
      if(turn===serial){waiting=false;controls();}
    }
  };
  review.onclick=()=>{
    if(blocked||!quote)return;
    if(!active(quote)||clock()>=BigInt(quote.terms.deadline))return expired();
    const item={...quote.terms,type:'partial',key:key(),buyKey:key()};
    if(!keyValid(item.key)||!keyValid(item.buyKey)||item.key===item.buyKey)
      return inform('Two distinct request keys are required. Review again.',true);
    const assets=quote.current.wallet.assets;
    const explanation='No existing ckUSDC can fund this purchase. No sale alone. '+
      'The exchange chooses the largest affordable purchase and sells only what it needs. '+
      'The absolute minimum always applies. The second minimum scales with the fraction sold. '+
      'A missed minimum cancels both legs with no search for a smaller swap. '+
      'Both books can change. Matching stops at your own orders. Neither leg rests. Each fill costs 0.10% rounded down.';
    describe(item,'Allow a partial swap from '+assets[item.source].symbol+' to '+assets[item.target].symbol+'?',
      (quote.warning?quote.warning+' ':'')+explanation,
      [...quote.pairs,['Buy request key',item.buyKey]],'Confirm partial swap');
  };
  separate.onclick=()=>{
    if(blocked)return;
    invalidate();
    sale();
  };
  function result(outcome,id){
    $('partialKey').value=id;
    $('partialMessage').textContent=outcome.heading||outcome.message;
    $('partialMessage').classList.toggle('issue',outcome.issue);
    lines('partialReceipt',outcome.pairs);
    $('partialResult').hidden=false;
  }
  $('partialHistory').onsubmit=event=>{
    event.preventDefault();
    const id=$('partialKey').value.trim();
    if(!keyValid(id))return result({message:'Enter a nonzero 64-bit sale key.',issue:true,pairs:[]},id);
    inspect(id);
  };
  return {render,clear,amountsClear,invalidate,controls,result};
}
