// Exercise the optional local fixture via the real loopback launcher.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../../exchange/',import.meta.url));
const {chromium}=createRequire(cwd+'test/desk.mjs')(process.env.PLAYWRIGHT_PATH||'playwright-core');
const app=spawn(process.execPath,['test/desk.mjs','--port','0','--prices'],
  {cwd,stdio:['ignore','pipe','inherit']});
const done=once(app,'close');
const lines=createInterface({input:app.stdout});
const timeout=setTimeout(()=>app.kill('SIGTERM'),90_000);
let browser;
try{
  let origin;
  for await (const line of lines){
    const match=/^Local ICRC desk at (http:\/\/127\.0\.0\.1:[0-9]+)$/.exec(line);
    if(match){origin=match[1];break;}
  }
  assert.ok(origin,'Local desk did not start');
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:375,height:812}});
  const failures=[];
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin)return route.continue();
    failures.push(url.origin);
    return route.abort();
  });
  for(const [market,value,source] of [
    ['ckBTC','60000 USD','Primary'],['ckETH','3000 USD','Primary'],
    ['ICP','7.5 USD','Anchor fallback'],['ckSOL','150 USD','Primary']]){
    const page=await context.newPage();
    page.on('pageerror',err=>failures.push(err.message));
    page.setDefaultTimeout(10_000);
    await page.goto(origin+'/#markets/'+market+'-ckUSDC');
    await page.locator('#public').waitFor();
    await page.locator('#priceRead').click();
    await page.locator('#priceData').waitFor();
    const text=id=>page.locator('#'+id).innerText();
    assert.equal(await text('priceAsset'),market+' · Published indication');
    assert.equal((await text('priceValue')).replaceAll(',',''),value);
    assert.equal(await text('priceSource'),source);
    assert.equal(await page.locator('#priceWarning').isVisible(),market==='ckSOL');
    assert.equal(await page.locator('#user').inputValue(),'');
    await page.close();
    console.log(market,value,source);
  }
  assert.deepEqual(failures,[]);
}finally{
  await browser?.close();
  app.kill('SIGTERM');
  clearTimeout(timeout);
  const [status]=await done;
  assert.equal(status,0);
}
