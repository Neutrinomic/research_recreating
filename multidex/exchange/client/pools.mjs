import {atoms,display} from './amounts.mjs';
import {symbols} from './navigation.mjs';

const ops=['','createPool','fundPool','returnPoolCash'];
const labels=['','Create pool','Fund pool','Return to wallet'];
const terms=['type','user','principal','exchange','key','pool_id','name','isolated','amount','token','generation','confirm'];
const uuid=v=>typeof v==='string'&&/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(v);
const money=n=>display(n,6)+' ckUSDC';
const mode=row=>row.isolated?'Isolated':'Cross';
const op=item=>ops.indexOf(item?.type);
export const poolAction=item=>op(item)>0;
const same=(a,b)=>a?.name===b.name&&a.isolated===b.isolated;
const whole=(v,bits=64)=>typeof v==='string'&&/^(0|[1-9]\d{0,38})$/.test(v)&&BigInt(v)<1n<<BigInt(bits);
const id=v=>whole(v)&&v!=='0';
const cash=v=>whole(v,128)&&BigInt(v)<=10n**28n;
const binding=(body,current)=>current?.principal&&current?.exchange&&
  current.principal===body?.principal&&current.exchange===body.exchange;
function requireMatch(ok){
  if(!ok)throw Error('Pool data does not match the reviewed account or request. Refresh and check status.');
}
function checkName(s){
  if(typeof s!=='string'||s.length>128||[...s].length>64)throw Error('Enter at most 64 characters.');
  if(/^[=+@-]|[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(s))
    throw Error('Remove control characters and any leading =, +, - or @.');
}
// Never let a directional override in a private label obscure the numeric ID.
const title=s=>JSON.stringify(s).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
  ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
const caption=row=>'#'+row.pool_id+' · '+title(row.name)+' · '+mode(row);

export function checkedPoolAccount(reply,current){
  const a=reply?.account,asset=current?.wallet?.assets?.[0];
  requireMatch(binding(reply,current)&&uuid(reply.generation)&&a?.code===0&&whole(a.revision)&&
    asset?.symbol==='ckUSDC'&&asset.decimals===6&&
    ['free','held','locked'].every(k=>cash(a[k])&&a[k]===asset[k])&&cash(a.cash)&&
    Array.isArray(a.pools)&&a.pools.length<=64);
  let prev=0n,total=0n;
  for(const p of a.pools){
    requireMatch(id(p?.pool_id)&&BigInt(p.pool_id)>prev&&cash(p.cash)&&id(p.revision)&&
      BigInt(p.revision)<=BigInt(a.revision)&&typeof p.isolated==='boolean');
    checkName(p.name);
    prev=BigInt(p.pool_id);
    total+=BigInt(p.cash);
  }
  const claims=total+BigInt(a.free)+BigInt(a.held)+BigInt(a.locked);
  requireMatch(total===BigInt(a.cash)&&claims<=10n**28n&&(a.revision!=='0'||claims===0n));
  return a;
}

export function poolAmount(type,input,free,pool){
  const n=atoms(input,6);
  if(type==='fundPool'){
    if(n>BigInt(free))throw Error('Funding exceeds your free exchange cash. Order holds and withdrawal locks are unavailable.');
    if(n<10000000n&&n!==BigInt(free))throw Error('Fund at least 10 ckUSDC or all remaining free cash.');
  }else if(type!=='returnPoolCash'||n>BigInt(pool)){
    throw Error('Return at most the available cash in this pool.');
  }
  return n;
}

export function validatePoolIntent(item,current){
  requireMatch(poolAction(item)&&binding(item,current)&&typeof item.user==='string'&&item.user&&item.user===current.user&&
    Number.isInteger(item.token)&&item.token>=1&&item.token<=4&&id(item.key)&&uuid(item.generation)&&
    typeof item.isolated==='boolean'&&item.confirm===true&&cash(item.amount)&&
    (op(item)===1?item.pool_id==='0'&&item.amount==='0':id(item.pool_id)&&item.amount!=='0'));
  checkName(item.name);
  if('closureGeneration' in item)
    requireMatch(uuid(item.closureGeneration)&&item.closureGeneration!==item.generation);
}

// A close adds a one-use review ID. It never replaces the original
// movement, even after a lost response and another explicit review.
export function originalPoolIntent({closureGeneration,...original}){return original;}

export function poolClosureRequest(item,submit=false){
  validatePoolIntent(item,item);
  const {user,principal,exchange,closureGeneration}=item;
  const request={user,principal,exchange,original:originalPoolIntent(item)};
  if(!submit)return {type:'reviewPoolClosure',...request};
  requireMatch(uuid(closureGeneration));
  return {type:'closeUnusedPoolKey',...request,closureGeneration,confirm:true};
}

export function poolResponse(reply,item,lookup=false,closure=''){
  validatePoolIntent(item,item);
  const r=reply?.receipt;
  requireMatch(binding(reply,item)&&r?.key===item.key&&
    (lookup||reply.attempt&&reply.token===item.token&&reply.generation===item.generation));
  if(reply.attempt)requireMatch(terms.every(k=>reply.attempt[k]===item[k]));
  if(closure==='review'||closure==='submit')requireMatch(lookup&&reply.attempt);
  if(closure==='submit')requireMatch(uuid(item.closureGeneration)&&reply.closureGeneration===item.closureGeneration);
  if(r.op===4){
    requireMatch(lookup&&closure&&r.code===0&&id(r.revision)&&id(r.when_ns)&&
      r.pool_id==='0'&&r.name===''&&r.isolated===false&&
      r.amount==='0'&&r.cash_after==='0'&&r.wallet_after==='0');
    return r;
  }
  if(r.code!==0||r.op===0){
    requireMatch(r.op===0&&r.pool_id==='0'&&r.name===''&&r.isolated===false&&
      ['amount','cash_after','wallet_after','when_ns','revision'].every(k=>r[k]==='0'));
    if(r.code===10)throw Error('Request key conflict. Check the original pool request.');
    if(lookup&&r.code===0&&(closure==='check'||closure==='review')){
      if(closure==='review')requireMatch(uuid(reply.closureGeneration)&&
        reply.closureGeneration!==item.closureGeneration&&reply.closureGeneration!==item.generation);
      return r;
    }
    if(closure==='submit'||closure==='review'||item.closureGeneration)
      throw Error(r.code===7?'Closure capacity reached. Check the original pool request.':
        'Pool closure unresolved. Check status again before taking any action.');
    if(![1,3,5,6,7,8,9].includes(r.code)||lookup&&!reply.attempt)
      throw Error('No matching pool receipt yet. Do not send the transfer again.');
    return r;
  }
  requireMatch(r.op===op(item)&&id(r.pool_id)&&same(r,item)&&r.amount===item.amount&&
    (r.op===1?r.cash_after==='0':r.pool_id===item.pool_id)&&id(r.when_ns)&&id(r.revision)&&
    cash(r.wallet_after)&&cash(r.cash_after)&&BigInt(r.cash_after)+BigInt(r.wallet_after)<=10n**28n);
  if(r.op===2)requireMatch(BigInt(r.cash_after)>=BigInt(r.amount)&&
    (BigInt(r.amount)>=10000000n||r.wallet_after==='0'));
  if(r.op===3)requireMatch(BigInt(r.wallet_after)>=BigInt(r.amount));
  return r;
}

// The wallet may have changed again, but the pool cannot disappear or
// move backwards. Equal revisions require the original post-state.
export function matchPool(r,a){
  if(r.op===4){
    requireMatch(BigInt(a.revision)>=BigInt(r.revision));
    return;
  }
  const p=a.pools.find(x=>x.pool_id===r.pool_id);
  requireMatch(p&&same(p,r)&&BigInt(p.revision)>=BigInt(r.revision)&&
    (p.revision!==r.revision||r.cash_after===p.cash)&&
    (r.revision!==a.revision||r.wallet_after===a.free));
}

export function setupPools({post,snapshot,key,date,lines,table,describe,feedback,fail}){
  const $=id=>document.getElementById(id);
  const panel=$('poolDetail'),select=$('poolSelect');
  let view,reading,context,chosen='',blocked=true,scope=0;

  function selected(){
    return view?.account.pools.find(p=>p.pool_id===select.value);
  }
  function controls(disabled=blocked){
    blocked=disabled;
    const {current}=snapshot(),a=view?.account,p=selected();
    const off=blocked||!a||!current?.wallet.member||context!==current;
    $('createPool').disabled=off||current.wallet.paused||a.pools.length===64;
    $('fundPool').disabled=off||!p||current.wallet.paused||a.free==='0';
    $('returnPoolCash').disabled=off||!p||p.cash==='0';
    select.disabled=!a?.pools.length;
    $('poolAmount').disabled=!p;
  }
  function summary(){
    const a=view.account,p=selected();
    lines('poolSummary',[['Free in wallet',money(a.free)],['Across all pools',money(a.cash)],
      ['Order holds',money(a.held)],['Withdrawal locks',money(a.locked)],
      ['Selected pool',p?caption(p):'Select a pool'],['Available to return',p?money(p.cash):'—']]);
    $('poolSummary').hidden=false;
    controls();
  }
  function reset(){
    ++scope;
    view=reading=context=undefined;
    select.replaceChildren(new Option('Choose a pool',''));
    $('poolSummary').hidden=true;
    for(const id of ['poolSummary','poolRows','poolNotice'])$(id).replaceChildren();
    controls();
  }
  function clear(){
    chosen='';
    panel.open=false;
    $('poolPanel').hidden=$('poolLink').hidden=$('poolExportNote').hidden=true;
    $('poolName').value=$('poolAmount').value='';
    $('poolMode').value='cross';
    $('poolResult').hidden=true;
    $('poolReceipt').replaceChildren();
    reset();
  }
  function load(){
    const {user,current,enabled}=snapshot();
    if(!current||!user||!enabled)return;
    if(context===current&&reading)return reading;
    const serial=++scope;
    context=current;
    $('poolNotice').textContent='Checking cash and pool balances…';
    reading=post({type:'poolAccount',user,principal:current.principal,exchange:current.exchange}).then(reply=>{
      if(serial!==scope||snapshot().current!==current)return;
      const a=checkedPoolAccount(reply,current);
      view=reply;
      for(const row of a.pools)select.add(new Option(caption(row),row.pool_id));
      select.value=a.pools.some(p=>p.pool_id===chosen)?chosen:'';
      if(!select.value)chosen=$('poolAmount').value='';
      table('poolRows',['Pool ID','Name','Mode','Cash · ckUSDC'],a.pools.map(row=>
        ['#'+row.pool_id,title(row.name),mode(row),display(row.cash,6)]),'You have no pools.');
      $('poolNotice').textContent=!current.wallet.member?'Fund your exchange wallet before creating a pool.':
        current.wallet.paused?'Creation and funding paused. Cash returns are available.':
        a.pools.length===64?'All 64 pool slots in use. Reuse an existing pool.':'';
      summary();
      return a;
    }).catch(()=>{
      if(serial!==scope)return;
      reset();
      $('poolNotice').textContent='Pool balances unavailable or changed. Refresh before continuing.';
    });
    return reading;
  }
  function render(){
    reset();
    if(!snapshot().enabled)return;
    $('poolPanel').hidden=$('poolLink').hidden=$('poolExportNote').hidden=false;
    if(panel.open)void load();
  }
  panel.ontoggle=()=>{
    if(panel.open)void load();
    else reset();
  };
  $('poolLink').onclick=()=>{panel.open=true;};
  select.onchange=()=>{
    chosen=select.value;
    $('poolAmount').value='';
    if(view)summary();
  };
  function draft(type){
    const {user,current,market}=snapshot(),a=view?.account;
    requireMatch(panel.open&&a&&context===current&&current.user===user);
    const item={type,user,principal:current.principal,exchange:current.exchange,
      token:market,generation:view.generation,confirm:true};
    if(type==='createPool'){
      const name=$('poolName').value||'Pool';
      checkName(name);
      return {...item,pool_id:'0',name,isolated:$('poolMode').value==='isolated',amount:'0'};
    }
    const p=selected();
    if(!p)throw Error('Choose a pool to continue.');
    const amount=poolAmount(type,$('poolAmount').value,a.free,p.cash);
    return {...item,pool_id:p.pool_id,name:p.name,isolated:p.isolated,amount:String(amount)};
  }
  function valid(item){
    try{
      const latest=draft(item.type);
      return terms.every(k=>k==='key'||item[k]===latest[k]);
    }catch{return false;}
  }
  function review(type){
    if(blocked)return;
    try{
      const item={...draft(type),key:key()},operation=op(item),a=view.account;
      const rows=[['Pool',operation===1?title(item.name):'#'+item.pool_id+' · '+title(item.name)],
        ['Mode',mode(item)],['Market at review',symbols[item.token]+' / ckUSDC']];
      if(operation!==1){
        const delta=BigInt(item.amount)*(operation===2?1n:-1n);
        rows.push(['From',operation===2?'Free exchange wallet':'Pool #'+item.pool_id],
          ['To',operation===2?'Pool #'+item.pool_id:'Free exchange wallet'],
          ['Amount',money(item.amount)],['Estimated free after',money(BigInt(a.free)-delta)],
          ['Estimated pool after',money(BigInt(selected().cash)+delta)]);
      }
      rows.push(['Ledger fee','None']);
      describe(item,labels[operation]+'?',operation===1?
        'This creates a permanent empty pool. Funding requires another review.':
        'Only cash moves within your exchange account. No loan, order or external payment will be made.',
        rows,labels[operation]);
    }catch(error){feedback(error.message,true);}
  }
  $('poolCreate').onsubmit=e=>{e.preventDefault();review('createPool');};
  $('poolMove').onsubmit=e=>e.preventDefault();
  $('fundPool').onclick=()=>review('fundPool');
  $('returnPoolCash').onclick=()=>review('returnPoolCash');

  function check(item){
    const {enabled,current,market,user,deferredMarket}=snapshot();
    if(!enabled)throw Error('Pool recovery unavailable on this exchange.');
    validatePoolIntent(item,current);
    requireMatch(user===item.user);
    if(deferredMarket||market!==item.token)
      throw Error('Switch back to '+symbols[item.token]+' / ckUSDC to check this pool request.');
  }
  function reviewClosure(previous,closureGeneration){
    check(previous);
    const item={type:'closeUnusedPoolKey',user:previous.user,key:previous.key,previous,closureGeneration};
    describe(item,'Close unused pool key?',
      'Never close a key used as a wallet payment memo. You could lose access to an unclaimed direct deposit. Closing this unused key permanently prevents the original request from arriving later. If it already succeeded, its result stands. No cash moves on closure.',
      [['Original request',labels[op(previous)]],
       ['Pool',op(previous)===1?title(previous.name)+' · '+mode(previous):caption(previous)],
       ['Amount',money(previous.amount)],['Market at review',symbols[previous.token]+' / ckUSDC'],
       ['Ledger fee','None']],'Close unused pool key');
  }
  async function reconcile(item,r){
    check(item);
    if(r.code)return;
    panel.open=true;
    const a=await load();
    check(item);
    requireMatch(a&&a===view?.account);
    matchPool(r,a);
  }
  function show(r){
    if(r.op===4){
      chosen=select.value=$('poolAmount').value=$('poolName').value='';
      summary();
      lines('poolReceipt',[['Confirmed','Unused pool key closed'],['Key',r.key],
        ['Recorded',date(r.when_ns)],['Revision',r.revision]]);
      $('poolResult').hidden=false;
      feedback('Unused pool key closed · '+r.key+'. No cash moved.');
      return;
    }
    if(r.code){
      feedback(({5:'Pool terms invalid. Check the name, ID, amount and available cash.',
        8:'Pool unavailable to this account.',9:'Pool review expired or changed. Review the current balances again.'})[r.code]||fail(r.code),true);
      return;
    }
    chosen=select.value=r.pool_id;
    $('poolAmount').value='';
    if(r.op===1)$('poolName').value='';
    summary();
    lines('poolReceipt',[['Confirmed',labels[r.op]],['Pool',caption(r)],['Amount',money(r.amount)],
      ['Wallet after',money(r.wallet_after)],['Pool after',money(r.cash_after)],
      ['Key',r.key],['Recorded',date(r.when_ns)],['Revision',r.revision]]);
    $('poolResult').hidden=false;
    feedback(['','Created pool #'+r.pool_id+'.','Funded pool #'+r.pool_id+' with '+money(r.amount)+'.',
      'Returned '+money(r.amount)+' from pool #'+r.pool_id+' to your exchange wallet.'][r.op]+
      ' No loan or order opened.');
  }
  return {render,controls,clear,check,reconcile,show,valid,reset,reviewClosure};
}
