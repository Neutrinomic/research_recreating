// Open the standalone artifact offline in Chromium. No local or remote web server.
import assert from 'node:assert/strict';
import {chromium} from '../../exchange/test/node_modules/playwright-core/index.mjs';

const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const errors = [];
try {
  const page = await browser.newPage({offline:true, reducedMotion:'reduce'});
  page.setDefaultTimeout(4000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', r => {if (/^https?:/.test(r.url())) errors.push(r.url())});
  const get = selector => page.locator(selector);
  const close = async () => {
    await page.keyboard.press('Escape');
    assert.equal(await get('dialog').isVisible(), false);
  };
  await page.goto(new URL('../../info/index.html',import.meta.url).href);
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [320,360,390,600,700,701,728,900,901,1024,1180,1440]){
    await page.setViewportSize({width,height:800});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const overflow = await page.evaluate(()=>[...document.querySelectorAll('body *:not(svg *)')].filter(e=>
        e.clientWidth>10 && e.scrollWidth-e.clientWidth>2 && e.getBoundingClientRect().width
      ).map(e=>[e.tagName,e.className,e.scrollWidth-e.clientWidth]));
    assert.deepEqual(overflow,[],String(width)+' px '+JSON.stringify(overflow));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(await get('#wires path').count(),11);
    assert.equal(await get('.feature').count(),12);
    assert.ok(await get('#print svg').isVisible());
    if(width===390){
      await get('#menu').click();
      await get('nav a[href="#safety"]').click();
      assert.equal(await get('nav').isVisible(),false);
      await get('.gate').first().click();
      assert.equal(await get('#items details[open]').count(),1);
      assert.ok(await page.evaluate(()=>document.querySelector('dialog').scrollWidth<=innerWidth));
      await close();
    }
  }
  assert.equal(await get('#reviewGrid article').count(),19);
  for(const [key,n] of Object.entries({verified:24,exchange:36,play:29,open:17})){
    await get('[data-status="'+key+'"]').click();
    assert.equal(await get('#items details').count(),n);
    await close();
  }
  const ids=new Set();
  for(const node of await get('.node').all()){
    await node.hover();
    await get('#tip').waitFor({state:'visible'});
    await node.click();
    assert.equal(await node.getAttribute('aria-pressed'),'true');
    await get('#browseNode').click();
    if(await node.getAttribute('id')==='node-prod'){
      assert.equal(await get('#items .source').count(),6);
    }else{
      const names=await get('#items summary .mono').allTextContents();
      names.forEach(name=>{assert.ok(!ids.has(name));ids.add(name)});
    }
    await close();
  }
  assert.equal(ids.size,106);
  await get('[data-mode="verified"]').click();
  assert.equal(await get('.node .exchange').count(),0);
  await get('[data-mode="mix"]').click();
  await get('#node-funds').focus();
  await page.keyboard.press('Enter');
  assert.match(await get('#mapInfo').textContent(),/7 unresolved/);
  await get('[data-all]').click();
  await get('#search').fill('R-03');
  assert.ok(await get('#items details[open]').count());
  await get('#status').selectOption('open');
  assert.match(await get('#items').textContent(),/No matching/);
  await close();
  await get('#unfinished').click();
  assert.equal(await get('#items details').count(),82);
  await close();
  let total=0;
  for(const btn of await get('#versions button').all()){
    await btn.click();
    await get('#versionLogs').click();
    const n=await get('.record').count();
    assert.ok(n>0);
    total+=n;
    await close();
  }
  assert.equal(total,26);
  assert.equal(await get('#lanes details').count(),7);
  for(const [id,n] of Object.entries({traps:11,modelInfo:7,allLogs:120,sources:13,testInfo:3})){
    await get('#'+id).click();
    assert.equal(await get('#items > *').count(),n,id);
    await close();
  }
  await get('#rubric summary').click();
  assert.equal(await get('#criteria button').count(),9);
  await get('#criteria button').filter({hasText:'Operations'}).click();
  assert.equal(await get('#reviewGrid article').count(),1);
  await get('#topic').selectOption('Evolution');
  assert.equal(await get('#reviewGrid article').count(),3);
  await get('#people button').filter({hasText:'Fable'}).click();
  assert.equal(await get('#reviewGrid article').count(),1);
  assert.match(await get('#reviewGrid').textContent(),/Fable/);
  const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true,path:process.env.REPORT_PDF});
  assert.ok(pdf.length>50000);
  assert.equal(await get('#reviewGrid article').count(),1);
  assert.deepEqual(errors,[]);
  console.log('PASS · offline · 12 widths · 106 unique cases · 14 source roots · 120 receipts · filters, hover, keyboard and print');
} finally {
  await browser.close();
}
