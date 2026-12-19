import test from 'node:test';
import assert from 'node:assert/strict';
import {profileStore,settings,avatar} from './profile.mjs';
import {marketIndex} from './navigation.mjs';

const [btc,eth,icp,sol]=['ckBTC','ckETH','ICP','ckSOL'].map(id=>id+'-ckUSDC');
const identity={principal:'alice-id',exchange:'test-exchange'};
const initial={...identity,username:'Amber-Fox-77',short_id:'ALICE',created_ns:'1900000000000000000',
  revision:'9007199254740993',changes:0,code:0,last:'',recent:[],promoted:false};
const updated={...initial,username:'Silver-Fox-88',revision:'9007199254740994',changes:1};

function fixture(){
  const local=new Map(),posts=[];
  let state;
  const store=profileStore({
    cache:{
      read:key=>settings(local.get(key)),
      write:(key,value)=>local.set(key,structuredClone(value)),
    },
    post(body){
      const request=Promise.withResolvers();
      posts.push({body,...request});
      return request.promise;
    },
    render:value=>{state=value;},
  });
  const reply=async(body,data=initial)=>{
    assert.deepEqual(posts.at(-1)?.body,body);
    posts.at(-1).resolve(data);
    await Promise.resolve();
  };
  async function login(){
    store.change('session','Alice');
    const pending=store.load(identity);
    await reply({type:'profile',user:'Alice',last:'',recent:[]});
    await pending;
  }
  return {store,posts,reply,login,local,state:()=>state};
}

test('allowlisted market links, distinct recency and an unset last market',()=>{
  assert.equal(marketIndex('#markets/BTC-ICPUSD'),1);
  assert.equal(marketIndex('#markets/CKETH-CKUSDC'),2);
  assert.deepEqual(settings(null),{last:'',recent:[]});
  assert.deepEqual(settings({last:'not-a-market',recent:[icp,'',btc,btc,'<b>',sol,eth]}),
    {last:'',recent:[icp,btc,sol]});
  assert.deepEqual(settings({last:sol,recent:'not an array'}),{last:sol,recent:[]});
  assert.deepEqual(avatar(initial.username),avatar(initial.username));
  assert.notDeepEqual(avatar(initial.username),avatar(updated.username));
});

test('guest fallback is per installation, server snapshot wins, routine reads never reopen',async()=>{
  const {store,posts,reply,local,state}=fixture();
  assert.equal(store.change('session'),'');
  for(const slot of [3,1,2,3,2,4])store.visit(slot);
  const guest={last:sol,recent:[sol,eth,icp]};
  assert.deepEqual(local.get('icrc-desk.markets.session.guest'),guest);
  assert.equal(posts.length,0);
  assert.equal(store.change('other-session'),'');
  store.change('session','Alice');
  const account={last:btc,recent:[btc,eth]};
  const pending=store.load(identity);
  store.load(identity);
  await reply({type:'profile',user:'Alice',...guest},{...initial,...account});
  await pending;
  store.load(identity);
  assert.equal(posts.length,1);
  assert.deepEqual(local.get('icrc-desk.markets.session.alice-id'),account);
  assert.deepEqual(state().prefs,account);
  assert.equal(store.change('session'),sol);
  assert.deepEqual(state().prefs,guest);
  assert.equal(state().profile,undefined);
});

test('owner-local choices precede guest fallback, then a populated server wins',async()=>{
  const {store,reply,local,state}=fixture();
  const saved={last:eth,recent:[eth,btc]};
  const server={last:sol,recent:[sol,eth,icp]};
  local.set('icrc-desk.markets.session.alice-id',saved);
  store.change('session');
  store.visit(1);
  store.change('session','Alice');
  const login=store.load(identity);
  await reply({type:'profile',user:'Alice',...saved},{...initial,...server});
  await login;
  assert.deepEqual(state().prefs,server);
  assert.deepEqual(local.get('icrc-desk.markets.session.alice-id'),server);
  store.change('session');
  assert.deepEqual(state().prefs,{last:btc,recent:[btc]});
});

test('in-flight selections coalesce to three, only the new server revision is used',async()=>{
  const {store,reply,posts,state}=fixture();
  store.change('session','Alice');
  const login=store.load(identity);
  store.visit(4);
  await reply({type:'profile',user:'Alice',last:'',recent:[]},{...initial,last:btc,recent:[btc]});
  assert.equal(posts.length,2);
  for(const slot of [2,3,2,1])store.visit(slot);
  assert.equal(posts.length,2);
  const first={last:sol,recent:[sol,btc]};
  const revision='9007199254740997';
  await reply({type:'preferences',user:'Alice',revision:initial.revision,...first},{...initial,revision,...first});
  const next={last:btc,recent:[btc,eth,icp]};
  await reply({type:'preferences',user:'Alice',revision,...next},{...initial,revision:'9007199254741002',...next});
  await login;
  assert.equal(posts.length,3);
  assert.deepEqual(state().prefs,next);
});

test('lost rename checks the stored profile without sending the consent twice',async()=>{
  const {login,store,reply,posts,state}=fixture();
  await login();
  const prior=state().profile;
  const pending=store.rename(prior);
  store.rename(prior);
  assert.deepEqual(posts.at(-1).body,{type:'rename',user:'Alice',revision:initial.revision});
  posts.at(-1).reject(Error('missing response'));
  await pending;
  assert.match(state().status,/Unconfirmed/);
  store.rename(prior);
  assert.equal(posts.length,2);
  const check=store.check();
  await reply({type:'profileStatus',user:'Alice'},updated);
  await check;
  assert.deepEqual(state().profile,updated);
  store.rename(prior);
  assert.equal(posts.length,3);
});

test('CAS conflict replaces stale settings without overwriting the newer owner snapshot',async()=>{
  const {login,store,reply,posts,state}=fixture();
  await login();
  const prior=state().profile;
  const edit=store.visit(2);
  const fresh={last:sol,recent:[sol,btc]};
  await reply({type:'preferences',user:'Alice',revision:prior.revision,last:eth,recent:[eth]},
    {...updated,code:10,...fresh});
  await edit;
  assert.deepEqual(state().prefs,fresh);
  assert.match(state().status,/elsewhere/);
  store.rename(prior);
  assert.equal(posts.length,2);
  const rename=store.rename(state().profile);
  await reply({type:'rename',user:'Alice',revision:updated.revision},
    {...updated,code:13,changes:5,revision:'9007199254740999'});
  await rename;
  store.rename(state().profile);
  assert.equal(posts.length,3);
});

test('discard late replies after signout, a different principal, or the same owner returning',async()=>{
  const {store,posts,state,local}=fixture();
  for(const next of ['','Bo','Alice']){
    store.change('session','Alice');
    const pending=store.load(identity);
    store.change('session',next);
    posts.at(-1).resolve(initial);
    await pending;
    assert.equal(state().profile,undefined);
    assert.equal(local.size,0);
  }
  store.change('session','Bo');
  const wrong=store.load({...identity,principal:'bo-id'});
  posts.at(-1).resolve(initial);
  await wrong;
  assert.equal(state().profile,undefined);
  assert.equal(local.size,0);
  assert.equal(state().recover,'profileStatus');
});

test('unavailable storage and entropy keep the public and owner market choices usable',async()=>{
  const messages=[];
  let state;
  const store=profileStore({
    post:async item=>{messages.push(item);return {code:7,username:''};},
    render:s=>{state=s;},
  });
  // Node has no browser storage. The preference cache falls back to memory.
  store.change('session');
  store.visit(3);
  store.change('session','Alice');
  await store.load(identity);
  assert.equal(state.recover,'profile');
  assert.equal(state.pending,false);
  store.visit(1);
  assert.deepEqual(state.prefs,{last:btc,recent:[btc,icp]});
  assert.equal(messages.length,1);
  assert.equal(store.change('session'),icp);
});

test('a later choice survives a stale preferences response without reviving the refused choice',async()=>{
  const {store,login,reply,state,posts}=fixture();
  await login();
  const changing=store.visit(2);
  store.visit(3);
  const remote={...updated,code:10,last:sol,recent:[sol,btc]};
  await reply({type:'preferences',user:'Alice',revision:initial.revision,last:eth,recent:[eth]},remote);
  const expected={last:icp,recent:[icp,sol,btc]};
  await reply({type:'preferences',user:'Alice',revision:remote.revision,...expected},
    {...updated,revision:'9007199254740995',...expected});
  await changing;
  assert.equal(posts.length,3);
  assert.deepEqual(state().prefs,expected);
});

test('a storage write failure cannot revive an earlier market on a later guest read',()=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>JSON.stringify({last:btc,recent:[btc]}),
    setItem(){throw Error('Storage full');},
  }});
  try {
    const store=profileStore({post:()=>assert.fail('guest requested private settings'),render:()=>{}});
    assert.equal(store.change('ic'),btc);
    store.visit(3);
    assert.equal(store.change('ic'),icp);
    assert.equal(store.change('another-installation'),btc);
  } finally {
    if(prior)Object.defineProperty(globalThis,'localStorage',prior);
    else delete globalThis.localStorage;
  }
});
