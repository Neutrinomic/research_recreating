// From multidex/ after npm ci --ignore-scripts --prefix test and cdk-rsx build.
// Configure CHROMIUM_PATH and PLAYWRIGHT_PATH as for ../client/smoke.mjs.
// On NixOS export POCKET_IC_LIBRARY_PATH="$LD_LIBRARY_PATH" first.
// POCKET_IC_BIN=$(command -v pocket-ic) cdk-rsx test --artifact artifacts/multidex.manifest.json \
//   --scenario test/portfolio.mjs --output "$(mktemp -d)/account.json"
// Routes pass through the real in-memory HTTP handler and installed Wire canister.
// The browser never contacts an external host. No web server is started.
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createRequire} from 'node:module';
import {gateway,handler} from '../../multidex/test/demo.mjs';

export const args = () => [null];
const base = 'http://127.0.0.1:4173';
const U = 100000000n;
export async function seed(ctx) {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright-core');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-dev-shm-usage','--disable-background-networking']});
  const page = await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(7500);
  const api = gateway(ctx), serve = handler(api);
  const calls = [], errors = [];
  let loseReply = false;
  page.on('pageerror',err => errors.push(err.message));
  await page.route('**/*',async route => {
    const source = route.request(), url = new URL(source.url());
    if (url.origin !== base) return route.abort();
    const body = source.postDataBuffer();
    const req = Object.assign(Readable.from(body ? [body] : []),{
      url:url.pathname + url.search, method:source.method(), socket:{localPort:4173},
      headers:{host:url.host,...source.headers()},
    });
    const res = {
      headers:{},statusCode:200,
      setHeader(k,v){ this.headers[k] = v; },
      end(data){ this.body=data; },
    };
    await serve(req,res);
    if (url.pathname === '/api/action') {
      calls.push(source.postDataJSON());
      if (!req.headers['x-demo-session']) errors.push('Action without a session');
      if (loseReply) {
        loseReply = false;
        return route.abort('failed');
      }
    }
    if (res.statusCode !== 200 && url.pathname !== '/favicon.ico') {
      errors.push(req.url + ' ' + res.statusCode + ' ' + res.body);
    }
    return route.fulfill({headers:res.headers,body:res.body,status:res.statusCode});
  });
  const button = name => page.getByRole('button',{name,exact:true});
  const form = label => page.getByRole('form',{name:label,exact:true});
  const query = (method,...args) => api({user:'Alice',method,args});
  const ready = async () => {
    await page.waitForFunction(() => !document.getElementById('content').hasAttribute('aria-busy')
      && !document.getElementById('user').disabled);
    assert.deepEqual(errors,[]);
    assert.equal(await page.locator('#offline').innerText(),'');
  };
  const nav = async name => {
    await page.locator('#sections').getByText(name,{exact:true}).click();
    await page.locator('#sections [aria-current]').filter({hasText:name}).waitFor();
    await ready();
  };
  const review = async (label, fields = {}) => {
    const f = form(label);
    for (const [name,text] of Object.entries(fields)) {
      const field = f.locator('[name="' + name + '"]');
      if (typeof text === 'number') await field.selectOption(String(text));
      else await field.fill(text);
    }
    await f.getByRole('button',{name:label, exact:true}).click();
  };
  const accept = async method => {
    await page.waitForFunction(() => document.getElementById('confirm')?.offsetWidth ||
      !document.getElementById('modal-error').hidden || document.querySelector('#notice.error:not([hidden])'));
    assert.equal(await page.locator('#confirm').isVisible(),true,await page.locator('body').innerText());
    const ack = page.locator('dialog input[type=checkbox]');
    if (await ack.count()) await ack.check();
    await page.locator('#confirm').click();
    await ready();
    assert.equal(calls.at(-1)?.method,method);
    assert.equal(await page.locator('#notice.error').count(),0,await page.locator('#notice').innerText());
  };
  const advance = async seconds => {
    await button('Operator').click();
    await review('Advance clock',{sec:seconds});
    await accept('advance');
  };
  const tick = async () => {
    await button('Operator').click();
    await review('Tick SOL market');
    await accept('tick_market');
  };
  const viewport = async () => {
    for (const width of [320,375,720,1024,1280]) {
      await page.setViewportSize({width,height:940});
      const extra = await page.evaluate(() => document.body.scrollWidth-innerWidth);
      assert.ok(extra <= 0, page.url() + ' overflow of ' + extra + 'px at ' + width);
    }
  };

  try {
    await page.goto(base + '/portfolio.html?user=Alice');
    await ready();
    await viewport();
    await nav('Deposit');
    await button('Request verification').click();
    await page.keyboard.press('Escape');
    assert.equal(calls.length,0);
    await button('Request verification').click();
    await accept('request_verification');
    await button('Cancel ticket').click();
    await accept('cancel_verification');
    await button('Request verification').click();
    await accept('request_verification');
    await button('Attest as operator').click();
    await button('Confirm').click();
    assert.equal(calls.length,3,'consent required for permanent binding');
    await accept('attest_simulated');
    await review('Review deposit',{quantity:'2000.000000001'});
    assert.equal(await page.locator('dialog').isVisible(),false,'ninth decimal rejected');
    await review('Review deposit',{quantity:'2000.00000001'});
    loseReply = true;
    await button('Confirm').click();
    await ready();
    const first = calls.at(-1);
    assert.equal(first.args[1],'200000000001');
    await page.reload();
    await ready();
    assert.equal(calls.length,5,'reload made no writes');
    await page.selectOption('#user','Bo');
    await ready();
    assert.equal(await page.locator('#pending').isVisible(),false);
    assert.equal(await button('Request verification').isVisible(),true);
    await page.selectOption('#user','Alice');
    await ready();
    await button('Review original request').click();
    await accept('simulate_deposit');
    assert.deepEqual(calls.at(-1),first,'retry reuses the exact instruction');
    assert.equal((await query('funding_status')).receipts.length,1);
    assert.equal((await query('state',0)).cash,0n);
    await button('Finalize deposits').click();
    await accept('confirm_deposits');
    assert.equal((await query('state',0)).cash,0n);
    await button('Claim 2000.00000001 ICPUSD').click();
    await accept('claim_deposit');
    assert.equal((await query('state',0)).cash,2000n*U+1n);
    await viewport();
    await nav('Wallet');
    await review('Review withdrawal',{quantity:'.00000001'});
    await accept('withdraw');
    assert.equal((await query('state',0)).cash,2000n*U);
    await viewport();
    await nav('Swap');
    await review('Preview swap',{amount:'25',floor:'0.24'});
    await accept('prepare_swap');
    assert.equal((await query('swap_state')).escrow[0],0n);
    await review('Review execution');
    await accept('confirm_swap');
    assert.equal((await query('swap_state')).escrow[0],25n*U);
    await tick();
    const fill = (await query('swap_state')).receipts[0];
    assert.equal(fill.status,3);
    assert.ok(fill.received>=24000000n);
    await viewport();
    await nav('LP vault');
    await review('Preview deposit',{cash:'1000'});
    await accept('deposit_lp');
    assert.equal((await query('state',0)).held_cash,1000n*U);
    await tick();
    assert.ok((await query('lp_state')).shares>0n);
    await review('Preview redemption',{shares:'50'});
    await accept('withdraw_lp');
    await tick();
    assert.ok((await query('lp_state')).requests.some(r=>r.status===3));
    await viewport();
    await nav('Insurance');
    await review('Preview stake',{amount:'100'});
    await accept('stake_insurance');
    await review('Preview payout',{amount:'50'});
    await page.locator('#notice.error').waitFor();
    assert.match(await page.locator('#notice').innerText(),/cooldown/i);
    await advance(600);
    await advance(1);
    await review('Preview payout',{amount:'50'});
    await accept('unstake_insurance');
    assert.equal((await query('insurance_state','0','0')).shares,50n*U);
    await viewport();
    await nav('Positions');
    await button('Create pool').click();
    await accept('margin_create');
    await review('Review transfer',{amount:'50'});
    await accept('margin_fund');
    await review('Preview order',{qty:'0.2'});
    await page.locator('#notice.error').waitFor();
    assert.match(await page.locator('#notice').innerText(),/fresh mark/);
    assert.equal((await query('margin_state')).pools[0].cash,50n*U);
    await tick();
    await review('Preview order',{qty:'0.2'});
    await accept('margin_open');
    await tick();
    assert.equal((await query('margin_state')).pools[0].size,20000000n);
    await review('Review close');
    await accept('margin_close');
    await tick();
    assert.equal((await query('margin_state')).pools[0].size,0n);
    await viewport();
    await nav('Overview');
    await viewport();
    assert.deepEqual(errors,[]);
    return {views:7, widths:5, updates:calls.length, retry:'Exact instruction after committed deposit with a lost reply'};
  } catch (error) {
    console.error(await page.locator('body').innerText(),errors,calls.at(-1));
    throw error;
  } finally { await browser.close(); }
}
