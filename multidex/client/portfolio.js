'use strict';

// This client is limited to the local, open-play venue. Every amount remains an
// integer string on the wire. The only Number conversions are small indices,
// percentages, clock offsets and presentation of a date.
const UNIT = 100000000n, NS = 1000000000n, MAX = (1n << 64n) - 1n;
const assets = ['ICPUSD', 'SOL', 'ICP', 'ETH', 'BTC'];
const $ = id => document.getElementById(id);
const dialog = $('dialog');
let active;

function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
function atoms(text, optional = false) {
  const clean = text.trim();
  if (optional && !clean) return '0';
  ensure(/^(?:[0-9]{1,12}(?:\.[0-9]{0,8})?|\.[0-9]{1,8})$/.test(clean),
    'Enter a plain amount with up to eight decimal places.');
  const [whole, fraction = ''] = clean.split('.');
  const x = BigInt(whole || '0') * UNIT + BigInt(fraction.padEnd(8, '0'));
  ensure(x <= MAX && (optional || x > 0n), 'Enter a positive amount within the supported range.');
  return String(x);
}
function fmt(value) {
  const n = BigInt(value), a = n < 0n ? -n : n;
  const tail = String(a % UNIT).padStart(8, '0').replace(/0+$/, '');
  return (n < 0n ? '−' : '') + String(a / UNIT) + (tail ? '.' + tail : '');
}
const units = (amount, asset = 0) => fmt(amount) + ' ' + assets[asset];
const health = n => BigInt(n) === MAX ? 'No debt' : fmt(n);
const when = ns => new Date(Number(BigInt(ns) / 1000000n)).toISOString().replace('T', ' ').replace('Z', ' UTC');
const ago = seconds => when(BigInt(seconds) * NS);
const bps = value => String(Math.floor(value / 10)) + (value % 10 ? '.' + value % 10 : '') + ' bps';
const positive = value => BigInt(value) > 0n;
const key = () => String(crypto.getRandomValues(new BigUint64Array(1))[0] || 1n);
const journal = v => 'mdx.open.v1.' + v.user;
const routes = new Set([...$('sections').children].map(a => a.hash).filter(Boolean));
const aliases = {'#deposit': '#account/deposit', '#earn': '#account/earn', '#wallet': '#account/wallet'};
const route = () => routes.has(location.hash) ? location.hash : aliases[location.hash] || '#account/overview';

function node(tag, css, ...children) {
  const n = document.createElement(tag);
  if (css) n.className = css;
  n.append(...children.filter(c => c != null));
  return n;
}
const paragraph = text => node('p', 'intro', text);
const hint = text => node('p', 'hint', text);
const caution = text => node('p', 'caution', text);
const actions = (...items) => node('div', 'row-actions', ...items);
const block = (title, ...items) => node('section', 'panel', node('h2', '', title), ...items);
const details = rows => node('dl', 'totals', ...rows.map(([k, v]) => node('div', '', node('dt', '', k), node('dd', '', v))));
const record = (title, rows, ...items) => node('article', '', node('h3', '', title), details(rows), ...items);
function historyBlock(title, records) {
  const section = block(title, records.length ? node('div', 'history', ...records) : hint('No activity yet.'));
  section.classList.add('span');
  return section;
}
function link(text, href) {
  const a = node('a', '', text);
  a.href = href;
  return a;
}
function button(text, fn, css = '') {
  const b = node('button', css, text);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function field(name, title, initial = '', placeholder = '0.00') {
  const input = node('input');
  Object.assign(input, {name, inputMode: 'decimal', value: initial, placeholder, maxLength: 21, autocomplete:'off'});
  return node('label', '', title, input);
}
function select(name, title, choices, initial = 0) {
  const s = node('select');
  s.name = name;
  for (const [value, text] of choices) s.add(new Option(text, String(value)));
  s.value = String(initial);
  return node('label', '', title, s);
}
const asset = (name, title, count = 2, initial = 0) =>
  select(name, title, assets.slice(0, count).map((text, i) => [i, text]), initial);
const slip = () => select('slip', 'Slippage per leg', [1,5,10,25].map(x => [x, x + '%']), 5);
function check(name, text) {
  const box = node('input');
  box.type = 'checkbox';
  box.name = name;
  return node('label', 'consent', box, text);
}
function form(v, label, fields, submit) {
  const go = node('button', 'primary', label);
  go.type = 'submit';
  const f = node('form', '', ...fields, go);
  f.setAttribute('aria-label', label);
  f.onsubmit = e => {
    e.preventDefault();
    reviewTask(v, () => submit(Object.fromEntries(new FormData(f))));
  };
  return f;
}
const action = (v, text, fn, style) => button(text, () => reviewTask(v, fn), style);
function notice(message = '', bad = false) {
  const n = $('notice');
  n.hidden = !message;
  n.classList.toggle('error', bad);
  n.textContent = message;
  if (message) n.focus();
}
function modal(title, ...body) {
  $('modal-error').hidden = true;
  $('modal-title').textContent = title;
  $('modal-content').replaceChildren(...body);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $('dismiss').focus();
}
function message(error) {
  if (dialog.open) {
    $('modal-error').textContent = error.message;
    $('modal-error').hidden = false;
  } else notice(error.message, true);
}
async function request(v, type, method, args) {
  const headers = {'Content-Type': 'application/json'};
  if (v.session) headers['X-Demo-Session'] = v.session;
  const response = await fetch('/api/' + type, {
    method: 'POST', headers, cache: 'no-store', signal: AbortSignal.timeout(15000),
    body: JSON.stringify({user:v.user, method, args}),
  });
  const result = await response.json();
  ensure(response.ok, result.message || 'The venue did not reply. Refresh and check your receipts.');
  const session = response.headers.get('X-Demo-Session');
  ensure(session && (!v.session || v.session === session), 'The local installation changed. Refresh first.');
  v.session = session;
  return result;
}
const query = (v, method, ...args) => request(v, 'query', method, args);
async function reviewTask(v, fn) {
  if (v !== active || v.reading || v.sending) return;
  if (v.pending) return notice('Resolve your earlier submission above before starting another action.', true);
  v.reading = true;
  try { await fn(); }
  catch (error) { if (v === active) message(error); }
  finally { v.reading = false; }
}
const operatorMethods = new Set(['tick_market','set_swap_mark','advance','attest_simulated']);
const actor = (v, method) => operatorMethods.has(method) ? 'Operator for ' + v.user : v.user;
function review(v, title, rows, method, args, warning, required = '') {
  if (v !== active || v.sending) return;
  const entry = {session:v.session, user:v.user, method, args, title, rows, warning, required};
  approval(v, entry, false);
}
function approval(v, entry, retry) {
  const consent = entry.required ? check('ack', entry.required) : null;
  const confirm = button(retry ? 'Retry original request' : 'Confirm', () => {
    if (v !== active || v.sending || !dialog.open) return;
    if (consent && !consent.querySelector('input').checked) return message(new Error('Read and accept the condition first.'));
    send(v, entry, retry);
  }, 'primary');
  confirm.id = 'confirm';
  modal(entry.title, node('p', 'dialog-context', 'Open play · ' + actor(v, entry.method) + ' · Local simulation'),
    details(entry.rows), paragraph(entry.warning), ...(consent ? [consent] : []), confirm);
}
async function send(v, entry, retry) {
  // Write the exact user-approved instruction before the first network send.
  // Never send on page load or infer success from a changed balance.
  try {
    ensure(v.session === entry.session && v.user === entry.user, 'That request belongs to a different account or installation.');
    sessionStorage.setItem(journal(v), JSON.stringify(entry));
  } catch (error) { message(new Error('Nothing sent. Cannot save approval. ' + error.message)); return; }
  v.sending = true;
  v.pending = entry;
  dialog.close();
  $('content').inert = true;
  $('operator').disabled = $('refresh').disabled = $('user').disabled = true;
  notice('Submitting ' + entry.title.toLowerCase() + '…');
  let summary, bad;
  try {
    const reply = await request(v, 'action', entry.method, entry.args);
    ensure(Number.isInteger(reply.code) && reply.code >= 0 && reply.code < 250, 'Outcome unavailable.');
    if (reply.code === 0 || !retry) {
      sessionStorage.removeItem(journal(v));
      v.pending = null;
    }
    bad = reply.code !== 0;
    summary = bad ? explain(reply.code, entry.method, reply.message) :
      entry.title + ' accepted. Check the latest balances and receipts below for settlement.';
    if (bad && retry) summary += ' The original result is still unconfirmed.';
  } catch {
    summary = 'Unconfirmed. Check the original request and receipt before trying again.';
    bad = true;
  }
  v.sending = false;
  $('refresh').disabled = $('user').disabled = false;
  await load(summary, bad);
}
function explain(code, method, fallback = '') {
  const common = {4:'Claim play funds first.', 5:'Check amount, minimum and price limits.',
    6:'Insufficient available funds or collateral.', 7:'Local capacity reached.',
    8:'That order or pool is unavailable.', 9:'Still locked. Check the simulation clock.',
    10:'Request key conflict. Refresh and check the existing receipt.', 12:'Play allowance exceeded.',
    13:'Already closed or no matching request.', 14:'Eligibility or concentration limit failed.',
    16:'Already filled.', 17:'A valid price is required. Publish a fresh mark in Operator.'};
  if (method.includes('insurance') && code === 17) return 'Check the minimum, arrears and shortfall consent.';
  return (common[code] || fallback || 'Request refused.') + ' (' + code + ')';
}
function recovery(v) {
  const host = $('pending');
  host.replaceChildren();
  const entry = JSON.parse(sessionStorage.getItem(journal(v)) || 'null');
  host.hidden = !entry;
  if (!entry) return;
  v.pending = entry;
  const same = entry.session === v.session && entry.user === v.user;
  host.append(node('h2', '', 'Unconfirmed · ' + entry.title), details(entry.rows),
    paragraph(same ? 'Refresh and check your receipts. Do not start a second request for the same action.' :
      'This request belongs to a different local installation. It cannot be sent here.'),
    button('Check status', () => load()));
  if (same && !operatorMethods.has(entry.method)) {
    host.append(button('Review original request', () => approval(v, entry, true)));
  }
  host.append(button('Clear after checking', () => {
    modal('Clear local reminder?', paragraph('This does not cancel the original action. It may still complete. Check the receipt and balance before starting another request.'),
      button('I checked the result', () => {
        sessionStorage.removeItem(journal(v));
        dialog.close();
        load();
      }, 'primary'));
  }));
}

function operator(v) {
  const cautionText = 'This operator action affects all demo players and can change or settle pending requests.';
  modal('Simulation controls',
    paragraph('The local clock advances on command. Publish each extra asset mark for a staged swap, then tick SOL to release it. Each SOL tick also advances time by one second.'),
    form(v, 'Tick SOL market', [field('mark','SOL mark in ICPUSD',fmt(v.spot.mark))], f => {
      const price = atoms(f.mark);
      review(v, 'Tick SOL market', [['New mark', units(price)]], 'tick_market', [0,'0',price], cautionText);
    }),
    form(v, 'Publish asset mark', [select('asset','Swap asset', [[2,'ICP'],[3,'ETH'],[4,'BTC']],2),
      field('mark','Mark in ICPUSD')], f => {
      const price = atoms(f.mark);
      review(v, 'Publish asset mark', [['Asset',assets[f.asset]],['New mark',units(price)]],
        'set_swap_mark', [Number(f.asset),price], cautionText);
    }),
    form(v, 'Advance clock', [select('sec','Advance by',[[1,'1 second'],[3,'3 seconds'],[60,'1 minute'],[300,'5 minutes'],[600,'10 minutes']],3)],
      f => review(v,'Advance clock',[['Time to add',f.sec + ' seconds']], 'advance', [Number(f.sec)],
        'This can expire requests and make price marks stale for all players.')));
}
function overview(v) {
  const {spot:s, swap:w, funding:f, margin:m, insurance:i, lp} = v;
  const wallet = w.balances.reduce((sum, qty, index) =>
    sum + (BigInt(qty) + BigInt(w.escrow[index])) * BigInt(w.marks[index]) / UNIT, 0n);
  const collateral = m.pools.reduce((sum, p) => sum + BigInt(p.equity), 0n);
  const total = wallet + collateral + BigInt(i.value) + BigInt(lp.value);
  const rank = s.standings.find(r => r.player === s.player);
  return [
    block('Account value',
      details([[link('Wallet and swap escrow','#account/wallet'), units(wallet)],
        [link('Pool equity','#account/positions'),units(collateral)],
        [link('LP shares','#account/earn'),units(lp.value)],
        [link('Insurance payout','#account/insurance'),units(i.value)],['Estimated total',units(total)]]),
      hint('Includes held assets once. Deposits awaiting claim are excluded. Values come from separate snapshots and may change at settlement.')),
    block('Participation',
      details([['Simulated identity', f.verified ? 'Bound' : 'Unverified'],['Trading account', f.registered ? 'Registered' : 'Unregistered'],
        ['Allowance left',units(f.allowance)],['Open rank',rank ? '#' + rank.rank : '—'], ['Against holding deposits',units(s.score)]]),
      actions(link('Deposit play funds','#account/deposit'),link('Trade SOL', $('spot').href))),
    block('Spot activity',
      details([['Sealed orders',s.orders.filter(o => o.status === 1).length],['Resting orders',s.orders.filter(o => o.status === 2).length],
        ['Fee level','L' + s.level],['Maker / taker',bps(s.maker_bps10) + ' / ' + bps(s.taker_bps10)]]),
      paragraph('Leaving the page keeps open orders active. Check their status in Trade.')),
    block('Waiting for settlement',
      details([[link('Deposit batches','#account/deposit'), f.receipts.filter(r => !positive(r.claim_key)).length],
        [link('Staged swaps','#swap'),w.receipts.filter(r => r.status === 2).length],
        [link('Margin orders','#account/positions'),m.pools.flatMap(p => p.orders).filter(o => o.status <= 2).length],
        [link('LP requests','#account/earn'),lp.requests.filter(r => r.status === 1).length]]),
      hint('Use Operator to advance time or publish the next mark. Refresh to see a change made in another tab.')),
  ];
}
function deposit(v) {
  const f = v.funding;
  const ticket = positive(f.ticket) && !f.cancelled && BigInt(f.expires) > BigInt(v.spot.now);
  const pending = f.assets.filter(a => positive(a.pending));
  const ready = f.assets.filter(a => positive(a.claimable));
  const status = block('Deposit allowance',
    details([['Account',f.registered ? 'Registered' : 'No trading credit yet'],['Synthetic identity', f.verified ? 'Verified' : 'Unverified'],
      ['Used, including reserved',units(f.used)],['Reserved for claims',units(f.reserved)],['Remaining',units(f.allowance)]]),
    hint('100,000 ICPUSD lifetime allowance. No real money is accepted. A pending deposit does not increase your spending power.'));
  let step;
  if (!f.verified) {
    step = block('Verify this demo player',
      paragraph('Link the selected simulated identity to one open-play account on this installation. No personal data is needed.'),
      hint('You can cancel before attestation. Each ticket lasts ten minutes. Each player gets four attempts.'));
    if (ticket) {
      step.append(details([['Player',v.user],['Ticket',f.ticket],['Request',f.consent_key],['Expires',ago(f.expires)]]),
        actions(action(v,'Attest as operator',() => review(v,'Attest simulated identity',
          [['Demo player',v.user],['Ticket',f.ticket]],'attest_simulated',[f.ticket],
          'This binds the selected demo player to one account for the lifetime of this installation.',
          'I checked the player and approve this binding.'),'primary'),
        action(v,'Cancel ticket',() => review(v,'Cancel verification',[['Ticket',f.ticket]],'cancel_verification',[f.ticket],
          'The operator will no longer be able to attest this ticket.'))));
    } else {
      if (positive(f.ticket)) step.append(hint(f.cancelled ? 'Previous ticket cancelled.' : 'Previous ticket expired.'));
      step.append(action(v,'Request verification',() => {
        const k = key();
        review(v,'Request verification',[['Player',v.user],['Request',k]],'request_verification',[k],
          'This opens a ten-minute ticket. Attestation is a separate step.');
      },'primary'));
    }
  } else if (pending.length || ready.length) {
    step = block('Finish the deposit', paragraph('Finalize the simulated transfer, then claim the credited asset into your wallet.'));
    if (pending.length) step.append(details(pending.map(a => ['Pending',units(a.pending,a.asset)])),
      action(v,'Finalize deposits',() => {
        const k = key();
        review(v,'Finalize deposits',[...pending.map(a => ['Pending',units(a.pending,a.asset)]),['Request',k]],
          'confirm_deposits',[k],'Finalizes all currently pending deposits. Claim each asset separately.');
      },'primary'));
    for (const a of ready) step.append(action(v,'Claim ' + units(a.claimable,a.asset),() => {
      const k = key();
      review(v,'Claim deposit',[['Claimable',units(a.claimable,a.asset)],['Request',k]],'claim_deposit',[a.asset,k],
        'Credits all finalized deposits of this asset to this player. The first credit registers the trading account.');
    },'primary'));
  } else {
    step = block('Simulate a deposit', paragraph('Choose an asset, finalize the simulation, then claim it. Use Operator to publish a fresh mark before depositing SOL, ICP, ETH or BTC.'),
      form(v,'Review deposit',[asset('asset','Asset',5),field('quantity','Amount')], f0 => {
        const a = Number(f0.asset), qty = atoms(f0.quantity), k = key();
        const cost = (BigInt(qty) * BigInt(v.swap.marks[a]) + UNIT - 1n) / UNIT;
        ensure(cost <= BigInt(f.allowance), 'Deposit exceeds the remaining allowance.');
        review(v,'Simulate deposit',[['Pending credit',units(qty,a)],['Estimated allowance charge',units(cost)],['Request',k]],
          'simulate_deposit',[a,qty,k],'The venue fixes the charge at admission. This reserves allowance until claim and gives no immediate spending power.');
      }), hint('This simulation keeps up to eight deposit receipts per player.'));
  }
  const batches = (f.claims || []).map(c => record('Claimed ' + units(c.credited,c.asset),
    [['Request',c.key],['Total acknowledged',units(c.acknowledged,c.asset)],['Wallet after claim',units(c.wallet_after,c.asset)]]));
  return [step, status, ...(batches.length ? [historyBlock('Claim batches',batches)] : []), historyBlock('Deposit receipts', [...f.receipts].reverse().map(r => record(
    positive(r.claim_key) ? 'Claimed' : positive(r.confirm_key) ? 'Ready to claim' : 'Pending finalization',
    [['Amount',units(r.amount,r.asset)],['Allowance charge',units(r.cost)],['Admitted',ago(r.admitted)],['Request',r.admit_key],
      ['Finalization',positive(r.confirm_key) ? r.confirm_key : '—'],['Claim',positive(r.claim_key) ? r.claim_key : '—'],
      ['Wallet after claim',positive(r.claim_key) ? units(r.wallet_after,r.asset) : '—']])) )];
}
function wallet(v) {
  const w = v.swap;
  return [
    block('Withdraw play funds',
      paragraph('This removes units from the simulation. No external transfer or payout takes place.'),
      form(v,'Review withdrawal',[asset('asset','Asset',5),field('quantity','Amount')], f => {
        const a = Number(f.asset), qty = atoms(f.quantity), k = a > 1 ? v.funding.next_withdrawal : key();
        ensure(k, 'This installation does not yet support withdrawals of this asset.');
        ensure(BigInt(qty) <= BigInt(w.available[a]), 'Amount exceeds the free balance.');
        review(v,'Withdraw play funds',[['Debit',units(qty,a)],['Request',k]],a > 1 ? 'withdraw_asset' : 'withdraw',a > 1 ? [a,qty,k] : [0,'0',a,qty,k],
          'This debit does not restore your allowance. Your score can still change with the price of withdrawn assets.');
      })),
    block('Move funds', paragraph('Transfer ICPUSD to a margin pool, convert a token or add liquidity. Cancel eligible requests in their own sections to release holds.'),
      actions(link('Positions','#account/positions'),link('Swap','#swap'),link('LP vault','#account/earn'),link('Insurance','#account/insurance'))),
    historyBlock('Wallet balances', assets.map((name,i) => record(name,
      [['Mark',units(w.marks[i])],['Available',units(w.available[i],i)],
        ['Other holds',units(BigInt(w.balances[i]) - BigInt(w.available[i]),i)],
        ['Swap escrow',units(w.escrow[i],i)],['Total',units(BigInt(w.balances[i])+BigInt(w.escrow[i]),i)]]))),
  ];
}

async function swapQuote(v, from, to, amount, partial) {
  ensure(from !== to, 'Choose two different assets.');
  let q = await query(v,'quote_swap',from,to,amount);
  ensure(!q.code, explain(q.code,'quote_swap'));
  if (BigInt(q.available) < BigInt(amount)) {
    ensure(partial && from === 0 && positive(q.available),
      'Amount exceeds free funds. Only a partial ICPUSD buy can use a smaller budget.');
    q = await query(v,'quote_swap',from,to,q.available);
    ensure(!q.code, explain(q.code,'quote_swap'));
  }
  ensure(positive(q.received), 'No output at this size and price.');
  ensure(partial || !q.exhausted, 'Depth is insufficient for a full conversion. Reduce the size or allow partial execution.');
  return q;
}
function swapRows(r, q) {
  return [['Request',r.key],['Maximum debit',units(r.amount,r.from)],['Free now',units(q.available,r.from)],
    ['Estimated output',units(q.received,r.to)],['Absolute minimum',units(r.absolute_min,r.to)],
    ['Partial execution',r.partial ? 'Allowed' : 'Full only'],['Dealer depth',q.exhausted ? 'Limited' : 'Within size'],
    ['Estimated fees',units(BigInt(q.sell_fee) + BigInt(q.buy_fee))],['Fee limit per leg',bps(r.max_taker_bps10)]];
}
function swapRecord(v, r) {
  const phase = ['','Draft','Staged','Filled','Partial fill','Cancelled','Expired','Declined'][r.status];
  const reason = ['','Slippage on a leg','Output floor','Insufficient liquidity','Fee rate increased','Stale mark'][r.reason];
  const rows = [['Request',r.key],['Maximum debit',units(r.amount,r.from)],['Absolute minimum',units(r.absolute_min,r.to)],
    ['Partial execution',r.partial ? 'Allowed' : 'Full only']];
  if (positive(r.deadline_ns)) rows.push(['Deadline',when(r.deadline_ns)],['Minimum at full size',units(r.proportional_min,r.to)],
    ['Slippage per leg',r.slippage_percent + '%'],['Staged',units(r.staged,r.from)]);
  if (r.status >= 3) rows.push(['Spent',units(r.consumed,r.from)],['Net received',units(r.received,r.to)],
    ['Cash residual',units(r.residual_cash)],['Fees',units(BigInt(r.sell_fee)+BigInt(r.buy_fee))]);
  if (reason) rows.push(['Reason',reason]);
  const card = record(assets[r.from] + ' → ' + assets[r.to] + ' · ' + phase, rows);
  if (r.status === 1) {
    card.append(form(v,'Review execution',[
      field('ratio','Minimum at full size in ' + assets[r.to],fmt(r.absolute_min)),
      slip(), select('ttl','Time to expiry',[[15,'15 seconds'],[60,'1 minute'],[180,'3 minutes']],60),
    ], async f => {
      const ratio = atoms(f.ratio), pct = Number(f.slip);
      ensure(BigInt(ratio) >= BigInt(r.absolute_min),'Full-size minimum must cover the absolute minimum.');
      const q = await swapQuote(v,r.from,r.to,r.amount,r.partial);
      const live = await query(v,'swap_state');
      ensure(live.receipts.some(s => s.key === r.key && s.status === 1), 'This draft changed. Refresh first.');
      const deadline = String(BigInt(live.now_ns) + BigInt(f.ttl) * NS);
      ensure(BigInt(live.now_ns) < BigInt(r.prepared_ns) + 300n * NS, 'Draft has expired. Cancel and review a new draft.');
      ensure(q.taker_bps10 <= r.max_taker_bps10, 'Fee exceeds the limit set in this draft.');
      ensure(BigInt(q.received) >= BigInt(r.absolute_min) &&
        BigInt(q.received)*BigInt(r.amount) >= BigInt(ratio)*BigInt(q.consumed), 'Current estimate is below your minimum.');
      review(v,'Stage swap',[...swapRows(r,q),['Source / target anchors',fmt(r.anchor_from) + ' / ' + fmt(r.anchor_to)],
        ['Minimum at full size',units(ratio,r.to)],['Slippage per leg',pct + '%'],['Deadline',when(deadline)]],
        'confirm_swap',[r.key,ratio,pct,deadline],
        'This moves the input into escrow. Release checks both price legs and requires the absolute minimum even on a partial fill. The proportional minimum scales with actual spend.');
    }));
  }
  if (r.status === 2) {
    const extras = [r.from,r.to].filter(i => i > 1).map(i => assets[i]);
    card.append(hint(extras.length ? 'Advance one second, publish fresh ' + extras.join(' and ') + ' prices, then tick SOL in Operator.' :
      'Use Operator to tick SOL for settlement.'));
  }
  if (r.status <= 2) card.append(action(v,'Cancel swap', () =>
    review(v,'Cancel swap',[['Request',r.key],['Status',phase]],'cancel_swap',[r.key],
      r.status === 1 ? 'A draft has no escrow.' : 'Wait three seconds after staging. An executed trade cannot be cancelled.')));
  return card;
}
function swaps(v) {
  const w = v.swap;
  return [
    block('Convert assets', paragraph('Save a quote as a draft, then review execution in Swap receipts. Only execution reserves funds.'),
      form(v,'Preview swap',[asset('from','Spend',5),asset('to','Receive',5,1),field('amount','Maximum spend'),
        field('floor','Absolute minimum output','','Use quoted output'),check('partial','Allow partial execution')], async f => {
        const from = Number(f.from), to = Number(f.to), amount = atoms(f.amount), partial = !!f.partial;
        const q = await swapQuote(v,from,to,amount,partial);
        const floor = f.floor.trim() ? atoms(f.floor) : q.received, k = key();
        ensure(BigInt(floor) <= BigInt(q.received), 'Minimum exceeds the current estimated proceeds.');
        const r = {key:k,from,to,amount,partial,absolute_min:floor,max_taker_bps10:q.taker_bps10};
        review(v,'Save swap draft',swapRows(r,q),'prepare_swap',[from,to,amount,floor,partial,k],
          'A draft reserves no funds. You have five simulation minutes to review and stage it. The venue sets price and fee anchors when it accepts the draft.');
      }), hint('A blank floor uses the quoted output. A partial ICPUSD buy can be reduced to the free balance. Estimates can change before release.')),
    block('Available to swap',details(assets.map((a,i) => [a + ' at ' + fmt(w.marks[i]),units(w.available[i],i)])),
      hint('Prices in ICPUSD. Conversions use a separate simulated dealer. Cross-asset swaps deduct fees on both legs.')),
    historyBlock('Swap receipts',[...w.receipts].reverse().map(r => swapRecord(v,r))),
  ];
}

function liquidity(v) {
  const lp = v.lp;
  const max = String(BigInt(lp.max_shares) * 9999n / 10000n);
  const mint = form(v,'Preview deposit',[field('cash','ICPUSD'),field('sol','SOL'),field('minimum','Minimum LP','','Use quote')], async f => {
    const cash = atoms(f.cash,true), sol = atoms(f.sol,true);
    ensure(positive(cash) || positive(sol),'Supply at least one asset.');
    const q = await query(v,'quote_lp',cash,sol,'0');
    ensure(!q.code,explain(q.code,'quote_lp'));
    const min = f.minimum.trim() ? atoms(f.minimum) : q.shares;
    ensure(positive(min) && BigInt(min) <= BigInt(q.shares),'Minimum LP exceeds the quote.');
    review(v,'Stage LP deposit',[['Request',lp.next_key],['Cash hold',units(cash)],['SOL hold',units(sol,1)],
      ['Estimated LP',fmt(q.shares)],['Minimum LP',fmt(min)]],'deposit_lp',[cash,sol,min,lp.next_key],
      'Tokens stay held until the request resolves. Issuance depends on the next eligible price and current basket. LP value can fall.');
  });
  const burn = form(v,'Preview redemption',[field('shares','LP shares'),field('minimum','Minimum ICPUSD value','','Use quote')], async f => {
    const shares = atoms(f.shares);
    ensure(BigInt(shares) <= BigInt(lp.max_shares),'Requested LP exceeds the current limit.');
    const q = await query(v,'quote_lp','0','0',shares);
    ensure(!q.code,explain(q.code,'quote_lp'));
    const min = f.minimum.trim() ? atoms(f.minimum) : q.value;
    ensure(positive(min) && BigInt(min) <= BigInt(q.value),'Minimum basket value exceeds the quote.');
    review(v,'Stage LP redemption',[['Request',lp.next_key],['LP hold',fmt(shares)],['Estimated cash',units(q.cash)],
      ['Estimated SOL',units(q.sol,1)],['Minimum combined value',units(min)]],'withdraw_lp',[shares,min,lp.next_key],
      'The basket retains 40 bps. The minimum protects the combined value at settlement. Individual amounts may change.');
  });
  const useMax = button('Use 99.99% of limit',() => {
    burn.elements.shares.value = fmt(max);
    burn.elements.shares.focus();
  },'text');
  useMax.disabled = !positive(max);
  const records = lp.requests.map(r => {
    const state = ['','Awaiting price','Minted','Redeemed','Cancelled','Expired','Refused'][r.status];
    const rows = [['Request',r.key],['Created',ago(r.created)],['ICPUSD',fmt(r.cash)],['SOL',fmt(r.sol)],['LP',fmt(r.shares)],
      ['Minimum',r.kind ? units(r.minimum) : fmt(r.minimum) + ' LP']];
    if (r.reason) rows.push(['Reason',explain(r.reason,'quote_lp')]);
    if (positive(r.settled)) rows.push(['Resolved',ago(r.settled)]);
    const card = record((r.kind ? 'Redemption' : 'Deposit') + ' #' + r.id + ' · ' + state,rows);
    if (r.status === 1) card.append(action(v,'Cancel LP request',() =>
      review(v,'Cancel LP request',[['Request',r.key],['ID',r.id]],'cancel_lp',[r.key],
        'Cancellation becomes eligible after three seconds. A settled request cannot be reversed.')));
    return card;
  });
  return [
    block('Provide liquidity',details([['Vault NAV',units(lp.nav)],['Cash in vault',units(lp.cash)],['SOL in vault',units(lp.sol,1)],
      ['LP supply',fmt(lp.supply)],['Insurance arrears',units(lp.arrears)]]),
      paragraph('Start the vault with at least 1,000 ICPUSD of value. Later deposits generally need 10. Supply either asset or both.'),
      mint, hint('A blank minimum uses the current quote. Publish a fresh SOL tick in Operator to settle. Requests expire after 300 seconds.')),
    block('Redeem LP',details([['Your LP',fmt(lp.shares)],['Marked value',units(lp.value)],
      ['Held LP',fmt(lp.held_shares)],['Current redemption limit',fmt(lp.max_shares)]]),
      paragraph('The payout is a basket of ICPUSD and SOL. Fees and changing asset values affect the result.'),
      actions(useMax),burn),
    historyBlock('LP requests',records),
  ];
}

function insurance(v) {
  const i = v.insurance;
  const locked = BigInt(i.unlock_ns) > BigInt(v.swap.now_ns);
  const records = i.receipts.map(r => record(r.stake ? 'Staked' : 'Redeemed',
    [['Request',r.key],['Input',r.stake ? units(r.amount) : fmt(r.amount) + ' shares'],
      ['Minimum',r.stake ? fmt(r.minimum) + ' shares' : units(r.minimum)],
      ['Special consent',r.accept_shortfall ? 'Accepted' : 'None'],
      ['Received',r.stake ? fmt(r.received) + ' shares' : units(r.received)]]));
  return [
    block('Stake in insurance',details([['Fund cash',units(i.cash)],['Unpaid penalties',units(i.arrears)],
      ['Uncovered loss',units(i.uncovered)],['Your free cash',units(i.available)]]),
      paragraph('Insurance absorbs bad debt. You could lose the entire stake. Every addition locks all your shares for another ten minutes.'),
      form(v,'Preview stake',[field('amount','Stake in ICPUSD'),field('min','Minimum shares','','Use quote')], async f => {
        const amt = atoms(f.amount), q = await query(v,'insurance_state',amt,'0');
        ensure(BigInt(amt) <= BigInt(q.available),'Stake exceeds available cash.');
        ensure(!positive(q.supply) || BigInt(amt) >= 10n * UNIT || amt === q.available,'Minimum stake is 10 ICPUSD unless using all available cash.');
        ensure(positive(q.mint_preview),'Check the minimum stake or fund status.');
        const min = f.min.trim() ? atoms(f.min) : q.mint_preview;
        ensure(BigInt(min) <= BigInt(q.mint_preview),'Minimum shares exceed the quote.');
        const short = BigInt(q.immediate_value) < BigInt(amt);
        review(v,'Stake in insurance',[['Request',q.next_key],['Debit',units(amt)],['Estimated shares',fmt(q.mint_preview)],
          ['Minimum shares',fmt(min)],['Book value',units(q.book_preview)],['Current payout basis',units(q.immediate_value)]],
          'stake_insurance',[amt,min,short,q.next_key],'The entire holding is locked for ten minutes. Unpaid penalties are excluded from the cash payout.',
          short ? 'I accept that the current cash value is below my stake.' : '');
      }),hint('First stake minimum 100 ICPUSD. Later minimum 10 or all remaining free cash.')),
    block('Redeem insurance',details([['Your shares',fmt(i.shares)],['Unlock',locked ? when(i.unlock_ns) : 'Available'],
      ['Value at current cash',units(i.value)]]),
      locked ? caution('Wait for the simulation clock to reach unlock. Operator can advance the clock.') : null,
      form(v,'Preview payout',[field('amount','Insurance shares'), field('min','Minimum ICPUSD','','Use quote')], async f => {
        const amt = atoms(f.amount), q = await query(v,'insurance_state','0',amt);
        ensure(BigInt(q.unlock_ns) <= BigInt((await query(v,'swap_state')).now_ns),'Cooldown is still active.');
        ensure(positive(q.redeem_preview),'The requested shares have no available payout.');
        const min = f.min.trim() ? atoms(f.min) : q.redeem_preview;
        ensure(BigInt(min) <= BigInt(q.redeem_preview),'Minimum payout exceeds the quote.');
        const waiver = positive(q.arrears);
        review(v,'Redeem insurance',[['Request',q.next_key],['Burn shares',fmt(amt)],['Fund arrears',units(q.arrears)],
          ['Estimated payout',units(q.redeem_preview)],['Minimum payout',units(min)]],
          waiver ? 'unstake_insurance_waive_arrears' : 'unstake_insurance',[amt,min,q.next_key],
          'Your payout draws on cash held by the fund. Unpaid penalties are excluded. After losses, the order of redemptions can affect payouts.',
          waiver ? 'I waive unpaid penalties on the shares being redeemed.' : '');
      })),
    historyBlock('Insurance receipts',records),
  ];
}

function marginOrder(v,p,o) {
  const phase = ['','Staged','Resting','Filled','Cancelled','Closed with remainder'][o.status];
  const rows = [['Order',o.key],['Type',o.market ? 'Market' : 'Limit'],['Bound',units(o.bound)],['Requested',units(o.quantity,1)],
    ['Filled',units(o.filled,1)],['Remaining',units(o.remaining,1)],['Cancelled',units(o.cancelled,1)]];
  if (o.reason) rows.push(['Reason',explain(o.reason,'margin_open')]);
  const card = record((o.protective ? 'Reduce only' : o.side ? 'Sell' : 'Buy') + ' · ' + phase,rows);
  if (o.status <= 2) card.append(action(v,'Cancel order #' + o.key, () => review(v,'Cancel margin order',
    [['Pool',p.id],['Order',o.key],['Remaining',units(o.remaining,1)],['Request',v.margin.next_key]],
    'margin_cancel',[p.id,o.key,v.margin.next_key],'Cancellation can race a fill. Only the outstanding amount is eligible.')));
  return card;
}
function pool(v,p) {
  const k = v.margin.next_key;
  const title = 'Pool #' + p.id;
  const constrained = p.orders.some(o => o.status <= 2);
  const closePending = p.orders.some(o => o.protective && o.status <= 2);
  const section = block(title,
    details([['Pool cash / free',fmt(p.cash) + ' / ' + fmt(p.free_cash)],['Pool SOL / free',fmt(p.sol) + ' / ' + fmt(p.free_sol)],
      ['Cash owed',units(p.cash_debt)],['SOL owed',units(p.sol_debt,1)],['Position',units(p.size,1)],
      ['Entry',units(p.entry)],['Realized P&L',units(p.realized)],['Unrealized P&L',units(p.unrealized)],
      ['Fees',units(p.fees)],['Health',health(p.health)],['Estimated trigger',p.direction ? (p.direction === 1 ? 'Below ' : 'Above ') + units(p.trigger) : '—'],
      ['Pool equity',units(p.equity)]]));
  if (positive(p.liquidated)) section.append(caution('Last liquidation · ' + ago(p.liquidated)),
    details([['Recovered',units(p.recovered)],['Penalty',units(p.penalty)],['Written off',units(p.written_off)]]));
  section.append(node('h3','rule','Transfer ICPUSD'),
    form(v,'Review transfer',[select('move','Direction',[[0,'Wallet to pool'],[1,'Pool to wallet']]),field('amount','Amount')], f => {
      const amt = atoms(f.amount), withdraw = f.move === '1';
      review(v,withdraw ? 'Withdraw from pool' : 'Fund margin pool',
        [['From',withdraw ? title : 'Wallet'],['To',withdraw ? 'Wallet' : title],['Amount',units(amt)],['Request',k]],
        withdraw ? 'margin_withdraw' : 'margin_fund',[p.id,amt,k],
        withdraw ? 'The venue checks free cash and post-withdrawal health.' :
          'This transfers collateral only. A refused entry leaves it in the pool. Check the pool before retrying.');
    }));
  if (positive(p.cash_debt) || positive(p.sol_debt)) section.append(
    form(v,'Review repayment',[asset('asset','Debt asset'),field('amount','Pay up to')], f => {
      const amt = atoms(f.amount), a = Number(f.asset);
      review(v,'Repay debt',[['From',title],['Maximum',units(amt,a)],['Request',k]],
        'margin_repay',[p.id,a,amt,k],'Repayment uses free assets inside the pool and cannot exceed its remaining debt.');
    }));
  if (!constrained) {
    section.append(node('h3','rule','Trade SOL'),
      hint('Leave the limit blank for market execution. A limit must be within 5% of the mark and replaces slippage.'),
      form(v,'Preview order',[select('side','Side',[[0,'Buy / long'],[1,'Sell / short']]),field('qty','Quantity in SOL'),
        field('limit','Limit in ICPUSD','','Market'),slip()],async f => {
        const qty = atoms(f.qty), side = Number(f.side), limit = atoms(f.limit,true);
        const slippage = positive(limit) ? '0' : String(BigInt(f.slip)*1000000n);
        const q = await query(v,'margin_preview',p.id,side,qty,limit,slippage);
        ensure(!q.code,explain(q.code,'margin_open') + ' Current capacity ' + units(q.capacity,1) + '.');
        review(v,'Stage margin order',[['Pool',p.id],['Request',k],[side ? 'Sell' : 'Buy',units(qty,1)],
          ['Order type',positive(limit) ? 'Limit' : 'Market · ' + f.slip + '%'],
          [side ? 'Minimum price' : 'Maximum price',units(q.bound)],['Fee ceiling','10 bps'],
          ['Projected borrow',units(q.borrow,q.borrow_asset)],['Projected health',health(q.projected_health)],['Current capacity',units(q.capacity,1)]],
          'margin_open',[p.id,side,qty,limit,slippage,k],
          'Capacity is checked again after the next price update. A fill can be partial. Debt accrues interest and low health can trigger liquidation.',
          'I accept the risk of losing collateral in this pool.');
      }));
  }
  if (BigInt(p.size) !== 0n && !closePending) {
    section.append(node('h3','rule','Reduce exposure'),
      form(v,'Review close',[field('qty','SOL to close',fmt(p.size).replace('−','')),
        field('limit','Limit in ICPUSD','','Market · 5%')], f => {
        const qty = atoms(f.qty), limit = atoms(f.limit,true);
        review(v,'Stage protective close',[['Pool',p.id],['Request',k],['Position',units(p.size,1)],
          ['Close up to',units(qty,1)],['Price protection',positive(limit) ? units(limit) : 'Market · up to 5%']],
          'margin_close',[p.id,qty,limit,k],
          'This instruction can reduce exposure only. The pool must fund the close. Check remaining exposure and debt after settlement.');
      }));
  }
  if (p.orders.length) section.append(node('h3','rule','Latest orders'),
    node('div','history',...p.orders.map(o => marginOrder(v,p,o))));
  return section;
}
function positions(v) {
  const m = v.margin;
  const verbs = ['Create pool','Fund','Withdraw','Repay','Buy','Sell','Reduce only','Cancel'];
  const records = [...m.receipts].reverse().map(r => record(verbs[r.op-50],[
    ['Request',r.key],['Pool',r.pool || 'Created'],
    [r.op === 57 ? 'Order' : 'Requested amount',r.op === 57 ? r.amount : r.op === 50 ? '—' :
      units(r.amount,r.op === 53 ? Number(r.price) : Number(r.op >= 54))],
  ]));
  const controls = block('SOL margin pools',paragraph('Create a pool, transfer collateral, then submit an order in that pool. Each step commits separately.'),
    details([['Wallet free',units(v.swap.available[0])],['SOL mark',units(m.mark)],['Pricing',m.fresh ? 'Current' : 'Publish a fresh tick']]),
    m.pools.length < 2 ? action(v,'Create pool',() =>
      review(v,'Create margin pool',[['Request',m.next_key],['Existing pools',m.pools.length]],'margin_create',[m.next_key],
        'This creates a permanent empty pool. You can have two pools in this simulation.'),'primary') : hint('Both pool slots are in use.'));
  const risk = block('Pool risk',
    paragraph('Each pool has its own assets and debt. A health ratio below 1.15 can trigger liquidation. The wallet cannot cover an underfunded close automatically.'),
    hint('Use Operator to publish a mark before opening a position. A later tick can fill up to 1 SOL per side across the pools. Review remaining orders even after a partial close.'));
  return [controls,risk,...m.pools.map(p => pool(v,p)),historyBlock('Recent margin requests',records)];
}

const pages = {
  '#account/overview':overview, '#account/deposit':deposit, '#account/wallet':wallet, '#swap':swaps,
  '#account/positions':positions, '#account/earn':liquidity, '#account/insurance':insurance,
};
function clearView() {
  dialog.close();
  $('modal-content').replaceChildren();
  $('modal-title').textContent = '';
  $('modal-error').textContent = '';
  $('offline').hidden = $('pending').hidden = true;
  $('pending').replaceChildren();
  $('content').inert = false;
  $('content').replaceChildren();
  $('stats').replaceChildren();
  $('dot').classList.remove('online');
  $('connection').textContent = 'Connecting';
  $('who').textContent = 'Loading…';
  $('asof').textContent = 'Local clock';
  $('operator').disabled = true;
  $('operator').onclick = null;
  notice();
}
async function load(summary, bad) {
  if (active?.sending) return;
  const v = {user:$('user').value, route:route()};
  active = v;
  clearView();
  $('home').href = $('spot').href = '/?user=' + v.user + '&mode=0';
  $('avatar').textContent = v.user[0];
  $('activity').href = '/activity.html?user=' + v.user + '&mode=0';
  for (const a of $('sections').children) {
    if (v.route === a.hash) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  $('content').setAttribute('aria-busy','true');
  try {
    v.spot = await query(v,'state',0);
    if (active !== v) return;
    [v.swap,v.funding,v.margin,v.insurance,v.lp] = await Promise.all([
      query(v,'swap_state'), query(v,'funding_status'), query(v,'margin_state'),
      query(v,'insurance_state','0','0'), query(v,'lp_state'),
    ]);
    if (active !== v) return;
    const sections = pages[v.route](v);
    recovery(v);
    $('content').replaceChildren(...sections);
    $('who').textContent = v.user + (v.spot.member ? ' · Player ' + v.spot.player : ' · Awaiting credit');
    const metrics = [['Free ICPUSD',fmt(v.swap.available[0])],['Free SOL',fmt(v.swap.available[1])],
      ['SOL mark',fmt(v.spot.mark)],['Open score',fmt(v.spot.score)]];
    $('stats').replaceChildren(...metrics.map(([label,value]) => node('div','',node('dt','',label),node('dd','',value))));
    $('asof').textContent = 'Simulation clock · ' + when(v.swap.now_ns);
    $('operator').disabled = false;
    $('operator').onclick = () => operator(v);
    $('connection').textContent = 'Local simulation';
    $('dot').classList.add('online');
    notice(summary,bad);
  } catch (error) {
    if (active !== v) return;
    clearView();
    $('who').textContent = v.user + ' · Data unavailable';
    $('connection').textContent = 'Offline';
    $('offline').hidden = false;
    $('offline').textContent = 'No current account data. ' + error.message + ' Refresh to reconnect and check outstanding actions.';
    notice(summary,bad);
  } finally {
    if (active === v) $('content').removeAttribute('aria-busy');
  }
}
$('dismiss').onclick = () => dialog.close();
$('refresh').onclick = () => load();
$('user').onchange = () => {
  const url = new URL(location.href);
  url.searchParams.set('user',$('user').value);
  history.replaceState(null,'',url);
  load();
};
function fromLocation() {
  if (active?.sending) return;
  const user = new URLSearchParams(location.search).get('user');
  $('user').value = ['Alice','Bo','Cy'].includes(user) ? user : 'Alice';
  load();
}
window.addEventListener('hashchange',fromLocation);
window.addEventListener('pageshow', event => { if (event.persisted) fromLocation(); });
fromLocation();
