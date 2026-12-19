'use strict';

// Values remain integers through review, submission, and receipt recovery.
const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const set = (id, value) => { $(id).textContent = value; };
const visible = (id, show) => { $(id).hidden = !show; };
const E8 = 100000000n, MAX = (1n << 64n) - 1n, NS = 1000000000n;
const ceil = (amount, divisor) => (amount + divisor - 1n) / divisor;
const escapeText = text => String(text).replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
function atoms(text) {
  if (!/^(?:\d{1,12}(?:\.\d{0,8})?|\.\d{1,8})$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const amount = BigInt(whole) * E8 + BigInt(fraction.padEnd(8, '0'));
  return amount <= MAX ? amount : null;
}
function decimal(value, group = false, minDigits = 0) {
  let n = BigInt(value);
  const sign = n < 0n ? '−' : '';
  if (n < 0n) n = -n;
  const whole = n / E8;
  const fraction = String(n % E8).padStart(8, '0').replace(/0+$/, '').padEnd(minDigits, '0');
  return sign + (group ? whole.toLocaleString('en-US') : String(whole)) + (fraction ? '.' + fraction : '');
}
const fmt = value => decimal(value, true, 2);
const units = ['ICPUSD', 'SOL'];
const amountText = (value, asset = 0) => fmt(value) + ' ' + units[asset];
const score = value => (BigInt(value) > 0n ? '+' : '') + fmt(value);
const byNewest = (a,b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1;
const rankSort = (a,b) => a.rank - b.rank || a.player - b.player;
const active = order => order.status === 1 || order.status === 2;
const sideName = value => value ? 'Sell' : 'Buy';
const color = value => value ? 'negative' : 'positive';
const key = () => String(crypto.getRandomValues(new BigUint64Array(1))[0] || 1n);
const userList = ['Alice', 'Bo', 'Cy'];
const params = new URLSearchParams(location.search);
let user = userList.includes(params.get('user')) ? params.get('user') : 'Alice';
let mode = Number(params.get('mode') === '1'), side = 0, tab = 'orders';
let state, pending, session, sequence = 0, busy = false, online = false, refreshing = false;
const label = () => mode ? 'Ranked · Round ' + BigInt(state.round) : 'Open play';
const living = () => state?.phase === 1;
const free = asset => asset ? BigInt(state.sol) - BigInt(state.held_sol) : BigInt(state.cash) - BigInt(state.held_cash);
const remaining = () => BigInt(state.end) - BigInt(state.now);
const rates = () => `Maker ${state.maker_bps10 / 10} bps · Taker ${state.taker_bps10 / 10} bps`;
const priority = () => mode ? 'New orders release in server acceptance order. Everyone pays the same rates.'
  : 'Higher fee levels can move ahead in the staged queue. Rates may change before a fill.';
const formula = () => mode ? 'Score equals cash plus SOL at the shared mark plus retired cash, minus the 250 starting grant. Equal scores share a rank.'
  : 'Score compares your marked assets with holding your net deposits. It includes margin equity, vault and insurance shares, swap escrow and other spot balances.';
const updateHtml = (id, html) => {
  const node = $(id);
  if (node.innerHTML !== html) node.innerHTML = html;
};
function notice(message, error = false) {
  $('notice').classList.toggle('error', error);
  set('notice', message);
  visible('notice', !!message);
}
function button(id, title, action) {
  visible(id, !!title);
  set(id, title || '');
  $(id).onclick = action || null;
}
function content(title, body) {
  set('modal-title', title);
  $('modal-content').innerHTML = body;
  visible('modal-error', false);
  if (!$('dialog').open) $('dialog').showModal();
  $('dialog').scrollTop = 0;
  $('dismiss').focus();
}
function problem(message) {
  set('modal-error', message);
  visible('modal-error', true);
}
const totals = rows => '<dl class="totals">' + rows.map(([name,value]) =>
  `<div><dt>${escapeText(name)}</dt><dd>${escapeText(value)}</dd></div>`).join('') + '</dl>';
function review(title, text, rows, method, args, confirm = 'Confirm') {
  content(title, `<p class="eyebrow">${user} · ${label()} · Simulation</p>${totals(rows)}<p>${escapeText(text)}</p>
    <button class="primary" id="confirm">${escapeText(confirm)}</button>`);
  const request = {user, method, args};
  $('confirm').onclick = () => send(request, title);
}
const storageKey = () => `multidex.v1.${user}.${mode}`;
function loadPending() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey()));
    if (saved && saved.request.user === user && Array.isArray(saved.request.args)) return saved;
  } catch { /* A write is required before dispatch. */ }
  return null;
}
function clearPending() {
  sessionStorage.removeItem(storageKey());
  pending = null;
}
function requestKey({method, args}) {
  if (['place','place_until','place_immediate','place_post_only','deposit'].includes(method)) return args[2];
  if (method === 'withdraw') return args[4];
}
function renderPending() {
  if (!pending) return visible('pending', false);
  const {request, title, round} = pending;
  const old = state && (state.round !== round || session !== pending.session);
  const id = requestKey(request);
  const replayable = id && !old && living() && online;
  const advice = old ? 'This request belongs to a previous round or demo. It cannot be retried here.'
    : 'Check the latest state before taking another action.';
  const scope = mode ? 'Round ' + escapeText(round) : 'Open play';
  $('pending').className = 'pending';
  updateHtml('pending', `<p><b>Outcome unknown · ${user} · ${scope}</b></p>
    <p>${escapeText(title)} ${id ? '· Receipt key ' + escapeText(id) : ''}. ${advice}</p>
    <button id="check">Refresh state</button>${replayable ? '<button id="retry">Review same-key retry</button>' : ''}
    <button id="forget">Resolve manually</button>`);
  visible('pending', true);
  $('check').onclick = refresh;
  if (replayable) $('retry').onclick = () => {
    const a = request.args;
    const rows = request.method.startsWith('place')
      ? [[sideName(a[3]), amountText(a[4],1)], ['Limit', amountText(a[5])]]
      : [['Amount', amountText(a.at(-2),a.at(-3))]];
    if (request.method === 'place_immediate') rows.push(['Execution',a[7] ? 'Fill or kill' : 'Immediate or cancel']);
    if (request.method === 'place_post_only') rows.push(['Execution','Post only']);
    if (a[6] && a[6] !== '0') rows.push(['Deadline (ns)', a[6]]);
    rows.push(['Receipt key', id]);
    review(title, 'This resends the exact original terms. It can execute now if the first request never reached the exchange. A recorded success is applied only once.', rows, request.method, a, 'Retry original request');
  };
  $('forget').onclick = () => {
    content('Resolve locally?', '<p>Only dismiss this receipt after checking the wallet, orders and round. Dismissal cannot undo a request. A new request could spend funds twice.</p><button id="resolve" class="wide">I have checked the outcome</button>');
    $('resolve').onclick = () => {
      clearPending();
      $('dialog').close();
      notice('Local reminder dismissed. No action was sent.');
      render();
    };
  };
}
function reconcile() {
  if (!pending || session !== pending.session || state.round !== pending.round) return;
  const {request} = pending;
  const {method, args} = request;
  const order = method === 'cancel' ? state.orders.find(o => o.id === args[2])
    : method.startsWith('place') ? state.orders.find(o => o.key === args[2]) : null;
  if ((order && (method !== 'cancel' || !active(order))) ||
      (state.member && ['claim_open','join_round'].includes(method))) {
    clearPending();
    notice(order ? `Recovered order #${order.id} · ${orderState(order)}.` : 'Membership verified in the latest state.');
  }
}
async function post(path, body) {
  const response = await fetch('/api/' + path, {method:'POST', headers:{'Content-Type':'application/json', 'X-Demo-Session':session},
    body:JSON.stringify(body), signal: AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error('Gateway unavailable');
  return response.json();
}
async function send(request, title) {
  if (busy || !online || request.user !== user) return;
  if (pending && JSON.stringify(request) !== JSON.stringify(pending.request)) return;
  if (pending && pending.session !== session) return;
  const record = {request, title, round:state.round, session};
  try { sessionStorage.setItem(storageKey(), JSON.stringify(record)); }
  catch { return problem('Session storage is unavailable. Enable it before sending requests so receipts can be recovered.'); }
  pending = record;
  busy = true;
  sequence++;
  $('dialog').close();
  notice('Waiting for confirmation…');
  render();
  try {
    const result = await post('action', request);
    if (!Number.isInteger(result.code)) throw new Error('Unexpected reply');
    if (![250,251].includes(result.code)) clearPending();
    let message = result.message || (result.code ? 'Request refused.' : 'Confirmed.');
    if (!result.code && request.method.startsWith('place')) {
      $('size').value = '';
      selectTab('orders');
      message = `Order accepted · Key ${requestKey(request)}. Publish the next mark in Operator to process staged orders.`;
    } else if (!result.code && requestKey(request)) {
      message = title + ' confirmed · Receipt key ' + requestKey(request);
    } else if (request.method === 'claim_open' && result.handle && result.handle !== '0') {
      message += ' · Claim #' + result.handle;
    }
    notice(result.code ? `${message} (code ${result.code})` : message, !!result.code);
  } catch {
    notice('The gateway did not confirm the request. Checking the exchange…', true);
  } finally {
    busy = false;
    await refresh();
  }
}
async function refresh() {
  if (busy || $('dialog').open) return;
  const current = ++sequence;
  refreshing = true;
  try {
    const response = await fetch(`/api/state?user=${user}&mode=${mode}`, {cache:'no-store',signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('Connection failed');
    const next = await response.json();
    if (current !== sequence || $('dialog').open) return;
    if (next.mode !== mode || !Array.isArray(next.orders)) throw new Error('Unexpected snapshot');
    const install = response.headers.get('X-Demo-Session');
    if (!install) throw new Error('Missing local session');
    if (!state || state.round !== next.round || session !== install) {
      if (state) notice('A new demo or round opened. The previous order draft was cleared.');
      $('price').value = decimal(next.mark);
      $('size').value = '';
      $('expiry').value = $('kind').value = '0';
    }
    session = install;
    state = next;
    online = true;
    reconcile();
  } catch {
    if (current !== sequence) return;
    online = false;
  } finally {
    if (current === sequence) {
      refreshing = false;
      render();
    }
  }
}
function selectScope(nextUser, nextMode) {
  if (busy) return;
  user = nextUser;
  mode = nextMode;
  $('user').value = user;
  $('avatar').textContent = user[0];
  $('account-link').href = '/portfolio.html?user=' + user;
  $('activity-link').href = '/activity.html?user=' + user + '&mode=' + mode;
  history.replaceState(null, '', `/?user=${user}&mode=${mode}`);
  document.body.classList.toggle('ranked', mode === 1);
  all('[data-mode]').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.mode) === mode));
  side = 0;
  state = null;
  online = false;
  pending = loadPending();
  $('price').value = $('size').value = '';
  notice('');
  tab = mode ? 'board' : 'orders';
  refresh();
  render();
}

function summary() {
  const section = (context, heading, body, primary, secondary) => {
    set('context', 'Simulation · ' + context);
    set('heading', heading);
    set('description', body);
    button('primary', ...primary);
    button('secondary', ...secondary);
  };
  if (!state) return section(mode ? 'Ranked' : 'Open play', refreshing ? 'Connecting to the exchange…' : 'Exchange unavailable',
    'Only local play assets can be used.', [], []);
  const {member, player, phase, round, standings} = state;
  const board = ['View standings', () => {
    selectTab('board');
    $('records').scrollIntoView({block:'center'});
  }];
  const rules = ['How it works', showRules];
  const operator = ['Operator controls', showOperator];
  if (!mode) {
    if (!member) return section('Open play', 'Start with 250 ICPUSD',
      'Claim your one-time play balance. Try SOL limit orders with simulated funds and a separate Open wallet.',
      ['Claim 250 ICPUSD', () => review('Claim play balance', 'One allocation per demo player. The exchange will confirm the claim before you can trade.',
        [['Open wallet', user], ['Claim', '250.00 ICPUSD']], 'claim_open', [], 'Claim play funds')], rules);
    const staged = state.orders.filter(o => o.status === 1).length;
    return section(`Open play · Seat ${player}`, `${score(state.score)} ICPUSD vs holding`,
      staged ? `${staged} staged. A new market tick can release orders. The simulation clock only moves through operator actions.`
        : 'Your score compares trading with holding your net deposits. Open play levels can improve fees and priority.',
      staged ? ['Operator controls', showOperator] : ['Add play funds', () => wallet(false)], board);
  }
  const context = `Ranked · Round ${round}`;
  if (!phase) return section(context + ' · Lobby', member ? `You’re in · Seat ${player}` : 'An equal start for every trader',
    `${standings.length} joined. Each player gets 250 ICPUSD at the start. Locked roster, equal fees and no extra deposits. Open balances stay separate.`,
    member ? operator : ['Join round', () => review('Join Ranked', 'Entry is voluntary and locks in your seat. The operator controls the clock and marks. This local contest has no prizes.',
      [['Round', round], ['Starting balance', '250 ICPUSD'], ['New releases', 'Acceptance order']], 'join_round', [round], 'Join round ' + round)], rules);
  const own = member ? `Your score is ${score(state.score)} ICPUSD. ` : 'You’re spectating. ';
  if (phase === 1) return section(context + ' · Live', `${remaining().toLocaleString('en-US')}s left on the demo clock`,
    own + (member ? 'Retire free cash at par or keep trading until cutoff.' : 'The roster is locked until the next round.'),
    member ? ['Retire cash', () => wallet(true)] : operator, board);
  if (phase === 2) return section(context + ' · Provisional', 'Trading has ended',
    'Awaiting final valuation at the last live mark. Balances are frozen until remaining orders close and scores become official.', operator, board);
  return section(context + ' · Official', 'Final standings are in',
    own + `All positions were valued at ${fmt(state.mark)} ICPUSD per SOL. This round is closed.`, operator, board);
}

const immediate = kind => kind === 1 || kind === 2;
function ticket() {
  const mark = BigInt(state?.mark || 0);
  const p = atoms($('price').value), q = atoms($('size').value);
  const value = q && p ? ceil(q * p, E8) : 0n;
  const fee = ceil(value, 1000n), hold = side ? q : value + fee;
  const available = state ? free(side) : 0n;
  const kind = Number($('kind').value);
  const band = immediate(kind) ? (side ? [ceil(mark * 75n,100n), mark * 99n/100n] : [ceil(mark * 101n,100n),mark*125n/100n])
    : [ceil(mark * 95n,100n), mark * 105n / 100n];
  if (band[1] > 100000n*E8) band[1] = 100000n*E8;
  set('price-label',immediate(kind) ? side ? 'Minimum sell price' : 'Maximum buy price' : 'Limit price');
  set('use-mark',immediate(kind) ? 'Use 5% slippage' : 'Use mark');
  $('expiry').options[0].text = immediate(kind) ? 'Next release' : mode ? 'Until round ends' : 'Until cancelled';
  let reason;
  if (!online) reason = 'Waiting for exchange state.';
  else if (pending) reason = 'Check the pending receipt before continuing.';
  else if (!living()) reason = 'Trading is available only in a live round.';
  else if (!state.member) reason = mode ? 'Spectating this round.' : 'Claim your play funds to trade.';
  else if (band[0] > band[1]) reason = 'No valid buy bound below the market cap. Try a limit order.';
  else if (!p || p < band[0] || p > band[1]) reason = `Price must be ${fmt(band[0])}–${fmt(band[1])}.`;
  else if (!$('size').value) reason = immediate(kind) ? 'Minimum 10 ICPUSD · 1–25% slippage' : 'Minimum 10 ICPUSD · Limit within 5% of mark';
  else if (!q || q > 10000n*E8) reason = 'Use up to 10,000 SOL and 8 decimal places.';
  else if (value < 10n * E8) reason = 'Order value must be at least 10 ICPUSD.';
  else if (hold > available) reason = 'Insufficient free ' + units[side] + ' for this hold.';
  all('[data-side]').forEach(b => b.setAttribute('aria-pressed', Number(b.dataset.side) === side));
  set('tier', mode ? 'Equal rates' : state?.member ? 'Level ' + state.level : 'Spot');
  set('available', state ? amountText(available, side) + ' free' : '— available');
  set('value', value ? amountText(value) : '—');
  set('fee-label', side ? '10 bps at limit' : 'Fee ceiling · 10 bps');
  set('max-fee', value ? amountText(fee) : '—');
  set('hold-label', side ? 'SOL hold' : 'Cash hold');
  set('hold', value ? amountText(hold,side) : '—');
  set('fees', state ? rates() : '—');
  set('validation', reason || 'Staged until the next eligible tick.');
  $('validation').classList.toggle('negative', !!(reason && $('size').value && state?.member && living() && !pending));
  $('review').disabled = !!reason || busy;
  $('review').className = 'primary ' + color(side);
  set('review', 'Review ' + sideName(side).toLowerCase());
  return reason ? null : {q,p,fee,hold,kind};
}
function place(event) {
  event.preventDefault();
  const terms = ticket();
  if (!terms || busy) return;
  const {q,p,fee,hold,kind} = terms;
  const expiry = BigInt($('expiry').value);
  const args = [mode, state.round, key(), side, String(q), String(p)];
  const rows = [['Execution',orderKinds[kind]], ['Quantity', amountText(q,1)], [$('price-label').textContent, amountText(p)],
    [side ? '10 bps at limit' : 'Max fee',amountText(fee)],
    ['Duration', expiry ? expiry + ' demo seconds' : $('expiry').options[0].text],
    ['Staged hold',amountText(hold,side)]];
  const release = [
    'A later tick may fill all or part. Cancellation is sealed for 3 demo seconds.',
    'A later tick can fill part of the order. The remainder is cancelled. Cancellation is sealed for 3 demo seconds.',
    'A later tick must fill the entire size within your bound or cancel it. Cancellation is sealed for 3 demo seconds.',
    'Only add resting liquidity. A crossing order cancels on release. You can cancel immediately while staged.'
  ][kind];
  const resting = immediate(kind) ? '' : ' Resting orders release the hold and need free funds when matched.';
  const disclosure = release + resting + ' Fees are up to 10 bps on actual fills. ' + priority();
  const name = sideName(side) + ' ' + decimal(q) + ' SOL';
  function show(until) {
    if (kind || expiry) args.push(String(until));
    if (immediate(kind)) args.push(kind === 2);
    review(name, disclosure + (mode ? ' Round cutoff still applies.' : ''), rows,
      kind === 3 ? 'place_post_only' : immediate(kind) ? 'place_immediate' : expiry ? 'place_until' : 'place',
      args, 'Stage ' + sideName(side).toLowerCase());
  }
  if (!expiry) return show(0n);
  content('Checking deadline', '<p>Reading simulation time…</p>');
  const requestId = sequence;
  const anchor = $('modal-content').firstChild;
  post('query', {user,method:'clock_ns',args:[]}).then(now => {
    if (!$('dialog').open || !anchor.isConnected || sequence !== requestId) return;
    const until = BigInt(now) + expiry * NS;
    rows.splice(5,0,['Deadline (ns)', until]);
    show(until);
  }).catch(() => { if (anchor.isConnected) problem('Cannot verify the simulation clock. Try again.'); });
}
function wallet(withdraw) {
  const title = mode ? 'Retire cash' : withdraw ? 'Withdraw play funds' : 'Add play funds';
  content(title, `<p class="eyebrow">${user} · ${label()}</p>
    ${mode ? '<p>Retired cash still counts toward your final score. This transfer cannot be reversed. Only free ICPUSD can be retired.</p>'
      : `<p>Simulated balances only. Nothing moves to an external address. Remaining deposit allowance is ${amountText(state.allowance)}.</p>
         <label>Asset<select id="asset"><option value="0">ICPUSD</option><option value="1">SOL</option></select></label>`}
    <form id="movement">
      <div class="form-line"><label for="amount">Amount</label><span class="hint" id="fund-limit"></span></div>
      <div class="field"><input id="amount" inputmode="decimal" autocomplete="off" placeholder="0.00" maxlength="24"><span id="fund-unit">ICPUSD</span></div>
      <button class="primary">Review</button>
    </form>
    ${mode ? '' : `<button id="switch-flow" class="text wide">${withdraw ? 'Add play funds instead' : 'Withdraw play funds'}</button>`}`);
  let asset = 0;
  function showAsset() {
    asset = Number($('asset')?.value || 0);
    set('fund-unit', units[asset]);
    set('fund-limit', withdraw ? amountText(free(asset),asset) + ' free'
      : asset ? '10,000 SOL cumulative cap' : '100,000 ICPUSD cumulative cap');
    $('amount').value = '';
    visible('modal-error', false);
  }
  if (!mode) {
    $('asset').onchange = showAsset;
    $('switch-flow').onclick = () => wallet(!withdraw);
  }
  showAsset();
  $('movement').onsubmit = event => {
    event.preventDefault();
    const amount = atoms($('amount').value);
    if (!amount) return problem('Enter a positive amount with up to 8 decimals.');
    const cost = asset ? ceil(amount * BigInt(state.mark),E8) : amount;
    if (withdraw && amount > free(asset)) return problem('This exceeds the free balance.');
    if (!withdraw && (cost > BigInt(state.allowance) || (asset && amount > 10000n*E8))) return problem('This exceeds the deposit limit.');
    const rows = [['Amount',amountText(amount,asset)], [withdraw ? 'Free after' : 'Est. free after',amountText(free(asset) + (withdraw ? -amount : amount),asset)]];
    if (!withdraw) rows.push(['Est. allowance used',amountText(cost)]);
    const message = mode ? 'Retirement permanently removes this cash from trading. It counts at par toward your final score.'
      : withdraw ? 'Your net deposit benchmark will fall. Withdrawing SOL can change future scores as the mark moves. No deposit allowance is restored.'
      : 'This adds simulated assets and increases your benchmark. The exchange deducts allowance at the mark when processed.';
    review(title, message, rows, withdraw ? 'withdraw' : 'deposit',
      [...(withdraw ? [mode,state.round] : []),asset,String(amount),key()], title);
  };
}

function showOperator() {
  const {round, phase, mark, standings} = state;
  const cutoff = mode && living() ? remaining() : 0n;
  const canTick = !mode || (living() && cutoff > 1n);
  const fields = (id, label, value, unit, action, disabled = false) => `<form id="${id}">
    <div class="form-line"><label for="${id}-input">${label}</label></div>
    <div class="field"><input id="${id}-input" inputmode="decimal" maxlength="24" autocomplete="off" value="${value}"><span>${unit}</span></div>
    <button ${disabled ? 'disabled' : ''}>${action}</button></form>`;
  let controls = '';
  if (living()) controls = fields('tick','Next SOL mark',decimal(mark),'ICPUSD','Publish mark · +1s',!canTick) +
    `<p class="hint">${canTick ? 'Price from 1 to 100,000. A tick may fill active orders.' : 'At the last second a tick would miss cutoff. Advance to cutoff to close trading.'}</p>`;
  if (mode && phase === 0) controls = fields('start','Round duration','300','seconds','Review round start',!standings.length) +
    `<p class="hint">${standings.length ? '30 to 86,400 seconds. Switch players before starting to add entrants.' : 'Join as a player before starting the round.'}</p>`;
  if (phase === 2) controls = `<button class="wide" id="finalize">Finalize at ${fmt(mark)} ICPUSD</button>`;
  if (phase === 3) controls = '<button class="wide" id="next">Open next lobby</button>';
  content('Operator controls', `<p class="eyebrow">${label()} · Local simulation</p>
    <p>Operator actions affect every player. The clock is shared across both modes and only moves on ticks or manual advances.</p>
    ${totals([['Demo time',state.now + ' s'],['Current mark',amountText(mark)],...(cutoff ? [['Time to cutoff',cutoff + ' s']] : [])])}
    ${controls}
    <details ${canTick ? '' : 'open'}><summary>Advance shared clock</summary>
      ${fields('advance','Time to add','3','seconds','Review time change')}
      ${cutoff ? '<button id="cutoff" class="wide">Advance to cutoff</button>' : ''}
    </details>`);
  if ($('start')) $('start').onsubmit = event => {
    event.preventDefault();
    const duration = Number($('start-input').value);
    if (!Number.isInteger(duration) || duration < 30 || duration > 86400) return problem('Choose 30 to 86,400 whole seconds.');
    review('Start Ranked round', 'Lock the roster and grant each entrant 250 ICPUSD. The starting mark sets the final valuation unless a newer live mark is published.',
      [['Joined',standings.length], ['Duration',duration + 's']], 'start_round', [round, duration], 'Start round');
  };
  if ($('tick')) $('tick').onsubmit = event => {
    event.preventDefault();
    if (!canTick) return;
    const price = atoms($('tick-input').value);
    if (!price || price < E8 || price > 100000n * E8) return problem('Choose a price from 1 to 100,000 with up to 8 decimals.');
    review('Publish market tick', 'Advance the shared clock by one second and process eligible orders. The last live Ranked mark determines final valuation.',
      [['Current',amountText(mark)],['New mark',amountText(price)]], 'tick_market',[mode,round,String(price)], 'Publish mark');
  };
  function advance(seconds) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return problem('Use 1 to 86,400 whole seconds.');
    review('Advance shared clock', 'This affects both modes and can expire orders or end the Ranked round. The clock cannot move backwards. Only a price tick matches orders.',
      [['Advance by',seconds + 's']], 'advance', [seconds], 'Advance time');
  }
  $('advance').onsubmit = event => {
    event.preventDefault();
    advance(Number($('advance-input').value));
  };
  if ($('cutoff')) $('cutoff').onclick = () => advance(Number(cutoff));
  if ($('finalize')) $('finalize').onclick = () =>
    review('Finalize standings', 'Close remaining orders, release holds and make scores official. The exchange will verify this is the last live mark.',
      [['Round',round],['Closing mark',amountText(mark)]], 'finalize',[round,mark], 'Finalize round');
  if ($('next')) $('next').onclick = () =>
    review('Open next lobby', 'Archive the latest standings and clear Ranked balances, orders and history. Open play is unchanged.',
      [['New round',BigInt(round) + 1n]],'next_round',[round], 'Open next lobby');
}
function showRules() {
  content('Trading rules', `<p class="eyebrow">${mode ? 'Ranked' : 'Open play'} · Local simulation</p>
    <p>All assets are simulated. Anyone at this local demo can switch players and operate the shared clock and prices. No prizes or transfers to external accounts.</p>
    <h3>${mode ? 'Opt in each round' : 'An independent sandbox'}</h3>
    <p>${mode ? 'Join before the operator starts the round. Everyone starts with 250 ICPUSD. You can retire free cash permanently at par. The last live mark sets the final SOL value.'
      : 'Claim 250 ICPUSD once. Additional credits count toward a 100,000 ICPUSD play cap including the claim, with at most 10,000 SOL deposited in total. Withdrawals leave the allowance unchanged.'}</p>
    <h3>Order lifecycle</h3>
    <p>Minimum 10 ICPUSD. Limits must be within 5% of the mark. Market and fill-or-kill orders require a price bound 1–25% away. Market orders cancel any remainder. Fill or kill requires the full quantity.</p>
    <p>A staged buy locks rounded-up cost plus a 10 bps fee ceiling. Sells lock SOL. Cancel after 3 simulation seconds or when resting. Post-only orders can be cancelled immediately and never take liquidity on release.</p>
    <p>A later tick can release the order. The dealer offers up to 1 SOL on each side per tick at the mark, subject to inventory. Equal or better user quotes have priority. Resting orders compete by price then time, release their holds and may fail if funds are spent elsewhere.</p>
    <h3>Fees and priority</h3><p>${state ? rates() + '. ' : ''}One basis point is 0.01%. Each party pays on actual fills. ${priority()}</p>
    <h3>Scoring</h3><p>${formula()}</p>`);
}

function book() {
  const levels = [new Map(), new Map()];
  let largest = 1n;
  for (const quote of state?.book || []) {
    const group = levels[quote.side], price = BigInt(quote.price);
    const total = (group.get(price) || 0n) + BigInt(quote.quantity);
    group.set(price,total);
    if (total > largest) largest = total;
  }
  levels.forEach((group, index) => {
    const id = index ? 'asks' : 'bids';
    const rows = [...group.entries()].sort(([a],[b]) => (a > b ? 1 : -1) * (index ? 1 : -1));
    set(index ? 'ask' : 'bid', rows.length ? fmt(rows[0][0]) : '—');
    updateHtml(id, rows.map(([p,q]) => `<button class="level" data-price="${p}" aria-label="${sideName(1-index)} at ${fmt(p)}">
      <i></i><span class="${color(index)}">${fmt(p)}</span><span>${fmt(q)}</span></button>`).join('') ||
      `<div class="empty">${state ? 'No resting ' + id : '—'}</div>`);
    [...$(id).querySelectorAll('i')].forEach((bar,i) => {
      bar.style.width = (rows[i][1] * 100n / largest) + '%';
    });
  });
  set('book-note', 'Dealer depth at mark · Up to 1 SOL per side on each tick');
}
function table(headers, rows, empty, tip = '') {
  if (!rows.length) return `<div class="empty"><strong>${empty}</strong>${tip}</div>`;
  return `<table class="table"><thead><tr>${headers.map(h => '<th>' + h + '</th>').join('')}</tr></thead>
    <tbody>${rows.map(({values,mine}) => `<tr${mine ? ' class="mine"' : ''}>${values.map((v,i) =>
      `<td><span class="td-label">${headers[i]}</span><span>${v}</span></td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function orderState(order) {
  return ['','Staged',BigInt(order.filled) ? 'Partial' : 'Resting','Filled','Cancelled','Expired'][order.status] || 'Unknown';
}
function standings(rows, archive = false) {
  return table(['Rank','Seat','Score · ICPUSD'], [...rows].sort(rankSort).map(row => {
    const mine = !archive && row.player === state.player;
    return {mine, values:[row.rank || '—', `#${row.player}${mine ? ' · You' : ''}`, row.rank ? score(row.score) : '—']};
  }), 'No players yet', archive ? '' : 'Join to take a seat.');
}
function selectTab(name) {
  tab = name;
  all('[data-tab]').forEach(button => button.setAttribute('aria-pressed', button.dataset.tab === tab));
  if (!state) return updateHtml('records','');
  set('order-count',state.orders.filter(active).length);
  if (tab === 'board') {
    const title = mode ? ['Roster','Provisional','Awaiting final valuation','Official'][state.phase] : 'Open play';
    updateHtml('records', `<div class="caption"><strong>${title}</strong> · ${formula()}
      ${mode && BigInt(state.round)>1n ? '<button class="text" id="previous">Previous round</button>' : ''}</div>` +
      standings(state.standings));
    if ($('previous')) $('previous').onclick = async () => {
      content('Previous standings','<p>Loading archived standings…</p>');
      const anchor = $('modal-content').firstChild;
      try {
        const rows = await post('query',{user,method:'previous_standings',args:[]});
        if (anchor.isConnected) content('Previous standings',standings(rows,true));
      } catch { if (anchor.isConnected) problem('Archived standings unavailable.'); }
    };
  } else if (tab === 'fills') {
    const who = seat => seat ? '#' + seat + (state.player === seat ? ' · You' : '') : 'Dealer';
    updateHtml('records', table(['Fill','Price · ICPUSD','Size · SOL','Buyer','Seller'], [...state.trades].sort(byNewest).map(t =>
      ({mine:state.member && [t.buyer,t.seller].includes(state.player),values:['#' + BigInt(t.id),fmt(t.price),fmt(t.quantity),who(t.buyer),who(t.seller)]})),
      'No trades yet', 'Recent public fills will appear here.'));
  } else {
    updateHtml('records', table(['Order','Side','Limit','Filled / SOL','Fee','Status','Action'],
      [...state.orders].sort(byNewest).map(o => {
        const wait = BigInt(o.created) + 3n - BigInt(state.now);
        const sealed = o.status === 1 && o.kind !== 3 && wait > 0n;
        const cancel = active(o) && living() ? (sealed ? `Sealed ${wait}s` : `<button class="text" data-cancel="${BigInt(o.id)}">Cancel</button>`) : '—';
        const details = `<button class="text" data-order="${BigInt(o.id)}">#${BigInt(o.id)}</button>`;
        return {values:[details,`<span class="${color(o.side)}">${sideName(o.side)}</span>`,fmt(o.price),
          `${fmt(o.filled)} / ${fmt(o.quantity)}`,fmt(o.fee),orderState(o),cancel]};
      }), 'No orders yet','Review a limit order to get started. Your orders and receipts will appear here.'));
  }
}
function orderDetails(order, cancel) {
  const rows = [['Order', '#' + order.id + ' · ' + orderState(order)], [sideName(order.side),amountText(order.quantity,1)],
    ['Limit',amountText(order.price)], ['Filled',amountText(order.filled,1)],['Unfilled', amountText(order.remaining,1)],
    ['Paid fees',amountText(order.fee)]];
  if (cancel) return review('Cancel order', 'A cancellation only affects unfilled size. Any fills already settled are final.', rows, 'cancel', [mode,state.round,order.id], 'Cancel remaining');
  rows.push(['Execution',orderKinds[order.kind ?? 0]], ['Deadline (ns)', BigInt(order.deadline_ns || 0) ? order.deadline_ns : 'None'], ['Receipt key',order.key]);
  content('Order receipt', `<p class="eyebrow">${user} · ${label()}</p>${totals(rows)}`);
}

const orderKinds = ['Limit','Immediate or cancel','Fill or kill','Post only'];
function render() {
  set('connection', online ? 'Simulation' : refreshing ? 'Connecting' : 'Offline');
  $('dot').classList.toggle('online', online);
  visible('offline', !online && !refreshing);
  set('offline','Exchange unavailable. Balances may be stale. Refresh to reconnect.');
  for (const id of ['user','open','ranked','refresh']) $(id).disabled = busy;
  $('account-link').hidden = !!mode;
  $('account-link').inert = busy;
  $('activity-link').inert = busy;
  set('mark', state ? fmt(state.mark) : '—');
  const latest = state && [...state.trades].sort(byNewest)[0];
  set('last',latest ? fmt(latest.price) : '—');
  set('cash',state ? fmt(free(0)) : '—');
  set('cash-held',state ? fmt(state.held_cash) : '—');
  set('sol',state ? fmt(free(1)) : '—');
  set('sol-held',state ? fmt(state.held_sol) : '—');
  set('manage',mode ? 'Retire cash' : 'Manage');
  set('wallet-note',state ? (mode ? `${amountText(state.retired)} retired · Round ${state.round}`
    : state.member ? `${amountText(state.allowance)} deposit allowance left` : 'Claim your one-time Open play balance.') : '');
  summary();
  book();
  selectTab(tab);
  if (!state) set('order-count', '0');
  ticket();
  if (busy) visible('pending', false);
  else renderPending();
  const blocked = !online || busy || !!pending;
  const cannotTrade = blocked || !living() || !state.member;
  $('manage').disabled = cannotTrade;
  all('#order input, #order select, #order button:not(#review), .level').forEach(el => { el.disabled = cannotTrade; });
  all('.operator, #primary, [data-cancel]').forEach(el => { el.disabled = blocked; });
  all('#pending button').forEach(el => { el.disabled = busy; });
  $('rules').disabled = busy;
}
function resetBound() {
  const mark = BigInt(state.mark);
  const bound = side ? ceil(mark * 95n,100n) : mark*105n/100n;
  $('price').value = decimal(immediate(Number($('kind').value)) ? bound : mark);
  ticket();
}
$('order').onsubmit = place;
$('order').oninput = ticket;
$('kind').onchange = resetBound;
$('use-mark').onclick = resetBound;
$('user').onchange = () => selectScope($('user').value, mode);
$('refresh').onclick = refresh;
$('manage').onclick = () => wallet(!!mode);
$('rules').onclick = showRules;
$('dismiss').onclick = () => $('dialog').close();
all('[data-tab]').forEach(b => b.onclick = () => selectTab(b.dataset.tab));
all('[data-mode]').forEach(b => b.onclick = () => {
  const choice = Number(b.dataset.mode);
  if (choice !== mode) selectScope(user,choice);
});
all('.operator').forEach(b => b.onclick = showOperator);
all('[data-side]').forEach(b => b.onclick = () => {
  const choice = Number(b.dataset.side);
  if (choice === side) return;
  side = choice;
  $('size').value = '';
  if ($('kind').value !== '0') resetBound();
  ticket();
});
all('[data-pct]').forEach(b => b.onclick = () => {
  const balance = free(side) * BigInt(b.dataset.pct) / 100n;
  const price = atoms($('price').value);
  if (!side && !price) return $('price').focus();
  const q = side ? balance : (balance*1000n/1001n) * E8 / price;
  $('size').value = decimal(q > 10000n*E8 ? 10000n*E8 : q);
  ticket();
});
all('#bids,#asks').forEach(group => group.onclick = event => {
  const b = event.target.closest('[data-price]');
  if (!b || b.disabled) return;
  side = Number(group.id === 'bids');
  $('kind').value = '0';
  $('price').value = decimal(b.dataset.price);
  $('size').value = '';
  $('size').focus();
  ticket();
});
$('records').onclick = event => {
  const b = event.target.closest('[data-cancel],[data-order]');
  if (!b || b.disabled || busy) return;
  const order = state.orders.find(o => o.id === (b.dataset.order || b.dataset.cancel));
  if (order) orderDetails(order, !!b.dataset.cancel);
};
selectScope(user,mode);
setInterval(() => {
  if (!document.hidden && !refreshing) refresh();
}, 4000);
