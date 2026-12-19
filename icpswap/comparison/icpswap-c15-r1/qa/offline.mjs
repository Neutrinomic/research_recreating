import {chromium} from '/home/devbox/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.mjs';
import {writeFileSync,readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const url=pathToFileURL(process.argv[2]).href;
const sha=createHash('sha256').update(readFileSync(process.argv[2])).digest('hex');
const browser=await chromium.launch({executablePath:'/run/current-system/sw/bin/google-chrome',headless:true,args:['--disable-background-networking','--disable-sync','--no-first-run']});
const errors=[],sizes=[];
try{
 for(const width of [1280,375,720,941,1101,320]){
 const p=await browser.newPage({viewport:{width,height:960},offline:true,reducedMotion:'reduce'});
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 p.setDefaultTimeout(4500);
 await p.goto(url+'#comparison');
 const count=s=>p.locator(s).count();
 const check=async(label)=>{
 const report=await p.evaluate(()=>{
 const nodes=[document.documentElement,document.querySelector('.top .wrap'),...document.querySelectorAll('#comparison :is(td,th,aside,.cmp-row,.cmp-panel,.cmp-dossier)')];
 return nodes.filter(x=>x.scrollWidth>x.clientWidth+2).map(x=>[x.tagName,x.className,x.scrollWidth,x.clientWidth,x.textContent.slice(0,42)]);
 });
 if(report.length)errors.push([width,label,report.slice(0,4)]);
 };
 const shoot=async(label)=>{if([1280,375].includes(width))await p.locator('#comparison').screenshot({path:`qa/${label}-${width}.png`})};
 await check('initial');await shoot('board');
 assert.equal(await count('button[data-case]'),12);
 assert.doesNotMatch(await p.textContent('#comparison'),/\b(?:undefined|NaN)\b/);
 assert.equal(await count('#cmp-verdicts .opinion'),3);
 assert.match(await p.textContent('#cmp-verdicts'), /I would prioritize RangeSwap/);
 assert.match(await p.innerText('#cmp-lead'),/6 of 22/);
 assert.equal(await p.locator('#comparison .cmp-votes').first().evaluate(el=>[...el.querySelectorAll('td:not(:first-child)')].every(x=>x.scrollWidth<=x.clientWidth+1)),true);
 
 assert.equal(await count('#cmp-notes .opinion'),3);
 assert.equal(await count('#comparison nav'),0);
 assert.equal(await count('nav a[href="#comparison"]'),1);
 assert.equal(await p.locator('[id]').evaluateAll(nodes=>new Set(nodes.map(x=>x.id)).size===nodes.length),true);
 assert.equal(await p.locator('a[href^="#"]').evaluateAll(anchors=>anchors.every(x=>!!document.getElementById(x.hash.slice(1)))),true);
 for(const link of await p.locator('#cmp-files a').evaluateAll(as=>as.map(x=>x.href)))assert.ok(existsSync(fileURLToPath(link)));
 for(const tab of ['outcomes','speed','cost','gates','scores']){
  await p.locator('.cmp-switch [data-panel="'+tab+'"]').click();
  assert.ok(await p.isVisible('#cmp-'+tab));
  if(tab==='outcomes'){
    await p.locator('[data-step="3"]').click();
    assert.match(await p.innerText('#cmp-stage'),/56,013/);
    assert.equal(await count('.cmp-table-journey tbody tr'),22);
  }
  if(tab==='cost'){
    await p.locator('#cmp-wallet').press('ArrowRight');
    assert.match(await p.innerText('#cmp-estimate'),/7.218/);
    await p.locator('#cmp-wallet').press('Home');await shoot('cost');
  }
  await p.evaluate(()=>document.querySelectorAll('#comparison details').forEach(e=>e.open=true));
  await check(tab);
  await p.evaluate(()=>document.querySelectorAll('#comparison details').forEach(e=>e.open=false));
 }
 await p.check('#cmp-diff');assert.equal(await count('button[data-case]'),4);
 await p.locator('button[data-case="C03"]').press('Enter');
 assert.match(await p.innerText('#cmp-single'),/24-hour/);
 await p.uncheck('#cmp-diff');
 for(const who of ['astra','fable','neon','none','all']){
  await p.selectOption('#voices',who);
  assert.equal(await count('#cmp-notes .opinion'),who==='none'?0:who==='all'?3:1);
  if(who==='none'){
    assert.equal(await count('#comparison .opinion'),0);
    assert.equal(await count('#comparison .cmp-rail'),0);
    assert.doesNotMatch(await p.innerText('#cmp-scores'),/Partial index/);
    assert.equal(await count('.notes:visible'),0);
  }
  assert.match(await p.innerText('#cmp-overview'),/71.54/);
  await check(who);
 }
 for(const id of ['C02','C09','C10','C11','C12']){
    await p.locator('#cmp-'+id).press('Space');
    assert.match(await p.innerText('#cmp-single'),new RegExp(id));
    await check(id);
 }
 await p.locator('#cmp-overview [data-panel=speed]').click();
 assert.ok(await p.isVisible('#cmp-speed'));
 await p.goto(url+'#cmp-C05');
 assert.match(await p.innerText('#cmp-single'),/Published upgrade/);
 assert.ok(await count('#graph .node')>4);
 await p.click('#listBtn');await p.click('#graphBtn');
 if(width===1280){
   await p.pdf({path:'qa/print.pdf',printBackground:true,preferCSSPageSize:true});
   const copy=readFileSync(process.argv[2],'utf8').replace('I would prioritize RangeSwap','<img src=x onerror=alert(1)> I would prioritize RangeSwap');
   assert.notEqual(copy,readFileSync(process.argv[2],'utf8'));
   await p.goto('about:blank');
   await p.setContent(copy);
   assert.equal(await count('#cmp-verdicts img'),0);
   assert.match(await p.textContent('#cmp-verdicts'),/<img src=/);
 }
 sizes.push(width);console.log('exercised',width);await p.close();
 }
} finally {
 await browser.close();
 writeFileSync('qa/browser.json',JSON.stringify({sha,sizes,errors},null,2)+'\n');
 console.log('errors',errors.length,JSON.stringify(errors.slice(0,5)));
}
assert.equal(errors.length,0);
