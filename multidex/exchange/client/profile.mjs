import {marketHash,marketIndex,symbols} from './navigation.mjs';

const marketId=slot=>marketHash(slot).slice('#markets/'.length);
const markets=symbols.slice(1).map((_,i)=>marketId(i+1));
const distinct=ids=>[...new Set(ids.filter(id=>markets.includes(id)))].slice(0,3);
export function settings(input) {
  const last=markets.includes(input?.last)?input.last:'';
  const recent=distinct(Array.isArray(input?.recent)?input.recent:[]);
  return {last,recent};
}
const occupied=p=>p.last||p.recent.length;
const same=(a,b)=>a.last===b.last&&a.recent.join()===b.recent.join();
const selected=(visits,prefs)=>visits.length
  ? {last:visits[0],recent:distinct([...visits,...prefs.recent])}
  : prefs;

// Only market IDs are cached. Neither profile identity nor payment consent
// comes from the browser's preference cache.
function localMarkets() {
  const memory=new Map();
  return {
    read(key){
      // A quota error can leave older data readable. Prefer the newer
      // value until a successful write restores cross-tab persistence.
      if(memory.has(key))return memory.get(key);
      try{return settings(JSON.parse(localStorage.getItem(key)));}
      catch{return settings();}
    },
    write(key,value){
      try{localStorage.setItem(key,JSON.stringify(value));memory.delete(key);}
      catch{memory.set(key,value);}
    },
  };
}

function snapshotMatches(owner,p) {
  return p?.principal===owner.principal && p.exchange===owner.exchange &&
    typeof p.username==='string' && p.username.length>0 && p.username.length<=32 &&
    typeof p.short_id==='string' && p.short_id.length>0 &&
    /^[1-9]\d{0,19}$/.test(p.created_ns) && /^\d{1,20}$/.test(p.revision) &&
    Number.isInteger(p.changes) && p.changes>=0 && p.changes<=5 &&
    (!owner.profile || BigInt(p.revision)>=BigInt(owner.profile.revision));
}

// Each login gets a distinct object, even for the same principal on the same
// installation. Only that object may publish or persist a completed request.
export function profileStore({post,render,cache=localMarkets()}) {
  let owner;
  function change(session,user=''){
    const prefix='icrc-desk.markets.'+session+'.';
    const guest=cache.read(prefix+'guest');
    owner={user,prefix,guest,prefs:user?settings():guest,visits:[],status:'',pending:false};
    render(owner);
    return guest.last;
  }
  function save() {
    if(!owner.user||owner.principal)cache.write(owner.prefix+(owner.principal||'guest'),owner.prefs);
  }
  function load({principal,exchange}){
    if(!owner?.user||!principal||!exchange||owner.principal)return;
    owner.principal=principal;
    owner.exchange=exchange;
    const saved=cache.read(owner.prefix+principal);
    const fallback=occupied(saved)?saved:owner.guest;
    owner.prefs=selected(owner.visits,fallback);
    // The backend imports this candidate only when its saved settings are empty.
    return send('profile');
  }
  function visit(slot) {
    if(!owner||!markets[slot-1])return;
    const id=marketId(slot);
    owner.prefs=selected([id],owner.prefs);
    if(owner.user)owner.visits=distinct([id,...owner.visits]);
    save();
    render(owner);
    return flush();
  }
  function flush() {
    if(!owner.profile||owner.pending||owner.recover||!owner.visits.length)return;
    if(same(owner.prefs,settings(owner.profile))){
      owner.visits=[];
      return;
    }
    return send('preferences');
  }
  async function send(type){
    const who=owner;
    if(!who?.principal||who.pending)return;
    const item={type,user:who.user};
    if(type==='preferences'||type==='rename')item.revision=who.profile.revision;
    if(type==='preferences'||type==='profile')Object.assign(item,who.prefs);
    // Coalesce selections made while the server is processing this revision.
    // They will be applied to its response, never to an older revision.
    if(type==='preferences')who.visits=[];
    who.pending=true;
    who.status=type==='rename'?'Changing name…':type==='preferences'?'Saving recent markets…':'Loading profile…';
    render(who);
    try {
      const result=await post(item);
      if(owner!==who)return;
      if(result.code===8||result.code===7&&!result.username){
        who.profile=null;
        who.recover='profile';
        who.status='Profile unavailable. You can try again without affecting your account.';
        return;
      }
      if(!snapshotMatches(who,result))throw Error('Missing or outdated profile');
      who.profile=result;
      who.recover='';
      who.prefs=selected(who.visits,settings(result));
      save();
      if(result.code===10)who.status='The profile changed elsewhere. The latest profile is shown.';
      else if(result.code===13)who.status='All five name changes have been used.';
      else if(result.code===7)who.status='No new name is available right now. Try again later.';
      else if(result.code!==0)who.status='The change was declined. The saved profile is shown.';
      else if(type==='rename')who.status='Name changed. Your principal is unchanged.';
      else if(type==='profileStatus')who.status='Latest profile loaded.';
      else who.status='';
    } catch {
      if(owner!==who)return;
      who.recover='profileStatus';
      who.status=type==='rename'?'Unconfirmed name change. Check the profile before making another change.':
        'Profile update unconfirmed. Check the saved profile to continue.';
    } finally {
      if(owner===who){
        who.pending=false;
        render(who);
      }
    }
    if(owner===who)return flush();
  }
  function rename(reviewed) {
    if(!reviewed||owner.profile!==reviewed||owner.recover||reviewed.changes>=5)return;
    return send('rename');
  }
  function check() {
    if(owner.recover)return send(owner.recover);
  }
  return {change,load,visit,rename,check};
}

// The public display name is the only input to the decorative tile.
export function avatar(name) {
  let seed=1;
  for(const letter of name)seed=(Math.imul(seed,31)+letter.charCodeAt(0))>>>0;
  let path='';
  for(let y=0;y<5;y++)for(let x=0;x<3;x++){
    if(!(seed & (1<<(y*3+x))))continue;
    path+=`M${1+x} ${1+y}h1v1h-1Z`;
    if(x<2)path+=`M${5-x} ${1+y}h1v1h-1Z`;
  }
  return {color:`hsl(${seed%360} 56% 32%)`,path:path||'M2 2h3v3h-3Z'};
}

export function setupProfile({post,choose}) {
  const $=id=>document.getElementById(id);
  const renameDialog=$('renameDialog');
  let view,reviewed;
  const store=profileStore({post,render});
  function recent(prefs) {
    const current=$('recentMarkets');
    if(current.childElementCount===prefs.recent.length&&
       prefs.recent.every((id,i)=>current.children[i].dataset.market===id))return;
    const focused=current.contains(document.activeElement)?document.activeElement.dataset.market:null;
    const choices=prefs.recent.map(id=>{
      const slot=marketIndex('#markets/'+id);
      const b=document.createElement('button');
      b.type='button';
      b.dataset.market=id;
      b.textContent=symbols[slot];
      b.setAttribute('aria-label',symbols[slot]+' / ckUSDC');
      b.onclick=()=>choose(slot);
      return b;
    });
    current.replaceChildren(...choices);
    $('recentGroup').hidden=!choices.length;
    if(focused)choices.find(b=>b.dataset.market===focused)?.focus({preventScroll:true});
  }
  function render(next){
    const changed=view!==next;
    if(changed){
      reviewed=null;
      if(renameDialog.open)renameDialog.close();
      $('renameInfo').textContent=$('copyResult').textContent='';
    }
    view=next;
    recent(view.prefs);
    const p=view.profile;
    $('profile').hidden=!view.user;
    $('profileInfo').hidden=!p;
    $('profilePrincipal').textContent=view.principal||'';
    $('principalLine').hidden=!view.principal;
    $('profileId').textContent=p?.short_id||'';
    $('profileName').textContent=p?.username||'';
    $('profileCreated').textContent='';
    $('profileCreated').removeAttribute('datetime');
    $('profileQuota').textContent='';
    const icon=$('profileAvatar').firstElementChild;
    icon.removeAttribute('d');
    icon.removeAttribute('fill');
    if(p){
      const iso=new Date(Number(BigInt(p.created_ns)/1000000n)).toISOString();
      $('profileCreated').dateTime=iso;
      $('profileCreated').textContent=iso.slice(0,10)+' UTC';
      const left=5-p.changes;
      $('profileQuota').textContent=left+' change'+(left===1?'':'s')+' remaining';
      const glyph=avatar(p.username);
      icon.setAttribute('fill',glyph.color);
      icon.setAttribute('d',glyph.path);
    }
    $('rename').disabled=!p||p.changes>=5||!!view.recover||view.pending;
    $('profileCheck').hidden=!view.recover;
    $('profileCheck').disabled=view.pending;
    $('profileCheck').textContent=view.recover==='profile'?'Try profile again':'Check profile';
    $('profileStatus').textContent=view.status;
    $('recentNotice').textContent=view.recover?'Profile sync paused. Open Account to check.':
      p?.code===10?'Recent markets refreshed from your saved profile.':'';
    $('recentNotice').hidden=!$('recentNotice').textContent;
  }
  $('copyPrincipal').onclick=async()=>{
    const source=view;
    if(!source?.principal)return;
    try{
      await navigator.clipboard.writeText(source.principal);
      if(view===source)$('copyResult').textContent='Principal copied.';
    } catch {
      if(view!==source)return;
      window.getSelection()?.selectAllChildren($('profilePrincipal'));
      $('copyResult').textContent='Select and copy the principal above.';
    }
  };
  $('profileCheck').onclick=store.check;
  $('rename').onclick=()=>{
    if($('rename').disabled)return;
    reviewed=view.profile;
    const remaining=5-reviewed.changes;
    $('renameInfo').textContent='Replace '+reviewed.username+' with a new generated name and avatar? '+
      (remaining===1?'This uses your last change.':'This uses one of your '+remaining+' remaining changes.')+
      ' Your principal and balances stay the same.';
    renameDialog.showModal();
    $('renameBack').focus();
  };
  $('renameBack').onclick=()=>renameDialog.close();
  renameDialog.onclose=()=>{reviewed=null;$('renameInfo').textContent='';};
  $('accountPanel').addEventListener('close',()=>{if(renameDialog.open)renameDialog.close();});
  $('renameConfirm').onclick=()=>{
    const before=reviewed;
    reviewed=null;
    renameDialog.close();
    void store.rename(before);
  };
  return store;
}
