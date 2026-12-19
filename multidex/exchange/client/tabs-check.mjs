// S-01. Two independently reviewed requests share one browser profile.
// Hold the actual approval and pull until the other tab switches account.
import assert from 'node:assert/strict';
import {alice,bo,checkReceipt} from '../test/ledgers.mjs';

export async function verifyTabs({ctx,desk,page,click,fill,select,read,confirm,ready,calls,route,origin}) {
  const [usd]=desk.peers;
  const as=(who,...args)=>ctx.callAs(who,ctx.baseline,...args);
  const cash=async who=>(await as(who,'wallet')).assets[0];
  const balance=await usd.balance(alice),reserve=await usd.reserve();
  const supply=await usd.actor.icrc1_total_supply();
  const first=(await usd.blocks()).length;
  const before=await cash(alice),outsider=await cash(bo);
  const start=calls.length,errors=[];
  const sends=()=>calls.slice(start).filter(i=>['deposit','push','withdraw','retryTransfer'].includes(i.type));
  const other=await page.context().newPage();
  other.setDefaultTimeout(12000);
  other.on('pageerror',error=>errors.push(error.message));
  const prepared=Promise.withResolvers(),release=Promise.withResolvers();
  const oldBook=Promise.withResolvers(),dropped=Promise.withResolvers();
  const guest=tab=>tab.waitForFunction(()=>!document.querySelector('#public').hidden&&
    !document.querySelector('#user').value&&!document.querySelector('#refresh').disabled);
  const loaded=()=>other.waitForFunction(()=>!document.querySelector('#desk').hidden&&
    !document.querySelector('#refresh').disabled);
  const value=(tab,id)=>tab.locator('#'+id).inputValue();
  const requestKey=async tab=>{
    const terms=await tab.locator('#terms dd').allTextContents();
    for(const term of ['1 ckUSDC','1.002 ckUSDC',alice.toText(),usd.canisterId.toText()])
      assert.ok(terms.includes(term),'Missing deposit term '+term);
    assert.match(terms.at(-1),/^[1-9]\d*$/);
    return terms.at(-1);
  };
  const dispatch=async req=>{
    const item=req.postDataJSON();
    if(item)calls.push(item);
    const response=await route(desk,origin,{method:req.method(),headers:req.headers(),
      url:req.url(),body:req.postData()});
    if(response.status!==200&&new URL(req.url()).pathname!=='/favicon.ico')
      errors.push(req.url()+' '+response.status);
    return response;
  };
  const boRead=(req,market)=>{
    if(req.method()!=='POST')return false;
    const i=req.postDataJSON();
    return i.type==='read'&&i.user==='Bo'&&i.market===market;
  };
  const drop=async interception=>{
    const req=interception.request();
    if(req.postDataJSON().type!=='deposit')return interception.fallback();
    const response=await dispatch(req);
    await interception.abort();
    dropped.resolve(response);
  };
  const hook=async item=>{prepared.resolve(item);await release.promise;};
  try {
    await other.route('**/*',async interception=>{
      const req=interception.request();
      if(new URL(req.url()).origin!==origin)return interception.abort();
      const response=await dispatch(req);
      // Delay only the browser response. The serialized bridge can serve
      // the newer market request as soon as the earlier read returns.
      if(boRead(req,1))await oldBook.promise;
      await interception.fulfill(response);
    });
    await Promise.all([page.reload(),other.goto(origin+'/#markets/ckBTC-ckUSDC')]);
    await Promise.all([guest(page),guest(other)]);
    await select('user','Alice');await select('market','1');
    await other.locator('#user').selectOption('Alice');await loaded();
    for(const tab of [page,other]){
      assert.equal(await value(tab,'token'),'0');
      assert.equal(await value(tab,'method'),'pull');
    }
    await fill('amount','1');await click('reviewTransfer');
    await other.locator('#amount').fill('1');await other.locator('#reviewTransfer').click();
    const key=await requestKey(page),second=await requestKey(other);
    assert.notEqual(key,second);
    assert.equal(sends().length,0);
    const privateText=async tab=>{
      const body=await tab.locator('body').textContent();
      for(const text of [key,second,alice.toText()])assert.ok(!body.includes(text),'Alice details survived account change');
    };
    const boView=async()=>{
      await loaded();await privateText(other);
      assert.equal(await value(other,'user'),'Bo');
      assert.equal(await value(other,'market'),'2');
      assert.equal(await other.locator('#pair').innerText(),'ckETH');
      assert.match(other.url(),/#markets\/ckETH-ckUSDC$/);
      assert.ok((await other.locator('#accounts').textContent()).includes(bo.toText()));
      assert.match(await other.locator('#status').innerText(),/^Bo ·/);
      assert.ok(await other.locator('#recovery').isHidden());
      assert.ok(await other.locator('#reviewTransfer').isEnabled());
    };

    await page.route('**/api',drop);
    assert.equal(desk.testHooks.beforeDispatch,undefined);
    desk.testHooks.beforeDispatch=hook;
    const submitted=confirm();
    const item=await Promise.race([prepared.promise,submitted.then(()=>assert.fail('Deposit did not reach preparation'))]);
    assert.deepEqual(item,{type:'deposit',user:'Alice',key,token:0});
    const receipt=()=>as(alice,'transfer_status',BigInt(key));
    assert.equal((await receipt()).status,1);
    assert.equal((await usd.blocks()).length,first);
    await other.waitForFunction(key=>!document.querySelector('#review').open&&
      !document.querySelector('#recovery').hidden&&document.querySelector('#pending').textContent.includes(key),key);
    assert.equal(await value(other,'user'),'Alice');
    for(const id of ['reviewTransfer','reviewOrder','reviewSwap'])
      assert.ok(await other.locator('#'+id).isDisabled(),id+' while another tab is paying');
    // Simulate a delayed click targeting the former confirmation button.
    await other.locator('#confirm').evaluate(button=>button.click());
    assert.deepEqual(sends().map(i=>i.key),[key]);

    // Neither account nor market selection may wait for bridge results.
    await Promise.all([other.waitForRequest(r=>boRead(r,1)),other.locator('#user').selectOption('Bo')]);
    await Promise.all([other.waitForRequest(r=>boRead(r,2)),other.locator('#market').selectOption('2')]);
    await privateText(other);
    assert.ok(await other.locator('#desk').isHidden());
    release.resolve();
    await submitted;
    const response=await dropped.promise;
    assert.equal(response.status,200);
    assert.equal(JSON.parse(response.body).tx.status,4);
    assert.ok((await read('pending')).includes(key));
    await boView();
    const late=other.waitForResponse(r=>boRead(r.request(),1));
    oldBook.resolve();
    await (await late).finished();
    await other.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await boView();

    await click('account');await click('signOut');await guest(page);await privateText(page);
    await select('user','Alice');
    assert.ok((await read('pending')).includes(key));
    assert.ok(await page.locator('#reviewTransfer').isDisabled());
    await click('check');await ready();
    assert.match(await read('status'),/Deposit confirmed.*1 ckUSDC/);
    assert.ok(await page.locator('#recovery').isHidden());
    assert.equal(await value(page,'market'),'1');
    await boView();

    const paid=await receipt();
    assert.deepEqual([paid.kind,paid.asset,paid.status,paid.attempts,paid.key,paid.amount,paid.fee],
      [1,0,4,1,BigInt(key),usd.unit,usd.fee]);
    assert.equal((await as(bo,'transfer_status',paid.key)).status,0);
    assert.equal((await as(alice,'transfer_status',BigInt(second))).status,0);
    assert.deepEqual(sends().map(i=>[i.type,i.user,i.token,i.key,i.amount]),
      [['deposit','Alice',0,key,String(usd.unit)]]);
    assert.deepEqual({...await cash(alice)},{...before,free:before.free+usd.unit});
    assert.deepEqual(await cash(bo),outsider);
    assert.equal(await usd.balance(alice),balance-usd.unit-2n*usd.fee);
    assert.equal(await usd.reserve(),reserve+usd.unit);
    assert.equal(await usd.actor.icrc1_total_supply(),supply-2n*usd.fee);
    assert.equal((await usd.allowance(alice,paid.key)).allowance,0n);
    const appended=(await usd.blocks()).slice(first);
    assert.equal(appended.length,2);
    const approval=new Map(new Map(appended[0].block.Map).get('tx').Map);
    assert.equal(approval.get('op').Text,'approve');
    assert.equal(approval.get('fee').Nat,usd.fee);
    assert.equal(appended[1].id,paid.block);
    await checkReceipt(usd,paid.block,{from:alice,to:ctx.canisterId,amount:usd.unit,
      key:paid.key,pull:true,created:paid.created});
    assert.deepEqual(errors,[]);
  } finally {
    release.resolve();oldBook.resolve();
    if(desk.testHooks.beforeDispatch===hook)delete desk.testHooks.beforeDispatch;
    await page.unroute('**/api',drop);
    await other.close();
  }
}
