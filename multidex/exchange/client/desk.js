import {boundReplacement,replacementResponse,replacementSlot,replacementTerms} from './replacement.mjs';
import {boundStageReplacement,assessStageReplacement} from './stage-replace.mjs';
import {setupStageReplacement} from './stage-replace-form.mjs';
import {guardStatus,priceErrors} from './price-guard.mjs';
import {exitTicket,exitEvidence} from './stage-exit-proof.mjs';
import {depthControls} from './depth.mjs';
import {marketTools} from './market.mjs';
import {setupMarks} from './marks.mjs';
import {setupHistory,timeline,resolveOrder} from './history.mjs';
import {pending as pendingIntent,claim,acknowledge,cancellations,claimCancel,acknowledgeCancel,
  exitSlot,readExit,claimExit,finishExit,pendingBehindExit,
  orderBinding,claimClosure,finishOrder,finishReplacement,poolBinding,finishPool,claimPoolClosure} from './consent.mjs';
import {checkedTicket,recoveryResult,winnerTicket} from './recovery.mjs';
import {poolAction,poolResponse,poolClosureRequest,setupPools} from './pools.mjs';
import {swapBudget,setupSwapPreview} from './swap-preview.mjs';
import {directOutcome,setupDirect} from './direct.mjs';
import {partialOutcome,setupPartial} from './paired.mjs';
import {setupStaging,stageOutcome} from './staging.mjs';
import {atoms,display,pricing,withdrawable} from './amounts.mjs';
import {makerAction,setupMaker} from './maker.mjs';
import {marketIndex,navigation,publicDepth} from './navigation.mjs';
import {setupProfile} from './profile.mjs';
import {mountGuide} from './guide.mjs';

const $ = id => document.getElementById(id);
const set = (id,text) => { const el=$(id);if(el.textContent!==text)el.textContent=text; };
const key = () => String(crypto.getRandomValues(new BigUint64Array(1))[0] || 1n);
// Closing a modal can republish the entire background accessibility tree.
// Preserve the visible receipt as static text until a new message arrives.
const statusNode = $('status');
document.addEventListener('beforetoggle', event => {
  if (event.target instanceof HTMLDialogElement && event.newState === 'open') {
    statusNode.removeAttribute('role');
    statusNode.removeAttribute('aria-live');
  }
}, true);
const status = (message,issue=false) => {
  if (statusNode.textContent !== message) {
    statusNode.setAttribute('role','status');
    statusNode.setAttribute('aria-live','polite');
    statusNode.textContent=message;
  }
  statusNode.classList.toggle('issue',issue);
};
let observedAt=0,reviewAt=0,reviewEpoch=0;
const clock=()=>BigInt(current.wallet.now)+BigInt(Math.floor(performance.now()-observedAt))*1_000_000n;
const isPush=()=>depositing&&$('method').value==='push';
const requests = ['Unknown','Prepared','In progress','Uncertain','Confirmed','Refused','Cancelled','Proven absent'];
const canScan = tx => (tx?.kind===1||tx?.kind===2) && (tx.status===2||tx.status===3);
const scanCutoff = tx => {
  const cutoff=BigInt(tx.created)+86_700_000_000_000n;
  return cutoff>BigInt(tx.expires)?cutoff:BigInt(tx.expires);
};
const canRetry=tx=>canScan(tx)&&tx.recovery?.retry===true&&tx.status===3&&tx.attempts===1&&clock()>=BigInt(tx.created)&&
  clock()<BigInt(tx.expires)&&!(tx.kind===1?current.wallet.paused:rows()[tx.asset].frozen);
let scan;
const states = ['Unknown','Resting','Filled','Cancelled','Expired','Killed'];
const kinds = ['Limit','Immediate or cancel','Fill or kill','Post only','Direct swap · Partial allowed','Direct swap · Exact','Partial swap'];
const errors = ['','Authentication required.','Asset configuration unavailable.','Trading is paused.',
  'Account or request unavailable.','Unsupported quantity or precision.','Insufficient spendable funds.',
  'Local capacity reached.','Unknown request.','Delivery in progress.','Request key conflict.',
  'Ledger rejected this operation.','Request expired.','Request already closed.','Wrong owner.',
  'Ledger evidence did not match.','Delivery uncertain.','More ledger history is required.','This asset is frozen pending a reserve review.'];
errors[19]='Ledger fee changed or unavailable. No payment prepared. Refresh before reviewing again.';
Object.assign(errors,priceErrors);
errors[251]='Storage unavailable. Check the original receipt before continuing.';
const fail = code => errors[code] || 'Exchange error ' + code + '.';
const date = ns => new Date(Number(BigInt(ns) / 1_000_000n)).toISOString().replace('T',' ').replace('Z',' UTC');
const qty = (n,a) => display(n,a.decimals)+' '+a.symbol;
const value = (n,dec=6) => display(n,dec);
let session, current, localKey, busy=false, loading=false, intent, side=0, depositing=true, handles=false;
let replacementEnabled=false,stageReplacementEnabled=false,supportsRecovery=false,supportsPools=false,supportsPoolClosure=false,missingOrder,missingPool;
let supportsGuard=false;
const guardEnabled=()=>supportsGuard;
const initialRoute=location.hash;
let market=Math.max(1,marketIndex(initialRoute)),token=0,requestNumber=0,stale=true;
let user='',deferredMarket;
$('user').value=user;
const profile=setupProfile({post,choose:slot=>{
  if(busy||!session)return;
  syncMarket(slot,true);
  if(slot===market)profile.visit(slot);
  else changeMarket(slot);
}});
const updateSwap=setupSwapPreview({post,snapshot:()=>({user,market,current})});
const quoteTools={post,snapshot:()=>({user,market,current}),key,clock,date,fail,describe,lines};
const direct=setupDirect({...quoteTools,inspect:id=>inspectQuoted('direct',id)});
const partial=setupPartial({...quoteTools,inspect:id=>inspectQuoted('partial',id),sale:()=>{
  // Open a blank sale. Neither the pair's prices nor its consent carry over.
  direct.amountsClear();
  $('directSide').value='1';$('directMode').value='exact';$('directExpiry').value='60';
  direct.render();
  $('directDetail').open=true;
  $('directInput').focus();
}});
const staging=setupStaging({...quoteTools,refresh,table,releaseAccess,inspect:id=>inspectQuoted('stage',id),
  selectionChanged:()=>stageReplace.controls()});
const stageReplace=setupStageReplacement({...quoteTools,feedback,guardEnabled,enabled:()=>stageReplacementEnabled,
  selectedParent:staging.selectedParent});
const quoted={direct:{view:direct,read:directOutcome},partial:{view:partial,read:partialOutcome},
  stage:{view:staging,read:stageOutcome}};
const maker=setupMaker({supportsReplacement:()=>replacementEnabled,snapshot:()=>current,guardEnabled,post,describe,feedback,clock,key,date,qty,orderWarnings});
const pools=setupPools({post,key,date,lines,table,describe,feedback,fail,
  snapshot:()=>({user,current,market,deferredMarket,enabled:supportsPools})});
const rows = () => current.wallet.assets;
const recall=()=>pendingIntent(localKey,user,current);
let checkedCancel;
function cancelMarkers() {
  try{return cancellations(localKey,user);}
  catch{return null;}
}
const independent=item=>item?.type==='cancel'||item?.type==='cancelReleased';
const exitReviews=new WeakMap(),exitChecks=new WeakMap();
const followsTransfer=item=>['reconcile','cancelTransfer','recover','retryTransfer'].includes(item.type);
const canExit=stage=>stageReplacementEnabled&&stage?.type==='stageReplace'&&
  boundStageReplacement(stage,current)&&cancelMarkers()?.length===0&&
  !current.history.some(t=>t.status>0&&t.status<4&&!t.refusedByWallet);
const cancelWarning=item=>'Cancellation unconfirmed · '+(item.type==='cancelReleased'?
  'Order #'+item.orderId+' · Request key '+item.key:item.key);
function releaseAccess(row){
  if(!handles)return {};
  const markers=cancelMarkers(),pending=recall();
  const marker=markers?.find(x=>x.key===row.key);
  const enabled=!!markers&&!pending?.unreadable&&
    !(pending?.key===row.key&&['stage','stageCancel'].includes(pending.type))&&
    (!marker||marker.type==='cancelReleased'&&marker.generation===checkedCancel&&
      marker.principal===current?.principal&&marker.exchange===current?.exchange&&marker.orderId===row.order_id);
  return {supported:true,enabled,previous:marker?.generation};
}
function remember(item) {
  // A read may select a receipt for this tab. It cannot grant shared consent.
  if(!localKey||!user||item.user!==user)throw Error('Check the original account.');
  sessionStorage.setItem(localKey,JSON.stringify(item));
}
window.addEventListener('storage',event=>{
  if(!user||busy||![replacementSlot(current),exitSlot(current),localKey,localKey+'.cancellations',localKey+'.orderOwner',localKey+'.poolOwner'].includes(event.key))return;
  if($('review').open) {
    intent=null;
    $('review').close();
  }
  if(!current||loading)return;
  if(!event.newValue){
    stale=true;
    feedback('Another tab finished an instruction. Refresh before continuing.');
  }else feedback('Another tab has an unresolved request. Check its status before continuing.');
  recovery();controls();
});
function feedback(text,issue=false) {
  status(text,issue);
  if ($('status').getBoundingClientRect().bottom<0) $('status').scrollIntoView();
}
function button(label,fn) {
  const b=document.createElement('button');
  b.type='button'; b.textContent=label; b.onclick=fn;
  return b;
}
function lines(id,pairs) {
  $(id).replaceChildren();
  for (const [label,text] of pairs) {
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=label;
    dd.textContent=text;
    $(id).append(dt,dd);
  }
}
function table(id,columns,data,empty) {
  const container=$(id);
  container.replaceChildren();
  if (!data.length) {
    container.removeAttribute('role');
    container.removeAttribute('aria-labelledby');
    const p=document.createElement('p'); p.className='empty'; p.textContent=empty;
    container.append(p);
    return;
  }
  container.setAttribute('role','table');
  container.setAttribute('aria-labelledby',id+'Heading');
  for(const [i,row] of [columns,...data].entries()) {
    const div=document.createElement('div');
    div.className=i?'datarow':'datarow head';
    div.setAttribute('role','row');
    for (const [j,cell] of row.entries()) {
      const field=document.createElement('span');
      field.setAttribute('role',i?'cell':'columnheader');
      if(i){
        // Mobile labels repeat the column headers visually, only once in the accessibility tree.
        const caption=document.createElement('span');
        caption.className='mobileCaption';
        caption.setAttribute('aria-hidden','true');
        caption.textContent=columns[j];
        field.append(caption);
        const rowLabel=id+'-label-'+i;
        if(!j)field.id=rowLabel;
        if(cell instanceof HTMLButtonElement)cell.setAttribute('aria-describedby',rowLabel);
      }
      field.append(cell);
      div.append(field);
    }
    container.append(div);
  }
}
async function post(item) {
  const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json',
    'X-Desk-Session':session},body:JSON.stringify(item)});
  const body=await response.json();
  if (!response.ok) {
    const error=Error(body.error || 'No response. Check the original request before proceeding.');
    error.invalid=response.status===400;
    throw error;
  }
  return body;
}
function controls() {
  const unready=busy||loading||stale||!user;
  $('refresh').disabled=busy||loading;
  $('user').disabled=$('market').disabled=busy||!session;
  $('recentMarkets').inert=$('market').disabled;
  $('token').disabled=busy||loading;
  if(!busy&&deferredMarket){
    const to=deferredMarket;
    deferredMarket=undefined;
    changeMarket(to);
    return;
  }
  const pending=recall(),blocked=unready||!!pending;
  pools.controls(blocked);
  maker.controls(blocked);
  $('reviewOrder').disabled=blocked||current?.wallet.paused;
  $('reviewSwap').disabled=blocked||current?.wallet.paused;
  direct.controls(blocked||!!current?.wallet.paused);
  partial.controls(blocked||!!current?.wallet.paused);
  staging.controls(unready,blocked);
  stageReplace.controls(blocked);
  $('directLookup').disabled=$('partialLookup').disabled=unready;
  const unavailable=current?.balance==null||unready||!!pending&&(depositing||!canExit(pending));
  $('reviewTransfer').disabled=unavailable||(depositing?current?.wallet.paused:!!current?.wallet.assets[token].frozen);
  $('maximum').disabled=unavailable||depositing||!!current?.wallet.assets[token].frozen||withdrawable(rows()[token])===0n;
  for (const e of document.querySelectorAll('#rows button,#receipts button,#recovery button,#allowances button')) e.disabled=busy||loading;
  $('reviewCloseOrder').disabled=$('reviewClosePool').disabled=unready;
  const markers=cancelMarkers();
  for(const b of document.querySelectorAll('#rows button[data-order]')){
    const marker=markers?.find(x=>x.key===b.dataset.order);
    const checked=marker?.type==='cancel'&&marker.generation===checkedCancel;
    b.disabled=busy||loading||stale||!markers||!!(marker&&!checked);
    b.textContent=marker?(checked?'Review cancellation':'Cancellation unconfirmed'):b.dataset.label;
  }
  $('confirm').disabled=busy||loading||stale;
  $('export').disabled=unready;
  $('findReceipt').disabled=unready;
  $('recover').disabled=unready;
}
const marketPanel=marketTools({post,table,date});
const marks=setupMarks({post,date,lines,table,scope:()=>({market,user})});
const accountHistory=setupHistory({post,scope:()=>({user,current,stale}),table,feedback});
for(const [heading,copy] of [
  ['rowsHeading','All open orders and recent closed orders. Download account history for older orders.'],
  ['fillsHeading','Recent executions only. Account activity includes earlier fills.'],
]){
  const note=document.createElement('p');
  note.className='sub';
  note.textContent=copy;
  $(heading).after(note);
}
const bookDepth=depthControls((guest,price,amount)=>{
  if(loading||busy||guest!==!user||(!guest&&(!current||stale)))return;
  const quantity=$(guest?'publicQuantity':'quantity');
  $(guest?'publicPrice':'price').value=price;
  if(amount!==undefined)quantity.value=amount;
  if(guest)$('previewTicket').oninput();else estimate();
  quantity.focus();
});
function preview() {
  const a=rows()[market];
  const price=atoms($('price').value,8),n=atoms($('quantity').value,a.decimals);
  return {price,n,...pricing(n,price,a.decimals)};
}
function estimate() {
  if(!current) return;
  const source=rows()[side?market:0],pay=rows()[token],fee=BigInt(pay.fee);
  set('available',qty(source.free,source));
  set('reviewOrder',side?'Review sell':'Review buy');
  $('reviewOrder').classList.toggle('sell',!!side);
  set('reviewTransfer',depositing?'Review deposit':'Review withdrawal');
  $('duration').disabled=['1','2'].includes($('kind').value);
  if($('duration').disabled) $('duration').value='0';
  if($('quantity').value && $('price').value) {
    try {
      const q=preview();
      set('estimate','Required now · '+qty(side?q.n:q.hold,source)+' · Gross at limit '+value(q.gross)+' ckUSDC');
    }catch(error){set('estimate',error.message);}
  } else set('estimate','Funds remain reserved for the open quantity until execution or cancellation.');
  $('methodGroup').hidden=!depositing;
  $('maximum').hidden=depositing;
  const costs=depositing&&!isPush()?fee*2n:fee;
  const text=depositing&&!isPush()?'Two ledger fees · ':'Ledger fee · ';
  set('charges',text+qty(costs,pay)+(!depositing?' · Maximum after fee '+qty(withdrawable(pay),pay):''));
  if($('amount').value) try {
    set('charges',text+qty(costs,pay)+' · Total debit '+qty(atoms($('amount').value,pay.decimals)+costs,pay));
  }catch(error){set('charges',error.message);}
}
function render() {
  const {book,wallet,principal,exchange,ledgers,history}=current;
  const a=rows()[market],p=rows()[token];
  if (!$('token').options.length)
    for(const row of rows())$('token').add(new Option(row.symbol,row.asset));
  $('market').value=String(market);$('token').value=String(token);
  $('desk').hidden=false;
  $('sections').hidden=false;
  const frozen=rows().filter(r=>r.frozen).map(r=>r.symbol);
  $('pauseBanner').hidden=!wallet.paused;
  set('pauseBanner',wallet.paused?'Trading and deposits paused. Cancellations and receipt checks remain available. '+
    (frozen.length?'Withdrawals frozen for '+frozen.join(', ')+'. Other assets remain available.':'Withdrawals remain available.'):'');
  set('rules','Maker 0.05% · Taker 0.10% · Price then time');
  $('priceGuard').hidden=!supportsGuard;
  if(supportsGuard)set('priceGuard',guardStatus(current.guard,market));
  if($('target').dataset.market!==String(market)){
    $('target').replaceChildren();
    for(const row of rows())if(row.asset&&row.asset!==market)$('target').add(new Option(row.symbol,row.asset));
    $('target').dataset.market=String(market);
  }
  set('swapFunds','Available · '+qty(a.free,a));
  set('pair',a.symbol); set('quantityLabel','Quantity · '+a.symbol);
  document.querySelectorAll('.base').forEach(e=>e.textContent=a.symbol);
  document.querySelectorAll('.marketName').forEach(e=>e.textContent=a.symbol+' / ckUSDC');
  bookDepth.render(book,a,false);
  marketPanel.render(market,a);
  $('cash').replaceChildren();
  for(const [caption,amount] of [['Ledger wallet',current.balance],['Exchange free',p.free]]){
    const row=document.createElement('div');row.className='availability';
    const b=document.createElement('strong');b.textContent=amount===null?'Unavailable':qty(amount,p);row.append(caption,b);$('cash').append(row);
  }
  $('ledgerIssue').hidden=current.balance!==null;
  set('ledgerIssue',current.balance===null?
    p.symbol+' wallet unavailable. Refresh before a new transfer. You can still check receipts and cancel orders.':'');
  lines('accounts',[[user+' · default account',principal],['Exchange reserve',exchange],[p.symbol+' ledger',ledgers[token]]]);
  table('positions',['Asset','Spendable','Order holds','Withdrawals'],wallet.assets.map(r=>[
    r.symbol, ...[r.free,r.held,r.locked].map(n=>value(n,r.decimals))]));
  table('rows',['Order','Limit','Filled','Remaining','Reserved','Result','Action'],[...book.orders].reverse().map(r=>[
    '#'+r.id+' '+(r.side?'Sell':'Buy')+' · '+(r.kind!==6&&r.route_peer&&r.route_peer!=='0'?'Swap':kinds[r.kind])+
      ' · Key '+r.key+(BigInt(r.deadline_ns)?' · Until '+date(r.deadline_ns):''),value(r.price,8),value(r.filled,a.decimals),
    value(r.remaining,a.decimals),qty(r.held,rows()[r.side?market:0]),
    (r.kind===4||r.kind===5||r.kind===6)&&r.status===2
      ? (r.side&&BigInt(r.remaining)>0n?'Partially sold · remainder free':'Settled')
      : states[r.status],
    r.status===1||r.status===4&&BigInt(r.held)>0n ? cancelButton(r):'—']),
    'No open or recent orders for this identity and market.');
  table('fills',['Fill','Price','Quantity','Gross ckUSDC','Fee ckUSDC'],[...book.fills].reverse().map(r=>[
    '#'+r.id+' '+(r.maker?'Maker':'Taker')+' · '+(r.side?'Sell':'Buy')+' · '+date(r.at_ns),value(r.price,8),value(r.amount,a.decimals),value(r.gross),value(r.fee)]),
    'No recent filled trades for this identity and market.');
  table('receipts',['Request','Amount','Transfer fee','Status','Receipt'],history.map(r=>[
    (r.kind===2?'Withdrawal':r.kind===3?'Direct deposit':'Deposit')+' · '+r.key,qty(r.amount,rows()[r.asset]),
    [5,6,7].includes(r.status)?'Not charged':qty(r.fee,rows()[r.asset]),
    (r.refusedByWallet?'Wallet refused':requests[r.status])+(r.status===4?' · Block '+r.block:''),
    button('Check',()=>inspectTransfer(r.key))]),'No transfers from this account.');
  maker.render();direct.render();partial.render();staging.render();pools.render();estimate(); recovery(); void updateSwap();
}
function recovery(){
  missingOrder=missingPool=undefined;
  $('reviewCloseOrder').hidden=$('reviewClosePool').hidden=true;
  // A new tab may have no browser memory. Only restore an existing
  // receipt. Never infer authority to send, approve or retry from it.
  if(!recall()&&current) {
    const open=current.history.find(t=>t.status>0&&t.status<4&&!t.refusedByWallet);
    if(open)remember({type:open.kind===2?'withdraw':open.kind===3?'push':'deposit',key:open.key,user});
    else if(current.unknownMaker)remember(current.unknownMaker);
  }
  const item=recall();
  const extra=$('otherCancellations');
  extra.replaceChildren();
  const exit=item?.type==='withdraw'&&readExit(current);
  const prior=exit&&pendingBehindExit(localKey,user,current);
  const staged=prior?.type==='stageReplace'&&JSON.stringify(prior)===JSON.stringify(exit.stage);
  const warning=staged?' · Staged replacement unconfirmed · New key '+prior.key:'';
  if(staged){
    const check=button('Check staged replacement',()=>checkIntent(prior));
    check.id='checkStageExit';
    extra.append(check);
  }
  for(const marker of cancelMarkers()||[]){
    if(item?.type===marker.type&&item.generation===marker.generation)continue;
    const line=document.createElement('p');
    line.append(cancelWarning(marker)+' ',
      button('Check cancellation',()=>checkIntent(marker)));
    extra.append(line);
  }
  extra.hidden=!extra.childElementCount;
  $('retryTransfer').hidden=true;
  $('recovery').hidden=!item;
  $('abort').hidden=true;$('reconcile').hidden=true;
  $('scanInfo').hidden=true;$('recover').hidden=true;
  $('check').hidden=!!item?.unreadable;
  if (!item) return;
  if(item.unreadable){
    set('pending','Recovery storage is unavailable. New submissions are blocked. Restore access and refresh before continuing.');
    return;
  }
  if(item.type==='closeUnusedOrder'){
    set('pending','Order key closure unconfirmed · '+item.key+'. Check status before continuing.');
    return;
  }
  if(poolAction(item)){
    const operation={createPool:'creation',fundPool:'funding',returnPoolCash:'return'}[item.type];
    set('pending','Pool '+(item.closureGeneration?'key closure':operation)+' unconfirmed · '+item.key+'. Check status before continuing.');
    return;
  }
  const action={cancelAfter:'timer change',cancelOrders:'bulk cancellation',replace:'replacement',direct:'direct swap',partial:'partial swap'}[item.type]||item.type;
  set('pending','Check '+action+' · '+item.key+' before starting another request.'+warning);
  if(item.type==='partial'){
    set('pending','Check partial swap · Sale key '+item.key+' · Buy key '+item.buyKey+' before starting another request.');
    return;
  }
  if(item.type==='stage'||item.type==='stageCancel'){
    set('pending',(item.type==='stage'?'Staged order':'Staged cancellation')+' unconfirmed · '+item.key+
      '. Check the original receipt before continuing.');
    return;
  }
  if(item.type==='stageReplace'){
    set('pending','Staged replacement unconfirmed · '+(item.waiting?'Waiting sequence ':'Order #')+
      item.parentId+' · Original key '+item.oldKey+' · New key '+item.key+'. Check status before continuing.');
    return;
  }
  if(independent(item)){
    set('pending',cancelWarning(item)+'. Check status before trying again.');
    return;
  }
  if(makerAction(item)||item.type==='order'||item.type==='swap'||item.type==='direct')return;

  const tx=current?.history.find(t=>t.key===item.key);
  if(tx){
    if(exit)try{exitTicket(exit,tx);}catch{
      set('pending','Withdrawal receipt mismatch · '+item.key+'. Check status again.'+warning);
      return;
    }
    $('abort').hidden=tx.status!==1||tx.kind===3;
    $('reconcile').hidden=tx.kind===3 ? tx.status!==1 : ![2,3].includes(tx.status);
    set('pending',requests[tx.status]+' · '+qty(tx.amount,rows()[tx.asset])+' · '+tx.key+
      (item.block?' · Ledger block '+item.block:'')+warning);
    $('retryTransfer').hidden=!canRetry(tx);
    if(canScan(tx)){
      if(tx.recovery?.posting) {
        const action=['','Local posting in progress. Check status again.',
          'Posting definition changed. An operator must review the original request.',
          'Local posting failed. Verify the same ledger block again. Do not send funds.'][tx.recovery.posting];
        $('scanInfo').hidden=false;set('scanInfo',action);
        $('reconcile').hidden=tx.recovery.posting!==3;
        return;
      }
      if(tx.recovery&&(!scan||scan.key!==tx.key||BigInt(scan.next)<BigInt(tx.recovery.next)))
        noteProgress(tx.key,tx.recovery);
      const eligible=BigInt(current.wallet.now)>scanCutoff(tx);
      const progress=scan?.key===tx.key && scan.user===user && BigInt(scan.tip)>0n;
      const waiting='Scan available after '+date(scanCutoff(tx))+'. Refresh then to check eligibility.';
      const next=progress?scan.next+' of '+scan.tip+' ledger blocks checked. ':'';
      $('scanInfo').hidden=false;
      set('scanInfo',eligible?next+'Check up to eight blocks at a time. Only a final receipt settles the transfer.':waiting);
      $('recover').hidden=!eligible;
      set('recover',progress?'Scan next page':'Scan history');
    }
  }
}
async function refresh(tell=true,fetchBalance=false) {
  const serial=++requestNumber;
  stageReplace.clear();
  pools.reset();
  marks.clear();
  direct.invalidate();partial.invalidate();
  loading=true; controls();
  marketPanel.clear();
  bookDepth.clear();
  accountHistory.invalidate();
  const scope={user,market,token};
  try {
    if(!user){
      const next=await post({type:'public',market});
      if(serial!==requestNumber)return;
      publicDepth(next,market);
      bookDepth.render(next,next,true);
      marketPanel.render(market,next);
      status('Signed out · Public market data from the local exchange.');
      return;
    }
    const next=await post({type:'read',...scope,refresh:fetchBalance});
    if(serial!==requestNumber) return;
    if(next.user!==user||next.book.asset!==market||next.token!==token) throw Error('Account changed. Refresh first.');
    current=next; observedAt=performance.now();stale=false; resetAllowance();render();if(fetchBalance)void updateSwap(true);
    void profile.load(next);
    void accountHistory.refresh();
    if(tell)status(next.wallet.paused?$('pauseBanner').textContent:
      user+' · '+(next.wallet.member?'Connected':'Fund your exchange account to trade')+' · Updated '+date(next.wallet.now),next.wallet.paused);
  }catch(e){
    if(serial!==requestNumber)return;
    stale=true;current=null;marketPanel.clear();bookDepth.clear();accountHistory.invalidate();
    $('public').hidden=$('desk').hidden=$('recovery').hidden=$('sections').hidden=true;
    status('Exchange data unavailable. Refresh to reconnect. '+e.message,true);
    if(!tell)throw e;
  }finally{if(serial===requestNumber){loading=false;controls();}}
}
function describe(item,heading,explain,pairs,label) {
  if(busy||loading||stale||!current||$('review').open) return;
  const pending=recall();
  if(pending && pending.key!==item.key && !independent(item)&&!exitReviews.has(item)) return;
  if(followsTransfer(item)&&pending?.type==='withdraw'){
    try{
      const exit=readExit(current);
      if(exit){
        exitTicket(exit,current.history.find(tx=>tx.key===item.key));
        exitChecks.set(item,JSON.stringify(exit));
      }
    }catch{feedback('Withdrawal evidence changed. Check status again.',true);return;}
  }
  reviewAt=performance.now();reviewEpoch=requestNumber;intent=Object.freeze(item);
  set('heading',heading); set('explain',explain); set('confirm',label);
  $('blockLabel').hidden=item.type!=='reconcile';$('block').value='';
  if(current.maker.seconds&&['order','cancel','cancelReleased','swap','direct','partial','stage','stageCancel','replace','stageReplace','cancelOrders'].includes(item.type)){
    pairs.push(['Cancel timer','A committed order, cancellation or swap restarts the '+current.maker.seconds+
      '-second timer across all markets. Refresh and status checks never restart it.']);
  }
  if(supportsGuard&&['order','swap','direct','partial','stage'].includes(item.type)&&current.guard?.rule!==0)
    pairs.push(['Price guard',guardStatus(current.guard,market)+
      (['swap','partial'].includes(item.type)?' Each market is checked separately.':'')+
      ' The exchange checks the book and publication at submission.']);
  lines('terms',[...pairs,['Account · '+user,current.principal],['Exchange',current.exchange],['Request key',item.key]]);
  $('review').showModal();$('back').focus();
  document.querySelector('#review .reviewDetails').scrollTop=0;
}
function cancelButton(t) {
  const b=button(t.status===4?'Release':'Cancel',()=>{
    const marker=cancelMarkers()?.find(x=>x.key===t.key);
    if(marker&&(marker.type!=='cancel'||marker.generation!==checkedCancel))return;
    cancel(t,marker?.generation);
  });
  b.dataset.order=t.key;
  b.dataset.label=b.textContent;
  return b;
}
function cancel(t,previous) {
  const a=rows()[market];
  describe({type:'cancel',user,key:t.key,token:market,previous,generation:crypto.randomUUID()},'Cancel order #'+t.id+'?',
    'Only the open quantity can be cancelled. Fills that settle first are final.',
    [['Remaining',qty(t.remaining,a)],['Held',qty(t.held,rows()[t.side?market:0])]],'Cancel order');
}
function orderWarnings(side,kind,limit){
  const best=(side?current.book.bids:current.book.asks)[0];
  const crosses=price=>side?limit<=BigInt(price):limit>=BigInt(price);
  const warnings=[];
  if(best&&crosses(best.price)){
    const bp=BigInt(best.price);
    const far=(side?bp-limit:limit-bp)*100n>=bp*5n;
    warnings.push(['Book at review',kind===3?'Crosses the displayed book. Post only may be cancelled.':
      'Crosses the displayed book. Immediate fills pay the taker fee.']);
    if(far)warnings.push(['Price warning','Limit is at least 5% through the best '+(side?'bid':'ask')+
      ' of '+display(bp,8)+' ckUSDC. Check the price and quantity.']);
    if(kind!==3&&current.book.orders.some(r=>r.status===1&&r.side!==side&&crosses(r.price)))
      warnings.push(['Self-trade prevention','Your opposing resting orders may be cancelled. You cannot trade with yourself.']);
  }
  return warnings;
}
$('order').onsubmit=e=>{
  e.preventDefault();
  try{
    const a=rows()[market],q=preview(),source=rows()[side?market:0];
    const hold=side?q.n:q.hold;
    if(hold>BigInt(source.free)) throw Error('Insufficient free '+source.symbol+'. Deposit funds or reduce the order.');
    const duration=BigInt($('duration').value),kind=Number($('kind').value);
    const deadline=duration?String(clock()+duration*1_000_000_000n):'0';
    const item={type:'order',user,key:key(),token:market,amount:String(q.n),price:String(q.price),side,kind,deadline};
    const warnings=orderWarnings(side,kind,q.price);
    describe(item,(side?'Sell ':'Buy ')+qty(q.n,a)+'?',
      ['The unfilled quantity remains reserved until cancellation or expiry.',
       'Accept any fill at the limit or better and cancel the remainder.',
       'Fill the entire order immediately or cancel it.',
       'Cancel if this order would trade at entry. Otherwise it rests on the book.'][kind],
      [['Execution',kinds[kind]],['Limit price',display(q.price,8)+' ckUSDC'],
        ...warnings,['Funds required',qty(hold,source)],['Free after reservation',qty(BigInt(source.free)-hold,source)],['Gross at limit',qty(q.gross,rows()[0])],
        ['Fee per fill','Maker 0.05% · Taker 0.10%'],
        ['Taker fee at limit for one full fill',qty(q.taker,rows()[0])],
        ['Expiry',duration?date(deadline):[1,2].includes(kind)?'Immediate':'Until cancelled']],
      side?'Place sell':'Place buy');
  }catch(e){feedback(e.message,true);}
};
$('swap').onsubmit=e=>{
  e.preventDefault();
  try{
    const target=Number($('target').value),sell=rows()[market],buy=rows()[target];
    const from=atoms($('sellAmount').value,sell.decimals),to=atoms($('buyAmount').value,buy.decimals);
    if(from>BigInt(sell.free))throw Error('Insufficient free '+sell.symbol+'.');
    const floor=atoms($('floor').value,8),ceiling=atoms($('ceiling').value,8);
    const sale=pricing(from,floor,sell.decimals),purchase=pricing(to,ceiling,buy.decimals);
    const deadline=String(clock()+120_000_000_000n);
    const item={type:'swap',user,key:key(),token:market,amount:String(from),price:String(floor),
      target,buyKey:key(),buyAmount:String(to),buyPrice:String(ceiling),deadline};
    const {leftover}=swapBudget(sale,purchase);
    describe(item,'Swap '+sell.symbol+' for '+buy.symbol+'?',
      'One fill-or-kill instruction. Both quantities must fill within your limits. The sale must cover both taker fees and the purchase. You keep any excess in ckUSDC.',
      [['Sell exactly',qty(from,sell)],['Minimum unit price',display(floor,8)+' ckUSDC'],
       ['Buy exactly',qty(to,buy)],['Maximum unit price',display(ceiling,8)+' ckUSDC'],
       ['Taker fees','0.10% per fill on each leg'],
       ['Fees for a single fill per leg at the limits',qty(sale.taker+purchase.taker,rows()[0])],
       ['Remaining '+sell.symbol+' if filled',qty(BigInt(sell.free)-from,sell)],
       ['At limits, one fill per leg',leftover<0n?'Short by '+qty(-leftover,rows()[0])+'. Better prices are needed.':
         'Estimated surplus '+qty(leftover,rows()[0])],
       ['Existing ckUSDC at risk','0 ckUSDC'],['Expiry',date(deadline)],['Buy request key',item.buyKey]],'Submit swap');
  }catch(e){feedback(e.message,true);}
};
$('maximum').onclick=()=>{
  if(!current||busy||stale||loading||depositing||$('maximum').disabled)return;
  const a=rows()[token],n=withdrawable(a);
  $('amount').value=n?display(n,a.decimals):'';
  estimate();$('amount').focus();
};
$('transfer').onsubmit=e=>{
  e.preventDefault();
  if($('reviewTransfer').disabled)return;
  try{
    if(current.balance===null)throw Error('Refresh the ledger wallet before a new payment.');
    const a=rows()[token],n=atoms($('amount').value,a.decimals),fee=BigInt(a.fee);
    if(n>(depositing?1n:48n)*10n**25n)throw Error('Amount exceeds the exchange limit.');
    const total=n+(depositing&&!isPush()?fee*2n:fee);
    if(total>BigInt(depositing?current.balance:a.free)) throw Error('Amount plus fees exceeds your available '+a.symbol+'.');
    const expires=String(clock()+600_000_000_000n);
    const item={type:isPush()?'push':depositing?'deposit':'withdraw',user,key:key(),token,amount:String(n),expires};
    const terms=[['Receive',qty(n,a)],['Total debit',qty(total,a)],['Transfer fee',qty(fee,a)]];
    const stage=recall();
    if(stage){
      if(depositing||!canExit(stage)||item.key===stage.key||item.key===stage.oldKey)
        throw Error('Check the pending request before continuing.');
      exitReviews.set(item,stage);
      terms.push(['Pending staged replacement',stage.key],
        ['Available funds','Only your free balance can pay this withdrawal. The replacement remains unconfirmed.']);
    }
    terms.push([depositing?'Remaining ledger balance':'Remaining exchange balance',
      qty(BigInt(depositing?current.balance:a.free)-total,a)]);
    if(depositing&&!isPush())terms.push(['Approval fee',qty(fee,a)],['Allowance',qty(n+fee,a)],
      ['Spender subaccount','0x'+BigInt(item.key).toString(16).padStart(64,'0')]);
    terms.push(['From',depositing?user+' · own default ledger account':'Exchange reserve'],['To',depositing?'Exchange default account':user+' · own default ledger account'],
      ['Dispatch by',date(expires)],['Ledger',current.ledgers[token]]);
    describe(item,(depositing?'Deposit ':'Withdraw ')+qty(n,a)+'?',
      isPush()?'Reserve a receipt, then send once using ICRC-1. The transfer is final, even if credit is delayed. Never send manually to the exchange.':
      depositing?'Approve the exchange for this transfer only, then pull the funds. A failed pull can still cost the approval fee and leave an allowance until expiry.':
      'Only your own local ledger account can receive this transfer. Once dispatched it cannot be cancelled.',
      terms,isPush()?'Send and verify':depositing?'Approve and deposit':'Withdraw funds');
  }catch(e){feedback(e.message,true);}
};
async function done(item) {
  if(boundReplacement(item)||item.type==='stageReplace'){
    await finishReplacement(localKey,item,current);
  }else if(item.type==='order'||item.type==='closeUnusedOrder'){
    await finishOrder(localKey,item,current);
  }else if(independent(item)&&item.generation){
    await acknowledgeCancel(localKey,item);
    if(checkedCancel===item.generation)checkedCancel=undefined;
  }else{
    if(scan?.key===item.key)scan=undefined;
    await acknowledge(localKey,user,item.key,item.type==='stageCancel'?item.generation:undefined);
  }
  recovery();controls();
}
function transferResult(tx) {
  const name=tx.kind===2?'Withdrawal':'Deposit';
  if(tx.status===4) return name+' confirmed · '+qty(tx.amount,rows()[tx.asset])+' · Ledger block '+tx.block;
  if(tx.status===7) return tx.kind===2?
    'Payout proven absent. '+qty(BigInt(tx.amount)+BigInt(tx.fee),rows()[tx.asset])+' including the fee is spendable again.':
    'Pull proven absent. No deposit was credited. An approval fee may still have been charged.';
  if(tx.status===6)return 'Transfer cancelled before dispatch. Any existing approval remains active until expiry.';
  if(tx.status===5)return 'Transfer refused. A deposit approval may still be active until expiry.';
  return name+' · '+requests[tx.status]+'. Check the original receipt before taking another action.';
}
function noteProgress(k,progress) {
  if(progress && (!recall()||recall().key===k))scan={key:k,user,next:progress.next,tip:progress.tip};
}
$('lookup').onsubmit=e=>{
  e.preventDefault();
  const k=$('requestKey').value.trim();
  if(!/^[1-9]\d{0,19}$/.test(k)||BigInt(k)>=1n<<64n){
    feedback('Enter a nonzero request key within the unsigned 64-bit range.',true);return;
  }
  inspectTransfer(k);
};
async function inspectTransfer(k) {
  if(busy||loading)return;
  const pending=recall();
  if(poolAction(pending)&&pending.key===k){
    feedback('Use Check status to verify the pending pool request.',true);return;
  }
  if(['order','closeUnusedOrder'].includes(pending?.type)&&pending.key===k){
    feedback('Use Check status to verify the pending order.',true);return;
  }
  if(['stage','stageCancel','stageReplace'].includes(pending?.type)&&pending.key===k){
    feedback('Use Check status to verify the pending staged order.',true);return;
  }
  if(pending?.type==='partial'&&pending.key===k){
    feedback('Use Check status to verify both legs of the pending partial swap.',true);return;
  }
  busy=true;controls();
  try{
    const exit=readExit(current);
    const request={type:'status',key:k,user};
    const result=await post(request);
    await refresh(false);
    if(exit?.item.key===k)return await showExit(exit,request,result);
    const tx=current.history.find(t=>t.key===k)||result.tx;
    const focus=recall();
    // Switch only between durable unfinished transfers. Never replace an
    // unacknowledged submission with a different browser request.
    if(tx.status>0&&tx.status<4&&!tx.refusedByWallet&&focus&&focus.key!==k&&
       current.history.some(t=>t.key===focus.key&&t.status>0&&t.status<4)) {
      remember({type:tx.kind===2?'withdraw':tx.kind===3?'push':'deposit',key:k,user});
      scan=undefined;
    }
    noteProgress(k,result.progress);
    if(tx.kind===1&&[5,6,7].includes(tx.status))showAllowance(tx);
    if(result.entry?.result?.definite||tx.refusedByWallet) {
      await done({key:k});feedback(fail(11),true);
    } else if(tx.kind===3&&tx.status===1) {
      if(!recall()||recall().key===k)remember({type:'push',key:k,user,block:result.entry?.block});
      feedback(result.entry?.block?'Check the original ledger block for credit. Never send funds again.':
        'Direct deposit unresolved. Verify the block index from your ledger history. Do not send funds again.',true);
    } else if(tx.status) {
      if(tx.status>=4) await done({key:k});
      else if(!recall())remember({type:tx.kind===2?'withdraw':'deposit',key:k,user});
      feedback(transferResult(tx),![4,7].includes(tx.status));
    } else {
      const confirmed=result.entry?.result?.code;
      if(confirmed) {
        await done({key:k});feedback(fail(confirmed),true);
      } else feedback('No matching receipt yet. Absence does not prove a failed submission.',true);
    }
  }catch(e){feedback(e.message,true);}
  finally{busy=false;recovery();controls();}
}
async function showExit(record,request,result){
  const {tx,refusal}=exitEvidence(record,request,result,current);
  if(refusal||tx.status>=4){
    await finishExit(localKey,record,current);
    if(scan?.key===request.key)scan=undefined;
    if(tx?.status===4){$('amount').value='';estimate();}
  }else noteProgress(request.key,result.progress);
  if(refusal)feedback('Withdrawal refused. '+fail(refusal),true);
  else feedback(transferResult(tx),![4,7].includes(tx.status));
}
function orderResult({order:row,fills},item){
  if(item.type==='swap'){
    return row.status===5?'Swap cancelled. Neither leg filled.':
      'Swap filled · Sold '+qty(row.filled,rows()[item.token])+' · Bought '+qty(item.buyAmount,rows()[item.target])+'.';
  }
  const prices=new Set(fills.map(f=>f.price));
  const execution=prices.size===1?' at '+value(fills[0].price,8)+' ckUSDC':
    prices.size>1?' across '+prices.size+' prices (see Account activity)':
    BigInt(row.filled)>0n?' (see Account activity for execution prices)':'';
  const cancelled=row.status===3?' · '+qty(row.remaining,rows()[market])+' cancelled':'';
  return 'Order #'+row.id+' · '+states[row.status]+' · '+qty(row.filled,rows()[market])+' filled'+
    execution+cancelled+' · '+qty(row.fee,rows()[0])+' in fees.';
}
async function showStageReplacement(item,request,result){
  const outcome=assessStageReplacement(request,result,current);
  if(outcome.kind==='pending')return feedback(outcome.message,true);
  const parked=outcome.kind==='parked',refused=outcome.kind==='rejected';
  // Show the actual successor, including a release since the original
  // reply. A failed park leaves only the original cancellation.
  const receipt=parked?result.successor:item.waiting&&!refused?result.parent:null;
  const detail=receipt&&stageOutcome({code:0,receipt},{type:'stageStatus',key:receipt.key},rows(),date,fail);
  if(current.unknownMaker?.type==='stageReplace'&&current.unknownMaker.key===item.key)delete current.unknownMaker;
  await done(item);
  staging.committed(item);
  if(detail)staging.result(detail,receipt.key);
  else if(item.waiting||staging.selectedParent()?.key===item.oldKey)
    staging.result({message:outcome.message,pairs:[]},item.oldKey);
  feedback(outcome.message+' Original key '+item.oldKey+' · New key '+item.key,!parked||!!detail?.issue);
}
async function checkedStageReplacement(item){
  if(!stageReplacementEnabled||!boundStageReplacement(item,current))
    throw Error('Check this staged replacement on the original exchange and account.');
  const request={...item,type:'stageReplaceStatus'};
  const result=await post(request);
  await refresh(false);
  return showStageReplacement(item,request,result);
}
async function checkedReplacement(item,ack){
  replacementTerms(item,current);
  if(!replacementEnabled)throw Error('Check this replacement on the original exchange.');
  const found=await post({...item,type:'replacementStatus'});
  const result=replacementResponse(item,current,found,ack);
  return makerResult(item,result,found);
}
async function makerResult(item,result,found){
  if(boundReplacement(item)&&!found){
    // Local admission can fail before the bridge can allocate a record.
    const rejected=[7,9].includes(result?.code)&&Object.keys(result).length===1;
    if(!rejected)return checkedReplacement(item,result);
  }
  if(!Number.isInteger(result?.code)||result.code===16)
    throw Error('Outcome unconfirmed. Keep checking the original request. Do not send it again.');
  if(item.type==='replace'&&result.placed){
    const receipt=await resolveOrder(current,item,found?async()=>found:post);
    if(!receipt.order)throw Error('Awaiting the replacement receipt. Check status again.');
    if(boundReplacement(item)&&(receipt.order.id!==found.order.id||receipt.order.side!==item.side))
      throw Error('Replacement changed. Check the original request again.');
    const message=orderResult(receipt,item);
    if(current.unknownMaker?.key===item.key)delete current.unknownMaker;
    await done(item);feedback('Original cancelled. '+message,receipt.order.status===5);
  }else if(result.code){
    if(item.type==='replace'&&current.unknownMaker?.key===item.key)delete current.unknownMaker;
    await done(item);
    if(item.type==='replace'&&result.cancelled)
      feedback('Original cancelled. Replacement failed. '+fail(result.code),true);
    else if(item.type==='replace'&&[22,23].includes(result.code))
      feedback('Replacement refused before cancellation. '+fail(result.code),true);
    else if(item.type==='cancelAfter'&&result.code===10)
      feedback('Timer changed since review. Check the current cutoff before trying again.',true);
    else feedback(fail(result.code),true);
  }else if(item.type==='cancelOrders'&&Number.isInteger(result.count)){
    await done(item);$('scopeMarket').value='one';
    feedback('Resting orders cancelled · '+result.count+' through order #'+item.through+'.');
  }else if(item.type==='cancelAfter'){
    await done(item);
    feedback('Timer change confirmed. See My orders for the latest cutoff.');
  }else throw Error('Incomplete receipt. Check the original request again.');
}
async function showQuoted(type,result,item,checked=false) {
  if(checked&&item.type==='stage'&&stageReplacementEnabled&&result.receipt){
    if(typeof result.replacement!=='boolean')throw Error('Staged order source unavailable. Check status again.');
    if(result.replacement)result={code:10,receipt:null};
  }
  const {view,read}=quoted[type];
  if(item.type==='cancelReleased'&&(item.user!==user||item.exchange!==current.exchange||item.principal!==current.principal))
    throw Error('Account or installation changed. Check the original cancellation.');
  const outcome=read(result,item,rows(),date,fail);
  // A fresh lookup can show a live order after a lost cancellation. The
  // customer may review another cancellation without replaying the old one.
  if(checked&&item.type==='stageCancel'&&outcome.r&&!outcome.final){
    outcome.message+=' Review a fresh cancellation if needed.';
    outcome.final=true;
  }
  if(checked&&item.type==='cancelReleased'&&outcome.r&&!outcome.final){
    // Keep the warning until closure. Only this tab checked the linked
    // ticket and can review another cancellation for this generation.
    checkedCancel=item.generation;
    outcome.message+=' Review a fresh cancellation by order ID if needed.';
  }
  if(outcome.final&&(item.type===type||type==='stage'&&['stageCancel','cancelReleased'].includes(item.type))){
    await done(item);
    if(type==='stage')staging.committed(item);
    else if(result.receipt&&(item.asset??item.source)===market)view.amountsClear();
  }
  view.result(outcome,item.key);
  feedback(outcome.message,outcome.issue);
}
async function inspectQuoted(type,id) {
  if(!user||busy||loading)return;
  const request={type:type+'Status',user,key:id};
  const pending=recall();
  const marker=type==='stage'&&cancelMarkers()?.find(x=>x.key===id&&x.type==='cancelReleased');
  const expected=marker||(pending?.key===id&&(pending.type===type||type==='stage'&&pending.type==='stageCancel')?pending:request);
  busy=true;controls();
  try{
    const result=await post(request);
    await refresh(false);
    await showQuoted(type,result,expected,true);
  }catch(error){
    quoted[type].view.result({issue:true,message:error.message,pairs:[]},id);
    feedback(error.message,true);
  }finally{busy=false;recovery();controls();}
}
// A read with no receipt proves nothing. Only a separate, explicit review
// can authorize closing the key against delayed order submissions.
function offerClosure(item){
  orderBinding(localKey,item,current);
  missingOrder=item;
  $('reviewCloseOrder').hidden=false;
  feedback('No order receipt yet. Do not send a new order. You can review closing this unused key.',true);
}
$('reviewCloseOrder').onclick=()=>{
  if(missingOrder&&!busy&&!loading&&!stale)return recoverOrder(missingOrder,true);
};
async function showRecovery(reply,request,item,minimum='0'){
  const r=recoveryResult(reply,request);
  if(r.code)throw Error(fail(r.code));
  if(!r.state)return false;
  if(BigInt(r.revision)<BigInt(minimum))throw Error('Older recovery receipt. Check status again.');
  await refresh(false);
  const {order,exchange,principal}=orderBinding(localKey,item,current);
  if(exchange!==request.exchange||principal!==request.principal)throw Error('Account changed. Check the original order.');
  if(r.state===1){
    if(current.book.orders.some(o=>o.key===order.key))throw Error('Conflicting order receipt. Check status again.');
    await done(item);
    feedback('Unused order key closed · '+order.key+' · Revision '+r.revision+'. No funds moved.');
  }else{
    // The order won. Fills can continue while we read, and a cancellation
    // still requires its own separate review in My orders.
    const receipt=await resolveOrder(current,order,post);
    winnerTicket(r.order,receipt.order,order);
    const message=orderResult(receipt,order);
    await done(item);
    feedback('Order already accepted. '+message+' Closing the key did not cancel it.');
  }
  return true;
}
async function recoverOrder(item,review=false){
  if(!supportsRecovery)return feedback('Order recovery unavailable. Check this key on the original exchange.',true);
  busy=true;recovery();controls();
  let prompt;
  try{
    const asset=item.order?.token??item.token;
    if(market!==asset&&[1,2,3,4].includes(asset)){
      market=asset;syncMarket(asset);clearOrder();
    }
    if(!review)await refresh(false);
    const request=orderBinding(localKey,item,current);
    const reply=await post(request);
    if(await showRecovery(reply,request,item))return;
    if(!review)return offerClosure(item);
    const {order,principal,exchange,user}=orderBinding(localKey,item,current);
    if(deferredMarket||market!==order.token||principal!==request.principal||exchange!==request.exchange)
      throw Error('Account or market changed. Check the original request again.');
    const base=rows()[market],cash=rows()[0],amount=BigInt(order.amount);
    const quote=pricing(amount,BigInt(order.price),base.decimals);
    const marker={type:'closeUnusedOrder',key:order.key,user,principal,exchange,order,generation:crypto.randomUUID()};
    prompt=[{...marker,previous:item,checkedRevision:reply.receipt.revision},'Close unused order key?',
      'Never close a key used as a wallet payment memo. You could lose access to an unclaimed direct deposit. Closing an unused key permanently prevents this order from arriving later. An accepted order stays unchanged and may still trade. To cancel it, review it in My orders.',
      [['Market',base.symbol+' / '+cash.symbol],['Original order',(order.side?'Sell':'Buy')+' · '+kinds[order.kind]],
       ['Quantity',qty(amount,base)],['Limit price',display(order.price,8)+' ckUSDC'],
       ['Expiry',order.deadline!=='0'?date(order.deadline):[1,2].includes(order.kind)?'Immediate':'Until cancelled'],
       ...(order.deadline==='0'?[]:[['Deadline in IC nanoseconds',order.deadline]]),
       ['Original reservation',order.side?qty(amount,base):qty(quote.hold,cash)],['Ledger fee','None']],
      'Close unused key'];
  }catch(e){feedback(e.message,true);}
  finally{busy=false;controls();}
  if(prompt)describe(...prompt);
}
async function confirmClosure({previous,checkedRevision,...marker}){
  const valid=()=>supportsRecovery&&reviewEpoch===requestNumber&&performance.now()-reviewAt<90_000&&
    !stale&&!deferredMarket&&market===marker.order.token&&user===marker.user;
  $('review').close();
  if(!valid())return feedback('Review expired. Check status again.',true);
  busy=true;controls();
  let sent=false;
  try{
    if(!await claimClosure(localKey,previous,marker,current,valid)||!valid())
      throw Error('Review changed. Check status again.');
    const request={...orderBinding(localKey,marker,current),type:'closeUnusedOrder',confirm:true};
    recovery();
    sent=true;
    await showRecovery(await post(request),request,marker,checkedRevision);
  }catch(e){
    feedback(sent?'Closure unconfirmed. Check status with the original key. '+e.message:
      'Nothing was sent. Check the original order. '+e.message,true);
  }finally{busy=false;recovery();controls();}
}
async function poolFlow(item,step,grant){
  const writing=step==='write',closing=step==='submit',reviewing=step==='review';
  if(writing||closing)$('review').close();
  if(!supportsPoolClosure&&(closing||reviewing))return feedback('Pool closure unavailable. Check status.',true);
  let prompt,missing=false,sent=false;
  const valid=()=>!stale&&!deferredMarket&&reviewEpoch===requestNumber&&
    performance.now()-reviewAt<90_000&&(closing?market===item.token&&user===item.user:pools.valid(item));
  busy=true;controls();
  try{
    pools.check(item);
    if(closing){
      item=await claimPoolClosure(localKey,item,grant,current,valid);
      if(!item||!valid())throw Error('Pool review changed. Nothing was sent. Check status again.');
      recovery();
    }else if(writing){
      if(!valid()||!await claim(localKey,item,valid,current)){
        feedback('Pool review changed or another request is pending. Nothing was sent. Refresh before continuing.',true);
        return;
      }
      if(!valid()){
        // The lock was granted, but the desk changed before dispatch.
        // Only this exact, provably unsent review may be released here.
        await finishPool(localKey,item,current,()=>true);
        feedback('Pool review changed. Nothing was sent. Refresh to start again.',true);
        return;
      }
      recovery();
    }
    poolBinding(localKey,item,current);
    pools.check(item);
    const {user,principal,exchange,key}=item;
    const request=writing?item:closing||reviewing?poolClosureRequest(item,closing):
      {type:'poolReceipt',user,principal,exchange,key};
    sent=true;
    const reply=await post(request);
    const r=poolResponse(reply,item,!writing,supportsPoolClosure?step:'');
    pools.check(item);
    poolBinding(localKey,item,current);
    if(!r.code&&!r.op){
      if(reviewing)prompt=reply.closureGeneration;
      else missing=true;
      return;
    }
    await refresh(false);
    await pools.reconcile(item,r);
    await finishPool(localKey,item,current,()=>{
      pools.check(item);
      return !stale;
    });
    pools.show(r);
  }catch(error){
    feedback((closing&&sent?'Pool key closure unconfirmed. ':'')+
      error.message+(writing||closing?' Check status before sending another instruction.':''),true);
  }finally{
    busy=false;recovery();controls();
    if(!loading&&!stale&&(prompt||missing)){
      try{
        pools.check(item);
        poolBinding(localKey,item,current);
        if(prompt)pools.reviewClosure(item,prompt);
        else{
          missingPool=item;
          $('reviewClosePool').hidden=false;
          feedback('No pool receipt yet. Do not send the request again. You can review closing this unused key.',true);
        }
      }catch(error){feedback(error.message,true);}
    }
  }
}
$('reviewClosePool').onclick=()=>{
  if(missingPool&&!busy&&!loading&&!stale)return poolFlow(missingPool,'review');
};
$('check').onclick=()=>checkIntent(recall());
async function checkIntent(item){
  if(!item||busy||loading)return;
  if(poolAction(item))return poolFlow(item,'check');
  if(item.type==='closeUnusedOrder')return recoverOrder(item);
  if(['stage','stageCancel','cancelReleased'].includes(item.type))return inspectQuoted('stage',item.key);
  if(item.type==='direct'||item.type==='partial')return inspectQuoted(item.type,item.key);
  if(!makerAction(item)&&!['order','swap','cancel','stageReplace'].includes(item.type)) return inspectTransfer(item.key);
  busy=true;controls();
  try {
    if(item.type==='stageReplace')return await checkedStageReplacement(item);
    if(item.type!=='cancelOrders'&&item.token&&market!==item.token) {market=item.token;syncMarket(market);clearOrder();}
    await refresh(false);
    if(boundReplacement(item))return await checkedReplacement(item);
    if(makerAction(item)){
      const request={type:'status',key:item.key,user};
      if(item.type==='replace')request.market=item.token;
      const found=await post(request);
      const {entry}=found;
      if(JSON.stringify(entry?.item)!==JSON.stringify(item))throw Error('No matching receipt yet. Do not send again.');
      return await makerResult(item,entry.result,found);
    }
    if(item.type==='order')orderBinding(localKey,item,current);
    const receipt=await resolveOrder(current,item,post);
    const {order:row,entry}=receipt;
    if(row){
      if(item.type==='order'){
        checkedTicket(row,item);
        // A book row alone does not distinguish an ordinary placement
        // from a released stage or the child of a replacement. Resolve
        // that provenance before clearing a lost placement response.
        if(supportsRecovery){
          const request=orderBinding(localKey,item,current);
          const reply=await post(request);
          const result=recoveryResult(reply,request);
          if(result.state!==2)throw Error('Order identity unconfirmed. Check the original order again.');
          winnerTicket(row,result.order,item);
          if(row.status!==result.order.status||row.filled!==result.order.filled||row.held!==result.order.held)
            return await showRecovery(reply,request,item);
        }
      }
      const message=orderResult(receipt,item);
      const waiting=item.type==='cancel'&&(row.status===1||row.status===4&&BigInt(row.held)>0n);
      if(waiting)checkedCancel=item.generation;
      else await done(item);
      feedback(message+(waiting?' Cancellation unconfirmed. Review a new cancellation in My orders if needed.':''),waiting||row.status===5);
    } else {
      if(entry?.result?.code&&entry.result.code!==16&&JSON.stringify(entry.item)===JSON.stringify(item)) {
        await done(item);feedback(fail(entry.result.code),true);
      }else if(item.type==='order'&&supportsRecovery){
        if(entry&&JSON.stringify(entry.item)!==JSON.stringify(item))throw Error('Request key conflict. Check the original order.');
        offerClosure(item);
      }else feedback('No order receipt yet. Do not send a new order.',true);
    }
  }catch(e){feedback(e.message,true);}
  finally{busy=false;controls();}
};
$('abort').onclick=()=>{
  const item=recall();
  if(item)describe({type:'cancelTransfer',key:item.key,user},'Cancel this transfer?',
    'This only cancels an unsent instruction. An existing allowance may stay active until expiry.',[],'Cancel transfer');
};
let allowanceTicket, grant;
function resetAllowance(){
  allowanceTicket=grant=null;
  $('allowances').hidden=true;$('revokeAllowance').hidden=true;set('allowanceInfo','');
}
function showAllowance(tx) {
  resetAllowance();
  allowanceTicket=tx;
  set('allowanceInfo','Check the wallet approval for deposit '+tx.key+'. Checking is free.');
  $('allowances').hidden=false;
}
$('checkAllowance').onclick=async()=>{
  if(!allowanceTicket||busy||stale||loading)return;
  const tx=allowanceTicket;
  busy=true;controls();showAllowance(tx);
  try{
    const reply=await post({type:'allowance',user,key:tx.key});
    if(reply.code)throw Error(fail(reply.code));
    const remaining=BigInt(reply.allowance);
    const exact=remaining===BigInt(tx.amount)+BigInt(tx.fee)&&tx.expires===reply.expires&&clock()<BigInt(tx.expires);
    set('allowanceInfo','Remaining allowance · '+qty(remaining,rows()[tx.asset])+' · '+tx.key+
      (remaining===0n?'':exact?' · Expires '+date(tx.expires):' · Grant differs from the original terms. Review in your wallet.'));
    if(exact&&!recall()){grant=reply.allowance;$('revokeAllowance').hidden=false;}
  }catch(error){set('allowanceInfo','Allowance unavailable. '+error.message);}
  finally{busy=false;controls();}
};
$('revokeAllowance').onclick=()=>{
  const tx=allowanceTicket;
  if(!tx||!grant||recall())return;
  const a=rows()[tx.asset];
  describe({type:'revokeAllowance',user,key:tx.key,expected:grant},'Revoke this allowance?',
    'Set this deposit approval to zero. This costs one new ledger fee. You may instead wait for expiry.',
    [['Remaining approval',qty(grant,a)],['Ledger fee',qty(tx.fee,a)],['Ledger',current.ledgers[tx.asset]],
      ['Spender subaccount','0x'+BigInt(tx.key).toString(16).padStart(64,'0')],['Expiry',date(tx.expires)]],
    'Pay fee and revoke');
};
$('retryTransfer').onclick=()=>{
  const tx=current?.history.find(t=>t.key===recall()?.key);
  if(!canRetry(tx))return;
  const a=rows()[tx.asset];
  describe({type:'retryTransfer',key:tx.key,user},'Retry this transfer once?',
    'The ledger may have paid already. Reuse the original dated instruction exactly once. No new approval or transfer key.',
    [[tx.kind===2?'Withdrawal':'Deposit',qty(tx.amount,a)],['Original transfer fee',qty(tx.fee,a)],
     ['Destination',tx.kind===2?'Your default ledger account':'Exchange reserve'],
     ['Ledger',current.ledgers[tx.asset]],['Created',date(tx.created)],['Expires',date(tx.expires)]],
    'Retry once');
};
$('recover').onclick=()=>{
  const item=recall();
  const tx=current?.history.find(t=>t.key===item?.key);
  if(!canScan(tx)||BigInt(current.wallet.now)<=scanCutoff(tx))return;
  const explanation=tx.kind===2?
    'A matching block confirms the payout. Only a complete absence proof releases the amount and fee.':
    'A matching block credits the deposit. A complete absence proof closes the request without credit.';
  describe({type:'recover',key:tx.key,user},'Check one page of ledger history?',
    'This only checks existing ledger blocks. No transfer or approval will be sent. '+explanation,
    [[tx.kind===2?'Withdrawal':'Deposit',qty(tx.amount,rows()[tx.asset])],
      ['Original transfer fee',qty(tx.fee,rows()[tx.asset])],['Ledger',current.ledgers[tx.asset]]],
    'Check one page');
};
$('reconcile').onclick=()=>{
  const item=recall();
  const t=current?.history.find(row=>row.key===item?.key);
  if(!t)return;
  describe({type:'reconcile',key:item.key,user},'Verify against ledger history',
    'Enter the completed transfer block index from this ledger. This checks an existing transfer without sending it again.',
    [['Original amount',qty(t.amount,rows()[t.asset])],['Ledger',current.ledgers[t.asset]],['Created',date(t.created)]],'Verify');
  $('block').readOnly=!!item?.block;
  $('block').setCustomValidity('');
  if(item?.block)$('block').value=item.block;
};
$('back').onclick=()=>$('review').close();
// A close event is queued. A keyboard user can reopen the same dialog
// with a new review before that event arrives.
$('review').onclose=()=>{if(!$('review').open)intent=null;};
$('confirm').onclick=async()=>{
  if (!$('review').open||!intent||busy||loading||stale||intent.user!==user)return;
  const item=intent;
  if(item.type==='closeUnusedOrder')return confirmClosure(item);
  if(item.type==='closeUnusedPoolKey')return poolFlow(item.previous,'submit',item.closureGeneration);
  if(poolAction(item))return poolFlow(item,'write');
  // Staging uses a fresh IC time from review. A cancellation may still
  // recover a safety refund after the original execution deadline.
  const cutoff=item.type==='stageCancel'?0n:BigInt(item.expires||item.deadline||0);
  const timely=()=>item.type==='stageReplace'?stageReplace.valid(item)&&!deferredMarket:
    item.type==='replace'?maker.validReplacement(item)&&!deferredMarket:
    item.type==='stage'||item.type==='cancelReleased'?staging.valid(item):!cutoff||clock()<cutoff;
  if(reviewEpoch!==requestNumber||performance.now()-reviewAt>=90_000||!timely()) {
    $('review').close();feedback('Review expired. Check balances before starting another request.',true);return;
  }
  if(['deposit','withdraw','push'].includes(item.type) && (item.token!==token || current.balance===null)) {
    $('review').close();feedback('Wallet changed. Refresh and review the transfer again.',true);return;
  }
  const original=recall();
  const approval=exitReviews.get(item);
  if(approval&&(!canExit(original)||depositing||JSON.stringify(approval)!==JSON.stringify(original))){
    $('review').close();feedback('Pending request changed. Review the withdrawal again.',true);return;
  }
  if(['stage','stageCancel','stageReplace'].includes(item.type)&&(original||item.type!=='stageCancel'&&item.asset!==market)){
    $('review').close();feedback('Account or market changed. Check pending requests first.',true);return;
  }
  if((item.type==='direct'||item.type==='partial')&&(original||(item.asset??item.source)!==market)){
    $('review').close();feedback('Account or market changed. Check pending requests first.',true);return;
  }
  if(original&&original.key!==item.key&&!independent(item)&&!approval){
    $('review').close();recovery();controls();
    feedback('Check the pending request before continuing.',true);return;
  }
  if(makerAction(item)&&(original||item.token&&item.token!==market)){
    $('review').close();feedback('Account or market changed. Check pending requests first.',true);return;
  }
  if(item.type==='retryTransfer'&&!canRetry(current.history.find(t=>t.key===item.key))){
    $('review').close();feedback('Retry window closed. Check the original receipt.',true);return;
  }
  const linked=followsTransfer(item);
  if(linked&&original?.key!==item.key)return;
  const body=item.type==='cancelReleased'?{type:item.type,user,key:item.key,orderId:item.orderId}:{...item};
  if(item.type==='stageCancel'){
    // The full terms stay in the local recovery record. Only the owner
    // and original key are sent in the cancellation request.
    for(const k of ['asset','side','amount','price','epoch','deadline','policy','generation','stall','effective'])delete body[k];
  }
  if(item.type==='cancel'){
    delete body.token;
    delete body.generation;
    delete body.previous;
  }
  if(item.type==='reconcile'){
    $('block').value=$('block').value.trim();
    if(!/^(0|[1-9]\d{0,19})$/.test($('block').value)||BigInt($('block').value)>=1n<<64n){
      $('block').setCustomValidity('Enter an unsigned ledger block index.');$('block').reportValidity();return;
    }
    body.block=$('block').value;
  }
  busy=true;controls();$('review').close();
  try{
    if(approval||independent(item)||!original&&item.type!=='revokeAllowance'){
      let granted;
      try {
        const valid=()=>!stale&&reviewEpoch===requestNumber&&
          performance.now()-reviewAt<90_000&&timely();
        granted=approval?await claimExit(localKey,item,approval,current,valid):independent(item)?
          await claimCancel(localKey,item,valid,item.previous):await claim(localKey,item,valid,current);
        if(granted&&independent(item))checkedCancel=undefined;
      }catch {
        feedback('Cannot save a recovery record. Nothing was sent. Check browser storage.',true);
        return;
      }
      if(!granted){
        feedback('Review changed or another request is pending. Nothing was sent. Check status and refresh.',true);
        return;
      }
      if((item.type==='stageReplace'||item.type==='replace')&&!timely()){
        await done(item);
        feedback('Review expired or changed. Nothing was sent. Review the current terms again.',true);
        return;
      }
    }
    const exit=(approval||linked)&&readExit(current);
    if(linked&&(exit||exitChecks.has(item))&&exitChecks.get(item)!==JSON.stringify(exit))
      throw Error('Withdrawal evidence changed. Nothing was sent. Check status again.');
    if(approval&&(!exit||JSON.stringify(item)!==JSON.stringify(exit.item)||
       JSON.stringify(approval)!==JSON.stringify(exit.stage)))throw Error('Withdrawal approval changed. Check status again.');
    if(exit&&(!timely()||exit.item.key!==item.key||!approval&&JSON.stringify(exit.item)!==JSON.stringify(original))){
      if(approval)await finishExit(localKey,exit,current);
      throw Error('Withdrawal review changed. Nothing was sent. Check status again.');
    }
    recovery();
    feedback(item.type==='recover'?'Checking ledger history…':'Submitting one reviewed instruction…');
    const result=await post(body).catch(async error=>{
      if(exit)throw Error('Withdrawal unconfirmed. Keep both receipts and check status again.');
      if(error.invalid&&!boundReplacement(item)&&!['cancelReleased','stageReplace'].includes(item.type)&&(!original||item.type==='cancel'))await done(item);
      throw error;
    });
    if(item.type==='revokeAllowance'){
      await refresh(false);
      feedback(result.code===0?'Allowance revoked.':result.code===10?'Allowance changed. Check it again.':fail(result.code),!!result.code);
      return;
    }
    // An incomplete history page changes the canister's scan cursor only.
    // Read the book, balances and receipt list again on a final outcome.
    const partial=item.type==='recover'&&result.tx?.key===item.key&&canScan(result.tx);
    if(!partial||exit)await refresh(false);
    if(exit)return await showExit(exit,body,result);
    if(item.type==='stageReplace')return await showStageReplacement(item,item,result);
    if(['stage','stageCancel','cancelReleased'].includes(item.type))return await showQuoted('stage',result,item);
    if(item.type==='direct'||item.type==='partial')return await showQuoted(item.type,result,item);
    if(makerAction(item))return await makerResult(item,result);
    if(item.type==='recover') {
      const tx=partial?result.tx:current.history.find(t=>t.key===item.key)||result.tx;
      if(tx.key!==item.key)throw Error('Recovery receipt unavailable. Check status again.');
      if(tx.status===4||tx.status===7) {
        await done(item);feedback(transferResult(tx));return;
      }
      noteProgress(item.key,result.progress);
      const notice={
        0:'Recovery accepted. Check status for the final posting.',
        12:'The recovery window has not opened. Refresh after the time shown.',
        15:'This page was inconclusive. The transfer remains unresolved. Check status before continuing.',
        17:'Page checked. More ledger history remains to be verified.',
      };
      feedback(notice[result.code]||fail(result.code),result.code!==17&&result.code!==0);
      return;
    }
    if(result.tx?.status){
      const tx=result.tx;
      if(tx.kind===3&&tx.status===1) {
        remember({type:'push',key:item.key,user,block:result.block||original?.block});
        feedback(result.code===15 ? 'The exchange could not verify this block. Check the original ledger, index and amount. Do not send funds again.':
          'Awaiting credit. Check the original ledger block without sending again.',true);
        return;
      }
      if(tx.status>=4) {
        await done(item);
        if(tx.status===4)$('amount').value='';
        if(tx.kind===1&&[5,6,7].includes(tx.status))showAllowance(tx);
        estimate();
      }
      feedback((result.code&&tx.status<4?fail(result.code)+' ':'')+transferResult(tx),![4,7].includes(tx.status));
    } else if(result.code){
      await done(item);feedback(fail(result.code),true);
    }else if(['order','swap','cancel'].includes(item.type)) {
      const receipt=await resolveOrder(current,item,post);
      if(!receipt.order)throw Error('Awaiting order receipt. Check status before continuing.');
      if(item.type==='order')checkedTicket(receipt.order,item);
      const message=orderResult(receipt,item);
      await done(item);feedback(message,receipt.order.status===5);
      if(item.type==='order'){$('quantity').value='';estimate();}
      if(item.type==='swap')clearSwap();
    }else feedback('Awaiting exchange receipt. Check status before continuing.',true);
  }catch(e){
    if(item.type==='stageReplace')
      feedback('Staged replacement unconfirmed. Check status with the original request. Do not send it again.',true);
    else if(item.type==='cancelReleased')
      feedback(cancelWarning(item)+'. Check the original receipt before trying again.',true);
    else if(item.type==='cancel'&&!e.invalid)
      feedback('Cancellation unconfirmed. Check status to see whether the order is still open.',true);
    else if(item.type==='direct'&&!e.invalid)
      feedback('Direct swap unconfirmed. Check status with the original key before trying again.',true);
    else if(item.type==='partial'&&!e.invalid)
      feedback('Partial swap unconfirmed. Check status with the original sale key before trying again.',true);
    else if((item.type==='stage'||item.type==='stageCancel')&&!e.invalid)
      feedback((item.type==='stage'?'Staged order':'Staged cancellation')+' unconfirmed. Check status with the original key.',true);
    else if(item.type==='revokeAllowance'){resetAllowance();feedback('Check the allowance again before retrying. '+e.message,true);}
    else feedback(e.message,true);
  }
  finally{busy=false;recovery();controls();}
};
$('block').oninput=()=>$('block').setCustomValidity('');
$('export').onclick=async()=>{
  if(busy||loading||stale||!current)return;
  busy=true;controls();
  try{
    const data=await post({type:'history',user});
    if(data.principal!==current.principal||data.exchange!==current.exchange||
        data.markets.length!==4||data.assets.length!==5)throw Error('Incomplete or mismatched history. Refresh before exporting.');
    timeline(data,current);
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
    try{
      const link=document.createElement('a');
      link.href=url;
      link.download='multidex-'+user+'-'+data.as_of_ns+'.json';
      link.click();
      feedback('Private export prepared for '+user+'. Keep the downloaded file private.');
    }finally{setTimeout(()=>URL.revokeObjectURL(url),30_000);}
  }catch{feedback('No history was saved. The account changed or history is unavailable. Refresh and retry.',true);}
  finally{busy=false;controls();}
};
function clearSwap() {
  for(const name of ['sellAmount','floor','buyAmount','ceiling'])$(name).value='';
  void updateSwap();
}
document.querySelector('a[href="#swapPanel"]').onclick=()=>{$('swapDetail').open=true;};
function clearOrder() {
  $('price').value=$('quantity').value=$('publicPrice').value=$('publicQuantity').value='';
  set('publicEstimate','');
  maker.reset();clearSwap();direct.clear();partial.clear();staging.clear();stageReplace.clear();pools.clear();
}
function bindChoice(left,right,change) {
  for(const name of [left,right]) $(name).onclick=()=>{
    $(left).setAttribute('aria-pressed',String(name===left));
    $(right).setAttribute('aria-pressed',String(name===right));
    change(name===left);estimate();controls();
  };
}
bindChoice('buy','sell',buy=>{
  const next=buy?0:1;
  if(next!==side){$('quantity').value='';$('price').value='';}
  side=next;
});
bindChoice('deposit','withdraw',inbound=>{depositing=inbound;$('amount').value='';});
for(const id of ['quantity','price','amount','kind','method']) $(id).oninput=estimate;
function clearPrivate() {
  ++requestNumber;
  accountHistory.clear();marketPanel.clear();bookDepth.clear();
  current=null;stale=true;intent=null;scan=undefined;missingOrder=missingPool=undefined;
  if($('review').open)$('review').close();
  $('desk').hidden=$('sections').hidden=$('recovery').hidden=$('pauseBanner').hidden=true;
  $('maker').open=false;
  resetAllowance();
  for(const name of ['requestKey','amount','block'])$(name).value='';
  clearOrder();
  for(const id of ['cash','rows','positions','receipts','fills','terms','pending','scanInfo',
      'accounts','otherCancellations','heading','explain','available','estimate','charges','swapFunds','ledgerIssue',
      'trades','marketSummary','pauseBanner','priceGuard','accountNotice','confirm']) $(id).replaceChildren();
}
function chooseUser(next) {
  if(busy) {
    // An accepted send can finish later. End this document rather than
    // delivering an old callback into a different customer's UI.
    if(!next){document.body.hidden=true; location.reload();}
    return;
  }
  user=next;
  checkedCancel=undefined;
  $('user').value=user;
  localKey=user?'icrc-desk.'+session+'.'+user:undefined;
  $('public').hidden=true;
  clearPrivate();
  profile.change(session,user);
  status(user?'Loading '+user+'…':'Loading the public book…');
  void refresh();
}
function changeMarket(slot){
  if(slot===market)return;
  if(busy) {deferredMarket=slot;return;}
  if($('review').open)$('review').close();
  intent=null;
  market=slot;
  if(session)profile.visit(slot);
  $('public').hidden=$('desk').hidden=true;
  clearOrder();
  if(session)void refresh();
}
const syncMarket=navigation({selected:()=>market,change:changeMarket,identity:()=>user,
  signOut:()=>chooseUser('')});
mountGuide($('guide'));
$('refresh').onclick=()=>session?refresh(true,true):start();
$('user').onchange=()=>chooseUser($('user').value);
window.addEventListener('pagehide',()=>{document.body.hidden=true;});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
$('token').onchange=()=>{
  if(busy||loading)return;
  token=Number($('token').value);
  $('amount').value='';$('cash').replaceChildren();$('accounts').replaceChildren();refresh();
};
async function start(){
  $('refresh').disabled=$('user').disabled=$('market').disabled=true;
  try {
    const response=await fetch('/session');
    if(!response.ok)throw Error('Local session unavailable.');
    const {session:id,cancelReleased,orderRecovery,replacementReceipt,stageReplacement,priceGuard,pools:poolCapability,poolClosure}=await response.json();
    if(typeof id!=='string'||!id)throw Error('Missing local session.');
    session=id;
    handles=cancelReleased===true;
    supportsRecovery=orderRecovery===true;
    replacementEnabled=replacementReceipt===true;
    stageReplacementEnabled=stageReplacement===true;
    supportsGuard=priceGuard===true;
    supportsPools=poolCapability===true;
    supportsPoolClosure=supportsPools&&poolClosure===true;
    const saved=profile.change(session);
    // A bare public visit can resume a guest market. Login never redirects
    // an open ticket, and the default route is not itself a selection.
    if(!initialRoute&&saved&&marketIndex(location.hash)===1){
      market=marketIndex('#markets/'+saved);
      syncMarket(market);
    }else if(marketIndex(initialRoute)>0)profile.visit(market);
    await refresh();
  } catch {
    session=undefined;
    $('refresh').disabled=false;
    status('Exchange unavailable. Refresh to reconnect. No trading is available.',true);
  }
}
void start();
