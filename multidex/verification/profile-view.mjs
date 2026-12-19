// D-03. Local test principals only. Chromium uses the real desk handlers
// over in-memory requests, including a committed rename with a lost reply.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {connect,route} from '../exchange/test/desk.mjs';
import {alice,bo,checkReceipt} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];
const plain=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
const [btc,eth,icp,sol]=['ckBTC','ckETH','ICP','ckSOL'].map(symbol=>symbol+'-ckUSDC');
const recent=[sol,eth,icp];

export async function seed(ctx) {
  const desk=await connect(ctx),[usd]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const wallet=async who=>{
    const {now,...state}=await as(who,'wallet');
    return state;
  };
  const wallets=()=>Promise.all([wallet(alice),wallet(bo)]);
  const ledgers=()=>Promise.all(desk.peers.map(p=>p.blocks()));
  const identity=p=>[p.principal,p.short_id,p.created_ns];
  const preferences=p=>({last:p.last,recent:p.recent});
  const profile=async who=>{
    const {owner,...data}=await as(who,'my_profile');
    assert.deepEqual([...owner],[...who.toUint8Array()]);
    return plain({...data,principal:who.toText(),exchange:ctx.canisterId.toText()});
  };

  // Promote one existing draft before taking the custody baseline. Alice
  // remains unregistered throughout, including after all five edits.
  const draft=plain(await desk.run({type:'profile',user:'Bo',last:icp,recent:[icp,btc]}));
  assert.deepEqual([draft.code,draft.promoted,draft.principal],[0,false,bo.toText()]);
  assert.deepEqual(await profile(bo),draft);
  const key=801n,block=await usd.push(bo,usd.unit,key);
  assert.equal(await as(bo,'claim_push',usd.asset,usd.unit,key,block),0);
  await checkReceipt(usd,block,{from:bo,to:ctx.canisterId,amount:usd.unit,key,pull:false});
  const promoted=await profile(bo);
  assert.deepEqual(identity(promoted),identity(draft));
  assert.deepEqual([promoted.promoted,promoted.username,promoted.changes,preferences(promoted)],
    [true,draft.username,0,{last:icp,recent:[icp,btc]}]);
  const before=await wallets(),initialBlocks=await ledgers();
  assert.deepEqual(before.map(w=>[w.member,w.assets[0].free]),[[false,0n],[true,usd.unit]]);

  const origin='http://127.0.0.1:4174';
  const chromium=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright-core').chromium;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:320,height:568}});
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin});
  const page=await context.newPage();
  page.setDefaultTimeout(12_000);
  const calls=[],errors=[],changes=[],widths=[];
  const names=()=>calls.filter(i=>i.type==='rename');
  const field=id=>page.locator('#'+id),click=id=>field(id).click(),text=id=>field(id).innerText();
  const enter=async id=>{await field(id).focus();await page.keyboard.press('Enter');};
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
  const guest=()=>page.waitForFunction(()=>!document.querySelector('#public').hidden&&
    !document.querySelector('#user').value&&!document.querySelector('#refresh').disabled);
  const shown=profile=>page.waitForFunction(name=>document.querySelector('#profileName').textContent.trim()===name,
    profile.username);
  const storageKey=principal=>'icrc-desk.markets.'+desk.session+'.'+principal;
  const saved=principal=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storageKey(principal));
  const buttons=()=>page.locator('#recentMarkets button[data-market]').evaluateAll(nodes=>nodes.map(b=>b.dataset.market));
  const choose=async slot=>{await field('market').selectOption(String(slot));await ready();};
  let lose=false,lost;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async interception=>{
    const req=interception.request(),url=new URL(req.url());
    if(url.origin!==origin)return interception.abort();
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    if(response.status!==200&&url.pathname!=='/favicon.ico')errors.push(url.pathname+' '+response.status);
    if(lose&&item?.type==='rename'){
      lose=false;lost=JSON.parse(response.body);
      return interception.abort();
    }
    await interception.fulfill(response);
  });
  async function responseFor(type,user,action) {
    const [response]=await Promise.all([page.waitForResponse(r=>{
      if(r.request().method()!=='POST')return false;
      const i=r.request().postDataJSON();
      return i.type===type&&i.user===user;
    }),action()]);
    assert.equal(response.status(),200);
    const data=await response.json();
    assert.equal(data.code,0);
    return data;
  }
  async function signIn(user) {
    const p=await responseFor('profile',user,()=>field('user').selectOption(user));
    await ready();await shown(p);
    assert.deepEqual(p,await profile(user==='Alice'?alice:bo));
    return p;
  }
  async function account(){
    await enter('account');
    await field('accountPanel').waitFor();
    await field('profile').waitFor();
  }
  async function layout(width,height){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>{
      const panel=document.querySelector('#accountPanel');
      return document.documentElement.scrollWidth<=innerWidth&&panel.scrollWidth<=panel.clientWidth&&
        panel.getBoundingClientRect().width<=innerWidth;
    }),'Profile overflow at '+width);
    widths.push(width);
  }
  async function displayed(p){
    await shown(p);
    assert.match(p.username,/^[A-Z][a-z]+-[A-Z][a-z]+-[1-9][0-9]{1,3}$/);
    assert.equal(p.short_id,p.principal.split('-')[0].toUpperCase());
    assert.ok(BigInt(p.created_ns)>0n);
    assert.equal(await text('profileName'),p.username);
    assert.equal(await text('profileId'),String(p.short_id));
    assert.equal(await text('profilePrincipal'),p.principal);
    const date=new Date(Number(BigInt(p.created_ns)/1_000_000n)).toISOString().slice(0,10);
    assert.ok((await text('profileCreated')).includes(date));
    assert.ok((await field('profileCreated').getAttribute('datetime')).startsWith(date));
    assert.match(await text('profileQuota'),new RegExp((5-p.changes)+' changes? remaining','i'));
    const avatar=field('profileAvatar');
    assert.ok(await avatar.isVisible());
    assert.equal(await avatar.getAttribute('aria-hidden'),'true');
    return avatar.evaluate(node=>node.outerHTML);
  }
  async function clean(p){
    const body=await page.locator('body').textContent();
    assert.ok(!body.includes(p.principal)&&!body.includes(p.username),'Previous profile disclosed');
    assert.notEqual(await field('profileId').textContent(),String(p.short_id));
  }
  try {
    await page.goto(origin+'/');await guest();
    assert.equal(calls.filter(i=>i.type==='profile').length,0);
    for(const slot of [3,1,2,3,2,4])await choose(slot);
    assert.deepEqual(await buttons(),recent);
    const local=await saved('guest');
    assert.deepEqual(local,{last:sol,recent});
    const first=await signIn('Alice');
    assert.deepEqual([first.principal,first.promoted,first.changes],[alice.toText(),false,0]);
    assert.deepEqual(preferences(first),local);
    assert.deepEqual(await saved(first.principal),local);
    assert.deepEqual(calls.find(i=>i.type==='profile'),{type:'profile',user:'Alice',...local});

    // Select a recent market by keyboard, then check committed ordering
    // and eviction of duplicates after each subsequent signed-in selection.
    let current=first;
    for(const [slot,expected] of [[3,[icp,sol,eth]],[2,[eth,icp,sol]],[4,recent]]){
      const updated=await responseFor('preferences','Alice',async()=>{
        if(slot!==3)return choose(slot);
        await page.locator('#recentMarkets button[data-market="'+icp+'"]').focus();
        await page.keyboard.press('Enter');
      });
      await ready();
      assert.equal(await field('market').inputValue(),String(slot));
      assert.deepEqual(preferences(updated),{last:expected[0],recent:expected});
      assert.deepEqual(identity(updated),identity(first));
      assert.deepEqual(await buttons(),expected);
      assert.deepEqual(await saved(first.principal),preferences(updated));
      assert.deepEqual(updated,await profile(alice));
      current=updated;
    }
    await account();await layout(320,568);
    let avatar=await displayed(current);
    changes.push(current.changes);
    await enter('copyPrincipal');
    await page.waitForFunction(async principal=>await navigator.clipboard.readText()===principal,alice.toText());

    await enter('rename');await field('renameDialog').waitFor();
    await click('renameBack');await field('renameDialog').waitFor({state:'hidden'});
    assert.equal(names().length,0);
    assert.deepEqual(await profile(alice),current);
    await layout(1280,940);
    let stale;
    for(let n=1;n<=5;n++){
      const prior=current;
      await page.waitForFunction(()=>!document.querySelector('#rename').disabled);
      await click('rename');await field('renameDialog').waitFor();
      if(n===1){
        lose=true;
        await enter('renameConfirm');
        await page.waitForFunction(()=>/unconfirmed/i.test(document.querySelector('#profileStatus').textContent));
        assert.ok(await field('recentNotice').isVisible());
        assert.match(await field('recentNotice').textContent(),/sync paused.*Account/i);
        assert.ok(await field('rename').isDisabled());
        assert.ok(await field('profileCheck').isVisible());
        assert.equal(names().length,1);
        assert.equal(lost.changes,1);
        assert.deepEqual(lost,await profile(alice));
        current=await responseFor('profileStatus','Alice',()=>click('profileCheck'));
        assert.ok(await field('recentNotice').isHidden());
        assert.deepEqual(current,lost);
        // Replay the old revision at the gateway. A stale refusal includes
        // the committed profile and must never consume another change.
        stale=plain(await desk.run(names()[0]));
        assert.deepEqual(stale,{...current,code:10});
      }else current=await responseFor('rename','Alice',()=>click('renameConfirm'));
      assert.equal(names().length,n);
      assert.deepEqual(names().at(-1),{type:'rename',user:'Alice',revision:prior.revision});
      assert.equal(current.changes,n);
      assert.ok(BigInt(current.revision)>BigInt(prior.revision));
      assert.notEqual(current.username,prior.username);
      assert.deepEqual(identity(current),identity(first));
      assert.deepEqual(preferences(current),local);
      assert.deepEqual(await profile(alice),current);
      const next=await displayed(current);
      assert.notEqual(next,avatar,'Avatar did not follow the new display name');
      avatar=next;
      changes.push(current.changes);
    }
    assert.ok(await field('rename').isDisabled());
    const exhausted=plain(await desk.run({type:'rename',user:'Alice',revision:current.revision}));
    assert.deepEqual(exhausted,{...current,code:13});
    assert.deepEqual(await profile(alice),current);

    await click('signOut');await guest();await clean(current);
    assert.ok(await field('profile').isHidden());
    assert.equal(await field('profileId').textContent(),'');
    assert.equal(await field('profilePrincipal').textContent(),'');
    assert.deepEqual(await buttons(),recent);
    // Simulate older valid preferences in Alice's own local storage. A
    // populated backend supersedes them without hijacking a valid deep link.
    const conflict={last:eth,recent:[eth,btc]};
    await page.evaluate(([key,value])=>localStorage.setItem(key,JSON.stringify(value)),
      [storageKey(first.principal),conflict]);
    await page.goto('about:blank');
    await page.goto(origin+'/#markets/BTC-ICPUSD');await guest();
    assert.equal(await field('market').inputValue(),'1');
    const restored=await signIn('Alice');
    assert.deepEqual(restored,current);
    assert.deepEqual(calls.filter(i=>i.type==='profile').at(-1),{type:'profile',user:'Alice',...conflict});
    assert.deepEqual(await buttons(),recent);
    assert.deepEqual(await saved(first.principal),local);
    assert.equal(await field('market').inputValue(),'1');
    assert.match(page.url(),/#markets\/(?:BTC-ICPUSD|ckBTC-ckUSDC)$/);
    await account();
    assert.equal(await displayed(restored),avatar);
    assert.ok(await field('rename').isDisabled());
    await page.keyboard.press('Escape');
    await field('accountPanel').waitFor({state:'hidden'});
    const other=await signIn('Bo');
    await clean(current);
    assert.deepEqual(identity(other),identity(promoted));
    assert.equal(other.promoted,true);
    assert.deepEqual(preferences(other),preferences(promoted));
    assert.deepEqual(await buttons(),[icp,btc]);
    await account();await displayed(other);
    await click('signOut');await guest();await clean(other);await clean(current);
    assert.equal(names().length,5);
    assert.deepEqual(calls.filter(i=>!['public','read','depth','tape','profile','profileStatus','preferences','rename'].includes(i.type)),[]);
    assert.deepEqual(await wallets(),before);
    assert.deepEqual(await ledgers(),initialBlocks);
    assert.deepEqual(errors,[]);
    const summary={journey:'D-03',widths,changes,renameCalls:names().length,lostReplies:Number(!!lost),
      staleCode:stale.code,exhaustedCode:exhausted.code,stableIdentity:true,promotedIdentity:true,
      avatarChanges:changes.length-1,principalCopied:true,privateOnSwitch:true,localFallback:true,
      backendPreferred:true,validHashPreserved:true,recent,unchangedLedgers:initialBlocks.length,unchangedWallets:before.length};
    console.log(JSON.stringify(summary));
    return summary;
  } finally {await browser.close();}
}
