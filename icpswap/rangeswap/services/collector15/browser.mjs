// Optional visual check on the prepared host inside an offline namespace.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from '/home/devbox/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.mjs';

const url=new URL('./replay.html',import.meta.url).href;
const folder=process.env.REPLAY_OUT;
const browser=await chromium.launch({executablePath:'/run/current-system/sw/bin/google-chrome',
  headless:true,args:['--disable-background-networking','--disable-sync','--no-first-run']});
const results=[];
try {
  for(const [width,height] of [[1220,900],[375,812]]) {
    const page=await browser.newPage({viewport:{width,height},offline:true});
    const errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>requests.push(req.url()));
    await page.goto(url);
    const heading=page.locator('h2');
    assert.equal(await heading.innerText(),'Reply missing');
    const amounts=()=>page.locator('td').allTextContents();
    assert.deepEqual(await amounts(),['0','10','22','0','20','0']);
    await page.screenshot({path:join(folder,width+'.png'),fullPage:true});
    await page.locator('#next').click();
    assert.equal(await heading.innerText(),'Evidence accepted');
    assert.deepEqual(await amounts(),['0','10','0','0','20','0']);
    await page.locator('#prev').click();
    assert.equal(await heading.innerText(),'Reply missing');
    const names=await page.locator('option').evaluateAll(nodes=>nodes.map(el=>el.value));
    assert.deepEqual(names,['unknown','transfer','dust','booking','credit','bare','drift']);
    let views=0;
    for(const name of names) {
      await page.selectOption('#scenario',name);
      const buttons=page.locator('#steps button');
      const count=await buttons.count();
      assert.equal(await page.locator('#prev').isDisabled(),true);
      for(let i=0;i<count;i++) {
        const button=buttons.nth(i);
        await button.click();
        assert.equal(await button.getAttribute('aria-current'),'step');
        assert.equal(await page.locator('#counter').innerText(),(i+1)+' of '+count);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.equal(await page.locator('#next').isDisabled(),i===count-1);
        views++;
      }
      if(name==='transfer') {
        assert.match(await page.locator('#detail').innerText(),/221,926 and 178,076/);
        assert.deepEqual(await amounts(),['0','0','0','0','20','7']);
      }
      if(name==='drift') assert.equal(await heading.innerText(),'Installation stopped');
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests,[url]);
    results.push({width,height,views,files:requests.length,networkRequests:0,errors});
    await page.close();
  }
} finally { await browser.close(); }
writeFileSync(join(folder,'browser.json'),JSON.stringify(results,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(results));
