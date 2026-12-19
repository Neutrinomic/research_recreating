import {atoms,display,pricing} from './amounts.mjs';
import {guardRead,guardReview} from './price-guard.mjs';

const $ = id => document.getElementById(id);
export const makerAction = item => ['cancelAfter','cancelOrders','replace'].includes(item.type);

export function timerSeconds(text) {
  if(!/^(0|[1-9]\d{0,9})$/.test(text.trim()))throw Error('Use whole seconds, from 5 to 86,400.');
  return Math.max(5,Math.min(86_400,Number(text)));
}

export function setupMaker({snapshot,supportsReplacement,guardEnabled,post,describe,feedback,clock,key,date,qty,orderWarnings}) {
  const original=$('original'),review=$('reviewReplace');
  let pin,checking,blocked=true;
  const draft=()=>JSON.stringify([original.value,$('newQuantity').value,$('newPrice').value,$('newDuration').value]);
  function reviewControl(){
    review.disabled=blocked||!!checking||!original.value||!!snapshot()?.wallet.paused;
  }
  const clearPrice=()=>{
    checking=pin=undefined;
    $('newPrice').value='';$('newQuantity').value='';$('newDuration').value='0';
    reviewControl();
  };
  function reset(){
    original.replaceChildren();clearPrice();
    $('scopeMarket').value='one';$('seconds').value='60';
    $('timerStatus').textContent=$('cancelThrough').textContent='';
  }
  original.onchange=clearPrice;
  function render() {
    const {book,wallet,maker:m}=snapshot();
    const base=wallet.assets[book.asset];
    const armed=m.seconds>0;
    const passed=armed&&BigInt(m.now_ns)>=BigInt(m.cutoff_ns);
    $('timerStatus').textContent='Cancel timer at refresh · '+(armed?
      m.seconds+' seconds · All markets · Cutoff '+date(m.cutoff_ns)+(passed?' · Check for completion.':''):'Off')+
      (BigInt(m.fired_ns)?' · Last fired '+date(m.fired_ns):'');
    $('arm').textContent=armed?'Review timer reset':'Review timer';
    $('cancelThrough').textContent=BigInt(m.through)?'Through order #'+m.through:'No orders yet.';
    $('scopeMarket').options[0].textContent=base.symbol+' / ckUSDC';
    const selected=original.value;
    original.replaceChildren();
    for(const row of [...book.orders].reverse())if(row.status===1) {
      original.add(new Option('#'+row.id+(row.side?' Sell ':' Buy ')+qty(row.remaining,base)+' at '+
        display(row.price,8)+' ckUSDC',row.key));
    }
    if(!original.length)original.add(new Option('No resting orders',''));
    if(selected&&[...original.options].some(o=>o.value===selected))original.value=selected;
    else clearPrice();
  }
  function controls(disabled) {
    blocked=disabled;
    if(blocked)checking=undefined;
    const current=snapshot();
    $('arm').disabled=blocked;
    $('disarm').disabled=blocked||!current?.maker.seconds;
    $('reviewBulk').disabled=blocked||!BigInt(current?.maker.through||0);
    for(const field of $('replace').elements)field.disabled=blocked||current?.wallet.paused||!original.value;
    reviewControl();
  }
  function timer(seconds) {
    const {maker:m,user}=snapshot();
    const off=seconds===null;
    const action={type:'cancelAfter',user,key:key(),generation:m.generation,seconds};
    describe(action,off?'Turn off automatic cancellation?':'Cancel orders after '+seconds+' seconds of inactivity?',
      off?'Your resting orders can remain open after you leave. Their individual expiry times still apply.':
        'This starts a new timer for all your resting orders, including future orders. Fills that settle first are final.',
      [['Markets','All markets'],['Current cutoff',m.seconds?date(m.cutoff_ns):'Off'],
        ['New timer',off?'Off':seconds+' seconds from confirmation'],
        ...(!off?[['Renewal',$('timerHelp').textContent]]:[]),['Timer generation',m.generation]],
      off?'Turn off timer':'Start timer');
  }
  $('timer').onsubmit=e=>{
    e.preventDefault();
    try {
      const seconds=timerSeconds($('seconds').value);
      $('seconds').value=String(seconds);
      timer(seconds);
    }catch(error){feedback(error.message,true);}
  };
  $('disarm').onclick=()=>timer(null);

  $('bulk').onsubmit=e=>{
    e.preventDefault();
    const {maker,user,book,wallet}=snapshot();
    const token=$('scopeMarket').value==='all'?0:book.asset;
    const scope=token?wallet.assets[token].symbol+' / ckUSDC':'All markets';
    describe({type:'cancelOrders',user,key:key(),token,through:maker.through},'Cancel resting orders?',
      'Cancel your remaining quantities through the order ID shown. Newer orders stay open. Any earlier fills are final.',
      [['Markets',scope],['Through order','#'+maker.through]],'Cancel resting orders');
  };

  // Price evidence can expire during the read or while a tab waits for
  // the wallet lock. Retain the exact selected order and draft for both.
  function validReplacement(item){
    return !!pin&&pin.item===item&&pin.current===snapshot()&&pin.fields===draft()&&
      performance.now()-pin.opened<pin.expires&&(item.deadline==='0'||clock()<BigInt(item.deadline));
  }
  $('replace').oninput=()=>{pin=undefined;};
  $('replace').onsubmit=async e=>{
    e.preventDefault();
    if(review.disabled||checking)return;
    const current=snapshot(),read={current,fields:draft(),opened:performance.now()};
    pin=undefined;
    checking=read;
    reviewControl();
    try {
      const {user,book,wallet,principal,exchange}=current,token=book.asset;
      const old=book.orders.find(r=>r.key===original.value&&r.status===1);
      if(!old||wallet.paused)throw Error('Refresh and choose a resting order.');
      const base=wallet.assets[token],quote=wallet.assets[0],source=old.side?base:quote;
      const n=atoms($('newQuantity').value,base.decimals),price=atoms($('newPrice').value,8);
      const q=pricing(n,price,base.decimals),hold=old.side?n:q.hold;
      if(hold>BigInt(source.free)+BigInt(old.held))throw Error('Insufficient '+source.symbol+' even after releasing this order.');
      const duration=BigInt($('newDuration').value);
      const deadline=duration?String(clock()+duration*1_000_000_000n):'0';
      const terms={type:'replace',user,key:key(),token,oldKey:old.key,amount:String(n),price:String(price),deadline,
        ...(supportsReplacement?.()?{principal,exchange,oldId:old.id,side:old.side}:{})};
      const preview=guardEnabled?.()?await guardRead(post,terms,current):null;
      if(checking!==read||snapshot()!==current)return;
      const {item,pairs,refusal,expires}=guardReview(terms,preview);
      pin={...read,item,expires};
      if(!validReplacement(item))throw Error('Review expired or changed. Check the original order and review again.');
      describe(item,refusal?'Cancel #'+old.id+' without a replacement?':'Cancel #'+old.id+' and place a new limit?',
        refusal?'The reviewed price will fail the limit check. With unchanged terms, your remaining order will be cancelled and no successor will be placed. A changed reference or best opposing price stops this request before cancellation. Earlier fills stand.':
          'Cancellation is final even if placement fails. The new order loses priority and may fill immediately, even if the old order was post only.',
        [['Market',base.symbol+' / ckUSDC'],['Old request key',old.key],
         ['Open at review',qty(old.remaining,base)+' at '+display(old.price,8)+' ckUSDC'],
         ['Currently held',qty(old.held,source)],['New limit '+(old.side?'sell':'buy'),qty(n,base)],
         ['New price',display(price,8)+' ckUSDC'],...pairs,
         ...(refusal?[]:[...orderWarnings(old.side,0,price),
           ['Quantity','The full new quantity applies even if the old order partly fills before cancellation.'],
           ['Funds required',qty(hold,source)],['Gross at limit',qty(q.gross,quote)],
           ['Fee per fill','Maker 0.05% · Taker 0.10%'],['Taker fee for one full fill at limit',qty(q.taker,quote)]]),
         ['New expiry',duration?date(deadline):'Until cancelled']],refusal?'Submit replacement':'Cancel and replace');
    }catch(error){
      if(checking===read&&snapshot()===current)feedback(error.message,true);
    }finally{
      if(checking===read){
        checking=undefined;
        reviewControl();
      }
    }
  };
  return {render,reset,controls,validReplacement};
}
