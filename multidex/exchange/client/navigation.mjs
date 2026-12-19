import {atoms,display,pricing} from './amounts.mjs';

// Keep the original fragment format. Historical market links select the
// corresponding local book, whose symbols are always shown before review.
export const symbols = ['ckUSDC','ckBTC','ckETH','ICP','ckSOL'];
const legacy = ['','BTC','ETH','ICP','SOL'];
export const marketHash = i => '#markets/'+symbols[i]+'-ckUSDC';
export function marketIndex(hash) {
  return symbols.findIndex((_,i)=>i>0 && [marketHash(i),'#markets/'+legacy[i]+'-ICPUSD']
    .some(route=>route.toLowerCase()===hash.toLowerCase()));
}

export function navigation({selected,change,identity,signOut}) {
  const $ = id=>document.getElementById(id);
  const panel=$('accountPanel');
  $('previewTicket').onsubmit=event=>{event.preventDefault();showAccount();};
  for(let i=1;i<symbols.length;i++)$('market').add(new Option(symbols[i]+' / ckUSDC',i));
  function sync(i, push=false) {
    $('market').value=String(i);
    const hash=marketHash(i);
    if(hash!==location.hash)history[push?'pushState':'replaceState'](null,'',hash);
  }
  function showAccount() {
    if(document.querySelector('dialog[open]'))return;
    const user=identity();
    $('accountNotice').textContent=user
      ? user+' · Signing out leaves open orders, cancel timers and pending payments in place.'
      : 'Sign in to see balances, orders and transfer history.';
    $('chooseIdentity').hidden=!!user;
    $('accountLinks').hidden=$('signOut').hidden=!user;
    panel.showModal();
    $(user?'closeAccount':'chooseIdentity').focus();
  }
  $('account').onclick=$('signIn').onclick=showAccount;
  $('closeAccount').onclick=()=>panel.close();
  $('chooseIdentity').onclick=()=>{panel.close(); $('user').focus();};
  $('accountLinks').onclick=event=>{if(event.target.closest('a'))panel.close();};
  $('signOut').onclick=()=>{panel.close();signOut();};
  $('fundingGuide').onclick=()=>{location.hash='#docs/custody';};
  $('market').onchange=()=>{
    const slot=Number($('market').value);
    if(slot!==selected()) {sync(slot,true);change(slot);}
  };
  function route(){
    const hash=location.hash;
    if(/^#account(?:\/|$)/.test(hash))return showAccount();
    if(panel.open)panel.close();
    if(!/^#markets(?:\/|$)/.test(hash))return;
    const target=marketIndex(hash);
    const slot=target>0?target:1;
    sync(slot);
    if(slot!==selected())change(slot);
  }
  window.addEventListener('hashchange',route);
  if(!location.hash||location.hash.startsWith('#markets'))sync(selected());
  else route();
  return sync;
}

export function publicDepth(data,slot) {
  if(data.asset!==slot||data.symbol!==symbols[slot])throw Error('Market changed. Refresh and try again.');
  document.getElementById('publicHeading').textContent=data.symbol+' / ckUSDC · Public order book';
  document.getElementById('publicUnit').textContent=data.symbol;
  const form=document.getElementById('previewTicket');
  form.oninput=()=>{
    const price=document.getElementById('publicPrice').value,amount=document.getElementById('publicQuantity').value;
    const label=document.getElementById('publicEstimate');
    label.textContent='Estimate a buy at your limit including the fee ceiling.';
    if(!price||!amount)return;
    try {
      const {hold}=pricing(atoms(amount,data.decimals),atoms(price,8),data.decimals);
      label.textContent='Estimated maximum hold · '+display(hold,6)+' ckUSDC';
    }catch(error){label.textContent=error.message;}
  };
  form.oninput();
  const ledgers=document.getElementById('publicLedgers');
  ledgers.replaceChildren();
  for(const {symbol,decimals,fee,principal} of data.ledgers){
    const name=document.createElement('dt'),id=document.createElement('dd');
    name.textContent=symbol+' · '+decimals+' decimals · Transfer fee '+display(fee,decimals)+' '+symbol;
    id.textContent=principal;
    ledgers.append(name,id);
  }
  document.getElementById('public').hidden=false;
}
