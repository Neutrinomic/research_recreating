import assert from 'node:assert/strict';
import {alice} from '../test/ledgers.mjs';

const visibleGuest=page=>page.waitForFunction(()=>!document.getElementById('public').hidden&&
  !document.getElementById('refresh').disabled&&!document.getElementById('user').value);
const focusIs=(page,id)=>page.waitForFunction(id=>document.activeElement.id===id,id);
const value=(page,id)=>page.locator('#'+id).inputValue();

export async function verifyGuest({page,origin,desk,click,fill,read,calls}) {
  await page.setViewportSize({width:320,height:568});
  await page.route('**/session',r=>r.abort(),{times:1});
  await page.goto(origin+'/#markets/SOL-ICPUSD');
  await page.getByText('Exchange unavailable.',{exact:false}).waitFor();
  assert.ok(await page.locator('#user').isDisabled());
  assert.ok(await page.locator('#desk').isHidden());
  assert.ok(await page.locator('#public').isHidden());
  assert.equal(calls.length,0);
  await click('refresh');await visibleGuest(page);
  assert.match(await read('publicHeading'),/ckSOL \/ ckUSDC/);
  const publicView=await desk.run({type:'public',market:4});
  assert.deepEqual(Object.keys(publicView).sort(),['asks','asset','bids','decimals','ledgers','symbol']);
  assert.deepEqual(publicView.ledgers,[desk.peers[4],desk.peers[0]].map(p=>({
    symbol:p.symbol,decimals:p.decimals,fee:p.fee,principal:p.canisterId.toText(),
  })));
  await page.locator('#public summary').click();
  const metadata=await read('publicLedgers');
  for(const row of publicView.ledgers)assert.ok(metadata.includes(row.principal));
  assert.match(metadata,/ckSOL · 9 decimals · Transfer fee 0.000005 ckSOL/);
  const edit=async()=>{
    await fill('publicPrice','101');await fill('publicQuantity','2');
    assert.match(await read('publicEstimate'),/202\.202 ckUSDC/);
  };
  const clean=async id=>{
    await page.waitForFunction(id=>document.getElementById('market').value===id,id);
    await visibleGuest(page);
    for(const field of ['publicPrice','publicQuantity'])assert.equal(await value(page,field),'');
  };
  await edit();
  await page.locator('#market').selectOption('1');await clean('1');
  assert.match(page.url(),/#markets\/ckBTC-ckUSDC$/);
  await edit();
  await page.goBack();await clean('4');
  assert.match(await read('publicHeading'),/ckSOL/);
  await page.locator('#account').focus();
  await page.keyboard.press('Enter');await focusIs(page,'chooseIdentity');
  assert.match(await read('accountNotice'),/Sign in/);
  assert.ok(await page.locator('#accountLinks').isHidden());
  await page.keyboard.press('Escape');await focusIs(page,'account');
  await page.keyboard.press('Enter');await focusIs(page,'chooseIdentity');
  await page.keyboard.press('Enter');await focusIs(page,'user');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goForward();await clean('1');
  assert.deepEqual(calls.map(c=>[c.type,c.market]),[4,1,4,1].map(m=>['public',m]));
  await page.setViewportSize({width:1280,height:940});
  return {identity:'signed out',viewport:[320,568],coldStart:'unavailable',route:page.url().split('#')[1],
    depthReads:calls.map(c=>c.market),walletReads:0,clearedOnSwitchAndBack:true,focusAfterPrompt:'user'};
}

// Delay an actual reply from the installed desk until after a new identity
// and another visit by the first user. This does not stall the actor itself.
async function holdSnapshot({page,desk,route,origin,calls}) {
  const captured=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
  await page.route('**/api',async interception=>{
    const req=interception.request(),item=req.postDataJSON();
    assert.equal(item.type,'read');
    calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),url:req.url(),body:req.postData()});
    assert.equal(response.status,200);
    captured.resolve(JSON.parse(response.body));
    await release.promise;
    await interception.fulfill(response);
    finished.resolve();
  },{times:1});
  await page.evaluate(()=>document.getElementById('refresh').click());
  const snapshot=await captured.promise;
  return {snapshot,finish:async()=>{
    release.resolve();await finished.promise;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  }};
}

export async function verifySession(args) {
  const {ctx,desk,page,click,fill,read,select,ready,calls,loseNext}=args;
  const start=calls.length;
  const submitted=()=>calls.slice(start).filter(row=>row.type==='order');
  const orders=async()=>(await ctx.callAs(alice,ctx.baseline,'book',1)).orders;
  const funds=async()=>{
    const {now,assets}=await ctx.callAs(alice,ctx.baseline,'wallet');
    const {free,held,locked}=assets[0];
    return {now,free,held,locked};
  };
  const initial=await funds();
  const previous=await orders();
  const ticket=async()=>{
    await click('buy');await fill('quantity','0.001');await fill('price','1.25');
    await page.locator('#price').evaluate(input=>input.setSelectionRange(2,3));
  };
  const checkDraft=async()=>{
    assert.deepEqual(await page.evaluate(()=>{
      const i=document.querySelector('#price');
      return [document.activeElement.id,i.value,i.selectionStart,i.selectionEnd,document.querySelector('#quantity').value];
    }),['price','1.25',2,3,'0.001']);
  };
  await select('user','Alice');await select('market','1');
  await ticket();
  const editing=await holdSnapshot(args);
  await checkDraft();await editing.finish();await ready();await checkDraft();
  await page.keyboard.press('Enter');
  await focusIs(page,'back');
  await page.keyboard.press('Enter');
  assert.ok(await page.locator('#review').isHidden());
  assert.equal(submitted().length,0);
  await click('reviewOrder');await page.reload();await visibleGuest(page);
  assert.equal(submitted().length,0);
  assert.ok(await page.locator('#desk').isHidden());
  assert.equal(await value(page,'price'),'');
  await select('user','Alice');
  assert.ok(await page.locator('#recovery').isHidden());

  // A failure to persist the pending key must prevent the update.
  await ticket();await click('reviewOrder');
  await page.evaluate(()=>{
    const save=Storage.prototype.setItem;
    Storage.prototype.setItem=function(...args){
      Storage.prototype.setItem=save;
      throw new DOMException('Full','QuotaExceededError');
    };
  });
  await click('confirm');await ready();
  assert.match(await read('status'),/Nothing was sent/);
  assert.equal(submitted().length,0);

  await click('reviewOrder');
  loseNext('order');
  await page.evaluate(()=>{const b=document.getElementById('confirm');b.click();b.click();});
  await ready();
  assert.equal(submitted().length,1);
  const [accepted]=submitted();
  assert.equal((await orders()).length,previous.length+1);
  const resting=await funds();
  assert.deepEqual([resting.free,resting.held,resting.locked],
    [initial.free-1252n,initial.held+1252n,initial.locked]);
  assert.ok((await read('pending')).includes(accepted.key));
  await page.evaluate(()=>sessionStorage.clear());
  await page.reload();await visibleGuest(page);
  await select('user','Bo');
  assert.ok(!(await page.locator('body').textContent()).includes(accepted.key));
  await select('user','Alice');
  assert.ok((await read('pending')).includes(accepted.key));
  await click('check');await ready();
  assert.match(await read('status'),/Resting/);
  assert.equal(submitted().length,1);
  assert.ok(await page.locator('#recovery').isHidden());
  await ticket();await click('reviewOrder');
  const another=await page.locator('#terms dd').last().textContent();
  assert.notEqual(another,accepted.key);
  await click('back');

  const delayed=await holdSnapshot(args);
  assert.ok(delayed.snapshot.book.orders.some(o=>o.key===accepted.key&&o.status===1));
  await click('account');await click('signOut');await visibleGuest(page);
  assert.ok(!(await page.locator('body').textContent()).includes(accepted.key));
  assert.equal(await value(page,'quantity'),'');
  await select('user','Bo');
  assert.ok(!(await page.locator('body').textContent()).includes(accepted.key));
  assert.equal(await ctx.callAs(alice,ctx.baseline,'cancel',BigInt(accepted.key)),0);
  await select('user','Alice');
  const row=page.locator('#rows .datarow').filter({hasText:'Key '+accepted.key});
  assert.match(await row.innerText(),/Cancelled/);
  const balances=await read('positions');
  await delayed.finish();
  assert.match(await row.innerText(),/Cancelled/);
  assert.equal(await read('positions'),balances);

  // A distinct second key must be admissible after acknowledgement.
  // Use keyboard controls on a small phone, including actual cancellation.
  await page.setViewportSize({width:320,height:568});
  const press=key=>page.keyboard.press(key);
  const tabTo=async id=>{
    for(let i=0;i<60;i++){
      if(await page.evaluate(id=>document.activeElement.id===id,id))return;
      await press('Tab');
    }
    assert.fail('Cannot reach '+id+' by keyboard');
  };
  await page.evaluate(()=>{
    const node=document.getElementById('status');
    window.notices=[];
    new MutationObserver(()=>window.notices.push(node.textContent)).observe(node,{childList:true});
  });
  await page.locator('#market').focus();
  await press('Home');await ready();
  await tabTo('buy');await press('Enter');
  await tabTo('price');await page.keyboard.type('1.25');
  await tabTo('quantity');await page.keyboard.type('0.001');
  await tabTo('reviewOrder');await press('Enter');await focusIs(page,'back');
  assert.match(await read('terms'),/Fee per fill.*Maker 0[.]05% · Taker 0[.]10%.*0[.]000001 ckUSDC/s);
  await tabTo('confirm');await press('Enter');await ready();
  assert.equal(submitted().length,2);
  const second=submitted()[1];
  assert.notEqual(second.key,accepted.key);
  const cancel=page.locator('#rows .datarow').filter({hasText:'Key '+second.key}).getByRole('button',{name:'Cancel'});
  assert.equal(await cancel.count(),1);
  for(let i=0;i<60&&!await cancel.evaluate(b=>b===document.activeElement);i++)await press('Tab');
  assert.ok(await cancel.evaluate(b=>b===document.activeElement));
  await press('Enter');await focusIs(page,'back');await tabTo('confirm');await press('Enter');await ready();
  assert.match(await read('status'),/Cancelled/);
  assert.equal((await orders()).find(o=>o.key===BigInt(second.key)).held,0n);
  const notices=await page.evaluate(()=>window.notices);
  for(const label of ['Resting','Cancelled'])assert.equal(notices.filter(text=>text.includes(label)).length,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1280,height:940});

  // The key was saved but the bridge never saw the update. A missing
  // receipt keeps the owner blocked without manufacturing a refusal.
  await ticket();await click('reviewOrder');
  const unknown=await page.locator('#terms dd').last().textContent();
  assert.notEqual(unknown,accepted.key);
  await page.route('**/api',async r=>{
    assert.equal(r.request().postDataJSON().key,unknown);
    await r.abort();
  },{times:1});
  await click('confirm');await ready();
  await page.reload();await visibleGuest(page);
  await select('user','Alice');
  assert.ok((await read('pending')).includes(unknown));
  await click('check');await ready();
  assert.match(await read('status'),/No order receipt/);
  assert.ok(await page.locator('#reviewOrder').isDisabled());
  assert.equal((await orders()).length,previous.length+2);
  assert.equal(submitted().length,2);
  const terminal=await funds();
  const receipts=(await orders()).slice(previous.length);
  assert.deepEqual(receipts.map(r=>[r.status,r.held,r.filled]),[[3,0n,0n],[3,0n,0n]]);
  assert.deepEqual(terminal,{...initial,now:terminal.now});
  const run={caller:alice.toText(),initial,resting,terminal,expectedHold:'1252',
    commands:submitted(),receipts,notices,unconfirmedKey:unknown,
    submittedOnce:true,noResubmitOnReconnect:true,oldResponseIgnored:true};
  return JSON.parse(JSON.stringify(run,(_,n)=>typeof n==='bigint'?String(n):n));
}
