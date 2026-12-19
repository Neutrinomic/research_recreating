// Optional browser regression test. Set PLAYWRIGHT_PATH and CHROMIUM_PATH for
// a local playwright-core and Chromium installation. No server is started.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
  args:['--disable-dev-shm-usage','--disable-background-networking']});
const page = await browser.newPage({viewport:{width:1366,height:900}});
const errors = [], sent = [];
const url = 'http://127.0.0.1:4173/';
page.setDefaultTimeout(4000);
page.on('pageerror', e => errors.push(e.message));
const defaults = {
  mode:0,round:'0',phase:1,now:'100',end:'0',mark:'10000000000',member:false,player:0,cash:'0',sol:'0',
  held_cash:'0',held_sol:'0',retired:'0',allowance:'10000000000000',maker_bps10:50,taker_bps10:100,
  level:0,score:'0',orders:[],book:[],standings:[],trades:[]
};
const open = {...defaults}, ranked = {...defaults,mode:1,round:'1',phase:0,allowance:'0'};
let fail = false, session = 'local-installation-A';
const assets = {'/':['index.html','text/html'], '/styles.css':['styles.css','text/css'], '/app.js':['app.js','text/javascript']};
await page.route('**/*',async route => {
  const request = route.request(), address = new URL(request.url());
  const path = address.pathname;
  const headers = {'X-Demo-Session':session, 'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'"};
  if (assets[path]) {
    const [file, contentType] = assets[path];
    return route.fulfill({headers,contentType, body:await readFile(new URL(file,import.meta.url))});
  }
  if (path === '/api/state') {
    const p = address.searchParams;
    return route.fulfill({headers,json:p.get('mode') === '1' ? ranked : p.get('user') === 'Alice' ? open : defaults});
  }
  if (request.headers()['x-demo-session'] !== session) errors.push('session not pinned');
  const body = request.postDataJSON();
  if (path === '/api/query') return route.fulfill({headers,json:body.method === 'clock_ns' ? '100123000000' : []});
  sent.push(body);
  if (fail) return route.fulfill({headers,status:503,json:{message:'outcome unknown'}});
  return route.fulfill({headers,json:{code:0,message:'Accepted.',handle:'1'}});
});
const click = selector => page.click(selector);
const ready = () => page.waitForFunction(() => document.getElementById('connection').textContent === 'Simulation' && !document.getElementById('user').disabled);
const confirm = async () => { await click('#confirm'); await ready(); return sent.at(-1); };
async function viewport(width) {
  await page.setViewportSize({width,height:900});
  const excess = await page.evaluate(() => document.body.scrollWidth - innerWidth);
  assert.ok(excess <= 0, `layout overflowed by ${excess}px at ${width}px`);
}
try {
  await page.goto(url);
  await ready();
  assert.equal(await page.textContent('#primary'),'Claim 250 ICPUSD');
  for (const width of [320,375,430,700,780,840,910,1024,1366]) await viewport(width);
  await click('#primary');
  assert.equal(sent.length,0);
  Object.assign(open,{member:true,player:1,cash:'25000000000',allowance:'9975000000000'});
  assert.deepEqual(await confirm(),{user:'Alice',method:'claim_open',args:[]});
  await page.fill('#price','101');
  await page.fill('#size','2.000000001');
  assert.equal(await page.isDisabled('#review'),true);
  await page.fill('#size','2');
  assert.equal(await page.textContent('#hold'),'202.202 ICPUSD');
  await click('#review');
  assert.equal(sent.length,1);
  fail = true;
  const first = await confirm();
  assert.equal(first.method,'place');
  assert.match(first.args[2],/^[1-9]\d*$/);
  assert.deepEqual(first.args,[0,'0',first.args[2],0,'200000000','10100000000']);
  await page.reload();
  await ready();
  assert.equal(sent.length,2);
  assert.ok(await page.isDisabled('#review'));
  await click('#retry');
  fail = false;
  const order = {id:'1',key:first.args[2],side:0,price:'10100000000',quantity:'200000000',filled:'0',
    remaining:'200000000',fee:'0',created:'100',status:1,deadline_ns:'0',kind:0};
  Object.assign(open,{orders:[order],held_cash:'20220200000'});
  assert.deepEqual(await confirm(),first);
  assert.equal(await page.textContent('#cash'),'47.798');
  assert.match(await page.textContent('#records'),/Sealed 3s/);
  await click('#controls');
  await click('summary');
  await click('#advance button');
  open.now = '103';
  assert.deepEqual((await confirm()).args,[3]);
  await click('[data-cancel]');
  order.status = 4;
  open.held_cash = '0';
  assert.deepEqual((await confirm()).args,[0,'0','1']);
  await page.selectOption('#expiry','30');
  await page.fill('#size','1');
  await click('#review');
  assert.equal((await confirm()).args[6],'130123000000');
  await page.selectOption('#kind','2');
  await page.selectOption('#expiry','0');
  await page.fill('#size','1');
  await click('#review');
  const immediate = await confirm();
  assert.equal(immediate.method,'place_immediate');
  assert.deepEqual(immediate.args.slice(-3),['10500000000','0',true]);
  await click('#manage');
  await page.selectOption('#asset','1');
  await page.fill('#amount','1.00000001');
  await click('#movement button');
  open.sol = '100000001';
  open.book = [{price:'9900000000',side:0,quantity:'100000000'},{price:'9900000000',side:0,quantity:'200000000'}];
  assert.deepEqual((await confirm()).args.slice(0,2),[1,'100000001']);
  assert.match(await page.textContent('#bids'),/3\.00/);
  await click('#bids .level');
  assert.equal(await page.getAttribute('#sell','aria-pressed'),'true');
  await click('[data-pct="100"]');
  assert.equal(await page.inputValue('#size'),'1.00000001');
  await page.selectOption('#user','Bo');
  await ready();
  assert.equal(await page.inputValue('#size'),'');
  assert.equal(await page.textContent('#cash'),'0.00');
  assert.match(await page.getAttribute('#account-link','href'),/user=Bo/);
  await click('#ranked');
  await ready();
  assert.equal(await page.textContent('#primary'),'Join round');
  await click('#primary');
  ranked.member = true;
  ranked.player = 1;
  ranked.standings = [{player:1,score:'0',rank:0}];
  assert.deepEqual(await confirm(),{user:'Bo',method:'join_round',args:['1']});
  await viewport(375);
  await click('#controls');
  await click('#start button');
  Object.assign(ranked,{phase:1,end:'400',cash:'25000000000'});
  assert.deepEqual((await confirm()).args,['1',300]);
  await click('#manage');
  assert.equal(await page.locator('#asset').count(),0);
  await page.fill('#amount','10');
  await click('#movement button');
  assert.deepEqual((await confirm()).args.slice(0,4),[1,'1',0,'1000000000']);
  await click('#controls');
  await page.fill('#tick-input','103.25');
  await click('#tick button');
  ranked.mark = '10325000000';
  assert.deepEqual((await confirm()).args,[1,'1',ranked.mark]);
  await click('#controls');
  await click('summary');
  await click('#cutoff');
  ranked.phase = 2;
  ranked.now = '400';
  assert.deepEqual((await confirm()).args,[300]);
  assert.ok(await page.isDisabled('#review'));
  await click('#controls');
  await click('#finalize');
  ranked.phase = 3;
  assert.deepEqual((await confirm()).args,['1',ranked.mark]);
  await click('#controls');
  await click('#next');
  ranked.round = '2';
  ranked.phase = 0;
  assert.deepEqual((await confirm()).args,['1']);
  await click('#open');
  await page.selectOption('#user','Alice');
  await ready();
  await click('#manage');
  await page.fill('#amount','10');
  await click('#movement button');
  fail = true;
  await confirm();
  session = 'local-installation-B';
  await page.reload();
  await ready();
  assert.equal(await page.locator('#retry').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Trade client fixture checks passed. Verified ' + sent.length + ' submissions, receipt recovery, session isolation and responsive widths.');
} finally {
  if (errors.length) console.error(errors);
  await browser.close();
}
