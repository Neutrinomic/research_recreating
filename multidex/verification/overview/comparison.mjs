import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from '../../exchange/test/node_modules/playwright-core/index.mjs';
import {readFileSync} from 'node:fs';
const path=new URL('../../info/index.html',import.meta.url);
// The presentation can evolve independently of the frozen r1 inputs and assessments.
const html=readFileSync(path,'utf8');
const payload=html.match(/<script type="application\/json" id="cmp-data">(.*?)<\/script>/s)[1];
assert.equal(createHash('sha256').update(payload).digest('hex'),
 '4e99041f2d20652563b7a298a4475dd2b8abe44a4f9e9372fce582ad31556e87');
const {detail,overview}=JSON.parse(payload);
const snapshot=JSON.parse(html.match(/<script id="snapshot" type="application\/json">(.*?)<\/script>/s)[1]);
const files=[...new Set(snapshot.cases.flatMap(r=>r.upstream.split(',')))].filter(f=>f.startsWith('tests/'));
assert.deepEqual([files.length,...['.test.mo','.sh','.test.mjs'].map(s=>files.filter(f=>f.endsWith(s)).length)],
 [151,25,117,8]);
assert.ok(files.includes('tests/smoke/fuel-banner-breakpoint.mjs'));
const paired=detail.rows.filter(r=>r.paired);
const shared=paired.filter(r=>r.medians.A===5&&r.medians.B===5);
const weight=rows=>rows.reduce((n,r)=>n+r.weight,0);
assert.deepEqual([paired.length,weight(paired),shared.length,weight(shared)],[10,66.5,7,51.5]);
assert.equal(detail.rows.filter(r=>r.critical&&!r.paired).length,5);
for(const side of ['A','B']){
 const sum=paired.reduce((n,r)=>n+r.medians[side]*r.weight,0);
 assert.ok(Math.abs(overview.primary.scores[side]-20*sum/weight(paired))<1e-10);
}
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const errors=[];
try{
 const page=await browser.newPage({offline:true,reducedMotion:'reduce'});
 page.setDefaultTimeout(4500);
 page.on('pageerror',e=>errors.push(String(e)));
 page.on('request',r=>{if(!r.url().startsWith('file:')&&!r.url().startsWith('data:'))errors.push(r.url())});
 const el=s=>page.locator(s);
 const visit=async k=>{await el('#cmp-nav a[href="#cmp-'+k+'"]').click();await el('#cmp-'+k).waitFor({state:'visible'})};
 await page.goto(path.href+'#comparison');
 await page.evaluate(()=>document.fonts.ready);
 const stats=await page.evaluate(()=>{
  const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);
  const links=[...document.querySelectorAll('#comparison a')];
  return {duplicates:ids.filter((id,i)=>i!==ids.indexOf(id)),absent:links.filter(a=>!a.hash||!document.getElementById(a.hash.slice(1))).map(a=>a.hash),links:links.length};
 });
 assert.deepEqual(stats.duplicates,[]);assert.deepEqual(stats.absent,[]);
 assert.equal(await el('#cmp-nav a').count(),7);
 const categoryIds=()=>el('#cmp-overview [data-category]').evaluateAll(xs=>xs.map(x=>x.dataset.category).sort());
 const ids=overview.categories.map(c=>c.id);
 assert.deepEqual(await categoryIds(),ids);
 assert.equal(await el('#cmp-audit .cmp-cat[data-group]').count(),16);
 assert.equal(await el('#cmp-audit .cmp-track').count(),10);
 assert.equal(await el('#cmp-audit .cmp-na').count(),6);
 assert.equal(await el('#cmp-audit').evaluate(x=>x.open),false);
 assert.doesNotMatch(await el('#cmp-overview').innerText(),/87\.97|90\.98|5 → 5/);
 assert.match(await el('#cmp-depth .cmp-a.cmp-obs').innerText(),/No comparable formal/);
 const proof=await el('#cmp-depth .cmp-b.cmp-obs').innerText();
 for(const part of ['47 bounded TLA+','818','932','31,552','11 assumptions','10 remain unresolved'])assert.ok(proof.includes(part),part);
 for(const row of detail.rows.filter(r=>r.work)){
  const contents=await el('[data-criterion="'+row.id+'"]').textContent();
  assert.ok(contents.includes('Retest · '+row.oracle),row.id);
 }
 await el('#cmp-depth a[href="#cmp-original-tests"]').click();
 assert.match(await el('#cmp-original-tests').innerText(),/test_property_fuzz\.sh/);
 assert.ok((await el('#cmp-original-tests').innerText()).includes(files.length+' test files'));
 await visit('overview');
 await el('#cmp-depth a[href="#cmp-audit"]').click();
 assert.match(await el('#cmp-audit').innerText(),/77\.4%/);
 assert.match(await el('#cmp-audit').innerText(),/87\.97[\s\S]*90\.98/);
 await el('#cmp-audit [data-group="C04"]').click();
 assert.match(await el('#cmp-C04-controls').innerText(),/receipt verifier only/);
 await el('#cmp-C04-controls a[href="#cmp-depth"]').click();
 assert.ok(await el('#cmp-depth').isVisible());
 assert.equal(await el('#cmp-overview .opinion').count(),3);
 assert.equal(await el('#cmp-checks [data-criterion]').count(),16);
 assert.equal(await el('#cmp-journeys [data-journey]').count(),30);
 assert.equal(await el('#cmp-records [id^=cmp-ref-]').count(),162);
 assert.equal(await el('#cmp-upgrades details').count(),10);
 for(const name of ['Astra','Fable','Neon']){
  await el('#cmp-voice').selectOption(name);
  assert.equal(await el('#cmp-overview .opinion').count(),1);
  assert.equal(await el('#cmp-overview .opinion.'+name).count(),1);
  assert.equal(await el('#cmp-checks .opinion.'+name).count(),16);
 }
 await el('#cmp-voice').selectOption('facts');
 assert.deepEqual(await categoryIds(),ids);
 assert.equal(await el('#cmp-audit').count(),0);
 assert.equal(await el('#cmp-depth .cmp-b.cmp-obs').innerText(),proof);
 assert.equal(await el('#comparison .opinion,#comparison .cmp-track,#comparison .cmp-scorebox').count(),0);
 assert.match(await el('#cmp-overview').innerText(),/7.37 ms/);
 await el('#cmp-split').check();
 assert.equal(await el('#cmp-checks [data-criterion]:visible').count(),1);
 assert.equal(await el('#cmp-C01-backing').evaluate(x=>x.open),true);
 await el('#cmp-voice').selectOption('all');
 assert.match(await el('#cmp-C01-backing').innerText(),/U, 0, U/);
 assert.equal(await el('#cmp-C01-backing .opinion:visible').count(),3);
 await el('#cmp-split').uncheck();
 await visit('overview');
 await el('#cmp-audit > summary').click();
 await el('[data-group="C10"]').focus();await page.keyboard.press('Enter');
 assert.ok(await el('#cmp-C10-cycles').evaluate(x=>x.open));
 await el('#cmp-C10-cycles .cmp-obs summary').first().click();
 await el('#cmp-C10-cycles a[href="#cmp-ref-e-base-A-1"]').first().click();
 assert.ok(await el('#cmp-ref-e-base-A-1').evaluate(x=>x.open));
 await el('#cmp-lookup').fill('e-base-A-1');assert.equal(await el('#cmp-records [id^=cmp-ref-]:visible').count(),1);
 await el('#cmp-which').selectOption('B');assert.equal(await el('#cmp-records [id^=cmp-ref-]:visible').count(),0);
 await page.goBack();await el('#cmp-C10-cycles').waitFor();
 await visit('journeys');
 await el('#cmp-role').selectOption('Borrower');assert.equal(await el('#cmp-journeys [data-journey]:visible').count(),3);
 await el('#cmp-rel').selectOption('absent');assert.equal(await el('#cmp-journeys [data-journey]:visible').count(),2);
 await el('#cmp-role').selectOption('all');await el('#cmp-rel').selectOption('all');
 await el('#cmp-query').fill('R-03');assert.equal(await el('#cmp-journeys [data-journey]:visible').count(),1);
 await el('#cmp-query').fill('');
 await visit('replay');
 for(const [i,t] of ['50 free','24.975 free','12.5125','37.4875 free'].entries()){
  await el('#cmp-replay .cmp-step').nth(i).click();assert.ok((await el('#cmp-replay .cmp-hideprint').innerText()).includes(t));
 }
 await visit('perf');
 for(const b of await el('#cmp-perf button[aria-expanded]').all())await b.click();
 assert.ok(await el('#cmp-perf figure').count()>=6);assert.ok(await el('#cmp-perf table').count()>=6);
 for(const k of ['cold','light','base','burst','growth','warm']){
  await el('#cmp-perf select').selectOption(k);
  assert.match(await el('#cmp-m-samples').innerText(),new RegExp(k+'-B-3'));
 }
 await el('#cmp-perf select').selectOption('base');
 await visit('records');await el('#cmp-which').selectOption('all');await el('#cmp-lookup').fill('');
 // Inspect all expandable material at narrow widths, not just the landing state.
 await page.evaluate(()=>document.querySelectorAll('#comparison details').forEach(x=>x.open=true));
 for(const width of [320,390,701,728,901,1024,1360]){
  await page.setViewportSize({width,height:865});
  for(const name of ['overview','checks','replay','journeys','perf','upgrades','records']){
   await visit(name);
   const failures=await page.evaluate(()=>{
    const x=[...document.querySelectorAll('#comparison *:not(svg *)')].filter(el=>el.closest('thead')?.clientWidth!==1&&el.clientWidth>10&&el.scrollWidth>el.clientWidth+2&&el.getBoundingClientRect().width);
    if(document.documentElement.scrollWidth>window.innerWidth)x.push(document.documentElement);
    return x.slice(0,5).map(el=>[el.tagName,el.className,el.scrollWidth-el.clientWidth,el.innerText?.slice(0,30)]);
   });assert.deepEqual(failures,[],width+' px '+name+' '+JSON.stringify(failures));
  }
 }
 await visit('checks');await el('#cmp-C01-backing [data-road]').click();
 assert.equal(await el('#node-funds').getAttribute('aria-pressed'),'true');
 await page.goto(path.href+'#cmp-C02-fees');
 assert.ok(await el('#cmp-C02-fees').evaluate(x=>x.open));
 await el('#cmp-voice').selectOption('facts');
 await el('#cmp-split').check();
 await page.evaluate(()=>dispatchEvent(new Event('beforeprint')));
 assert.equal(await el('#comparison .cmp-page[hidden]').count(),0);
 assert.equal(await el('#cmp-checks .opinion').count(),48);
 assert.equal(await el('#comparison details:not([open])').count(),0);
 await page.evaluate(()=>dispatchEvent(new Event('afterprint')));
 assert.equal(await el('#comparison .opinion').count(),0);
 assert.equal(await el('#cmp-checks [data-criterion]:visible').count(),1);
 const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});assert.ok(pdf.length>100000);
 // Test literal rendering and script embedding on a disposable in-memory copy.
 const mock=html.replace(/(<script type="application\/json" id="cmp-data">)(.*?)(<\/script>)/s,(_,start,payload,end)=>{
  const data=JSON.parse(payload);
  data.detail.voices.Astra.verdict='</script><img src=x onerror=alert(1)> & text';
  return start+JSON.stringify(data).replaceAll('<','\\u003c')+end;
 });
 await page.goto('about:blank');await page.setContent(mock);
 assert.match(await el('#cmp-overview .Astra').textContent(),/<img src=x/);
 assert.equal(await el('#cmp-overview img').count(),0);
 assert.deepEqual(errors,[]);
 console.log('PASS offline comparison · '+stats.links+' references · 7 views × 7 widths · keyboard, voice, dissent, history, journey and evidence filters · 6 workloads · replay · roadmap · expanded print · markup injection · no external requests');
}finally{await browser.close()}
