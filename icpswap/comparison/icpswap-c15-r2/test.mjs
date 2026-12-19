// Pass absolute paths to reviewed Playwright Core and Chrome installations.
// Offline only. Optional screenshots are written to an existing scratch directory.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_CORE).href);
const url=new URL('../../info/index.html',import.meta.url).href;
const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,
  args:['--disable-background-networking','--disable-sync','--no-first-run']});
const errors=[];
try {
 for(const width of [1280,375,720,941,1101,320]){
  const p=await browser.newPage({viewport:{width,height:960},offline:true,reducedMotion:'reduce'});
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.setDefaultTimeout(4500);
  const el=s=>p.locator(s);
  const select=key=>el('.cmp-switch [data-panel="'+key+'"]').click();
  async function check(label){
   const overflow=await p.evaluate(()=>{
    const nodes=[document.documentElement,document.querySelector('.top .wrap'),
       ...document.querySelectorAll('#comparison :is(td,th,aside,button,.cmp-panel,.cmp-dossier)')];
    return nodes.filter(x=>x.scrollWidth>x.clientWidth+2).map(x=>[x.tagName,x.className,x.scrollWidth,x.clientWidth,x.textContent.slice(0,42)]);
   });
   if(overflow.length)errors.push([width,label,overflow.slice(0,3)]);
   assert.doesNotMatch(await el('#comparison').innerText(),/\b(?:undefined|NaN)\b/);
  }
  async function capture(label){
   if(process.env.SHOTS&&[1280,375].includes(width))
    await el('#comparison').screenshot({path:join(process.env.SHOTS,label+'-'+width+'.png')});
  }
  await p.goto(url+'#comparison');
  assert.ok(await el('#cmp-formal').isVisible());
  const audit=await p.evaluate(()=>JSON.parse(document.getElementById('cmp-data').textContent).audit);
  assert.deepEqual(audit.missing,[]);
  assert.deepEqual(audit.reviews.map(r=>r.name),['Astra','Fable','Neon']);
  assert.deepEqual(audit.reviews.map(r=>r.votes.V[1]),[3,3,1]);
  assert.deepEqual(audit.reviews.map(r=>r.votes.U[1]),[null,2,0]);
  assert.deepEqual(audit.levels,{P:[0,3],V:[0,null],S:[0,2],D:[0,2],H:[0,2],U:[0,null],R:[0,2]});
  assert.match(await el('#cmp-formal').innerText(),/3 reviewers · 5 claims agreed · 2 disputed/);
  assert.match(await el('#cmp-proofdetail .cmp-follow').innerText(),/7 → 6/);
  assert.match(await el('#cmp-proofdetail').innerText(),/985 held/);
  await el('#cmp-proofdetail [data-mutation=guarded]').click();
  assert.match(await el('#cmp-proofdetail .cmp-trace').innerText(),/Spend blocked/);
  assert.doesNotMatch(await el('#cmp-proofdetail .cmp-trace').innerText(),/984 held/);
  await el('#cmp-proofdetail [data-mutation=altered]').click();
  assert.match(await el('#cmp-proofdetail .cmp-trace').innerText(),/984 held/);
  assert.equal(await el('[id]').evaluateAll(nodes=>new Set(nodes.map(x=>x.id)).size===nodes.length),true);
  assert.ok(await el('a[href^="#"]').evaluateAll(anchors=>anchors.every(x=>!!document.getElementById(x.hash.slice(1)))));
  await capture('formal');
  await el('[data-follow="U"]').click();
  assert.match(await el('#cmp-proofdetail .cmp-follow').innerText(),/25 states/);
  assert.ok(await el('#cmp-proofdetail .cmp-follow').evaluate(n=>n===document.activeElement));
  await el('[data-follow="V"]').click();
  assert.match(await el('#cmp-proofdetail .cmp-follow').innerText(),/7 → 6/);
  for(const key of 'PVSDHUR'){
   await el('.cmp-screen [data-proof="'+key+'"]').press('Enter');
   assert.match(await el('#cmp-proofdetail').innerText(),/Deliberate fault/);
   await el('#cmp-formal details').evaluateAll(nodes=>nodes.forEach(n=>n.open=true));
   await check(key);
   for(const link of await el('#cmp-proofdetail a').evaluateAll(ns=>ns.map(n=>n.href)))
    assert.ok(existsSync(fileURLToPath(link)));
   await el('#cmp-formal details').evaluateAll(nodes=>nodes.forEach(n=>n.open=false));
  }
  await select('audit');await capture('audit');
  assert.equal(await el('#cmp-audit tbody tr').count(),12);
  await el('#cmp-audit [data-jump="C04"]').click();
  assert.match(await el('#cmp-single').innerText(),/Artifacts available/);
  await el('#cmp-single [data-jump="formal"]').click();
  assert.ok(await el('#cmp-formal').isVisible());
  for(const tab of ['audit','outcomes','speed','cost','gates','scores']){
   await select(tab);
   assert.ok(await el('#cmp-'+tab).isVisible());
   if(tab==='outcomes'){
    await el('[data-step="3"]').click();
    assert.match(await el('#cmp-stage').innerText(),/56,013/);
    assert.equal(await el('.cmp-table-journey tbody tr').count(),22);
   }
   if(tab==='cost'){
    await el('#cmp-wallet').press('ArrowRight');
    assert.match(await el('#cmp-estimate').innerText(),/7.218/);
   }
   await el('#comparison details').evaluateAll(nodes=>nodes.forEach(n=>n.open=true));
   await check(tab);
   await el('#comparison details').evaluateAll(nodes=>nodes.forEach(n=>n.open=false));
  }
  await el('#cmp-diff').check();
  assert.equal(await el('[data-case]').count(),4);
  await el('#cmp-C03').press('Enter');
  assert.match(await el('#cmp-single').innerText(),/24-hour/);
  await el('#cmp-diff').uncheck();
  for(const who of ['astra','fable','neon','none','all']){
   await el('#voices').selectOption(who);
   const label=id=>el('.cmp-screen [data-proof="'+id+'"] .cmp-method').textContent();
   assert.equal(await label('V'),{astra:'3 Induction',fable:'3 Induction',neon:'1 Checked',none:'Induction',all:'Disputed'}[who]);
   assert.equal(await label('U'),{astra:'U · Open',fable:'2 Bounded',neon:'0 No record',none:'Partial',all:'Disputed'}[who]);
   const count=who==='none'?0:who==='all'?3:1;
   assert.equal(await el('#cmp-notes .opinion').count(),count);
   const current=await p.evaluate(()=>JSON.parse(document.getElementById('cmp-data').textContent).audit.reviews);
   const authors=who==='none'?[]:current.filter(x=>who==='all'||x.name.toLowerCase()===who);
   assert.equal(await el('#cmp-formal .opinion').count(),authors.length);
   assert.equal(await el('#cmp-audit .opinion').count(),authors.length);
   if(who==='none'){
    assert.equal(await el('#comparison .opinion,#comparison .cmp-rail,#comparison .cmp-weight').count(),0);
    assert.doesNotMatch(await el('#cmp-scores').innerText(),/Historical partial index/);
    assert.doesNotMatch(await el('#cmp-formal').textContent(),/3\/5|4\/5|individual judgments/i);
   }
   await check(who);
  }
  for(const id of ['C02','C09','C10','C11','C12']){
    await el('#cmp-'+id).press('Space');
    assert.match(await el('#cmp-single').innerText(),new RegExp(id));
    await check(id);
  }
  await p.goto(url+'#cmp-proof-U');
  await el('#cmp-proofdetail').getByText(/Was the payment/).waitFor();
  assert.match(await el('#cmp-proofdetail .cmp-follow').innerText(),/25 states/);
  assert.match(await el('#cmp-proofdetail .cmp-follow').innerText(),/all 4 faults/);
  await p.goto(url+'#cmp-C05');
  await el('#cmp-single').getByText(/Published upgrade/).waitFor();
  assert.ok(await el('#graph .node').count()>4);
  await el('#listBtn').click();await el('#graphBtn').click();
  if(width===1280){
   await p.emulateMedia({media:'print'});
   assert.equal(await el('#cmp-formal .cmp-print article:visible').count(),7);
   assert.equal(await el('#cmp-scores .cmp-print article:visible').count(),12);
   await p.pdf({printBackground:true,preferCSSPageSize:true});
  }
  console.log('Checked',width);await p.close();
 }
} finally {
 await browser.close();
 if(errors.length)console.error(errors.slice(0,5));
}
assert.deepEqual(errors,[]);
