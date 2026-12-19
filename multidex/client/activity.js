'use strict';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
if (['Alice','Bo','Cy'].includes(query.get('user'))) $('user').value = query.get('user');
$('mode').value = query.get('mode') === '1' ? '1' : '0';
const assets = ['ICPUSD','SOL','ICP','ETH','BTC'];
let view;

function node(tag, text, style) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (style) item.className = style;
  return item;
}

function amount(value) {
  const n = BigInt(value);
  const fraction = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '');
  return String(n / 100000000n) + (fraction ? '.' + fraction : '');
}
const utc = ns => new Date(Number(BigInt(ns) / 1000000n)).toISOString().replace('T', ' ').slice(0, 19);
const label = method => method[0].toUpperCase() + method.slice(1).replaceAll('_', ' ');

// Amount, price, side and extra have different meanings for each command.
// Keep the original integers in downloads, including IDs and deadlines.
function detail(r) {
  const {op, side, amount: q, price: p} = r;
  const pool = 'Pool ' + side;
  if (r.method === 'place_post_only' || [5,11,12].includes(op)) {
    const kind = op === 11 ? 'IOC' : op === 12 ? 'FOK' : 'limit';
    return (side ? 'Sell ' : 'Buy ') + amount(q) + ' SOL · ' + kind + ' ' + amount(p);
  }
  switch (op) {
    case 1: return '250 ICPUSD grant';
    case 2: case 3: case 72: case 76: return amount(q) + ' ' + assets[side];
    case 6: return 'Order #' + r.key;
    case 30: return amount(q) + ' ICPUSD + ' + amount(p) + ' SOL';
    case 31: case 41: return amount(q) + ' shares';
    case 40: return amount(q) + ' ICPUSD';
    case 51: case 52: return pool + ' · ' + amount(q) + ' ICPUSD';
    case 53: return pool + ' · ' + amount(q) + ' ' + assets[p];
    case 54: case 55: case 56:
      return pool + [' · Buy ', ' · Sell ', ' · Close '][op - 54] + amount(q) + ' SOL';
    case 57: return pool + ' · Order #' + q;
    case 74: return assets[side];
    case 75: return 'Ticket #' + r.key;
    case 80: return amount(q) + ' ' + assets[(side >> 3) & 7] + ' → ' + assets[side & 7];
    case 81: return side + '% slippage · Minimum ' + amount(q);
    default: return '—';
  }
}

function cells(v, r) {
  if (v.public) return ['#' + r.id, amount(r.quantity), amount(r.price), amount(r.gross)];
  return ['#' + r.seq, utc(r.time_ns), v.mode ? 'Round ' + r.round : 'Open',
    label(r.method), detail(r), r.key === '0' ? '—' : r.key];
}

function render(v) {
  const term = $('filter').value.trim().toLowerCase();
  v.visible = v.rows.filter(r => !term || cells(v, r).join(' ').toLowerCase().includes(term));
  $('download').disabled = v.busy || !v.visible.length;
  $('older').disabled = v.busy || !v.next || v.next === '0';
  $('dot').classList.toggle('online', !!v.health && !v.error);
  $('error').hidden = !v.error;
  $('error').textContent = v.error || '';
  const count = v.visible.length + ' of ' + v.rows.length + ' loaded';
  const suffix = v.next !== '0' ? 'Older records available' :
    v.truncated ? 'Earlier records unavailable' : 'End of available history';
  $('status').textContent = v.busy ? 'Reading history…' : v.next ? count + ' · ' + suffix : 'History unavailable';
  $('asof').textContent = v.newest ? (v.public ? 'Trade' : 'Log') + ' snapshot #' + v.newest : '';
  if (!v.visible.length) {
    const empty = term ? 'No matching rows loaded.' : 'No records in this view.';
    $('records').replaceChildren(node('p', v.busy ? 'Loading…' : v.error || empty, 'empty'));
    return;
  }
  const headers = v.public ? ['Trade', 'Quantity · SOL', 'Price · ICPUSD', 'Gross · ICPUSD'] :
    ['Sequence', 'Time · UTC', 'Market', 'Accepted action', 'Details', 'Key or ID'];
  const table = node('table', '', 'table');
  const head = table.createTHead().insertRow();
  for (const text of headers) head.append(node('th', text));
  const body = table.createTBody();
  for (const r of v.visible) {
    const row = body.insertRow();
    cells(v, r).forEach((value, index) => {
      row.insertCell().append(node('span', headers[index], 'td-label'), value);
    });
  }
  $('records').replaceChildren(table);
}

async function read(v, method, args) {
  const headers = {'Content-Type':'application/json'};
  if (v.session) headers['X-Demo-Session'] = v.session;
  const response = await fetch('/api/query', {
    method:'POST', headers, body:JSON.stringify({user:v.user, method, args}),
    signal:AbortSignal.any([v.abort.signal, AbortSignal.timeout(15000)]),
  });
  const session = response.headers.get('X-Demo-Session');
  if (response.status === 409 || (v.session && session !== v.session)) throw new Error('restart');
  if (!response.ok || !session) throw new Error('offline');
  v.session = session;
  const data = await response.json();
  if (data.code !== 0) throw new Error(data.code === 2 ? 'expired' : 'offline');
  return data;
}

function health(v, data) {
  if (data.mode !== v.mode) throw new Error('expired');
  v.health = data;
  $('scope').textContent = (v.mode ? 'Ranked · Round ' + data.round : 'Open play') + ' · ' + v.user;
  $('stats').replaceChildren(...[
    ['Mark · ICPUSD', amount(data.mark)], ['Spot fills', data.spot_fills],
    ['Fees · ICPUSD', amount(data.spot_fees)],
    ['Shared log', data.recording ? data.log_records + ' / ' + data.log_limit : 'Paused'],
  ].map(([name,value]) => {
    const item = node('div', '');
    item.append(node('dt', name), node('dd', value));
    return item;
  }));
}

// next_before is an exclusive sequence in the venue log, even when the
// caller has no commands in a scanned page. Never page by visible row count.
async function load(v) {
  if (v.busy || v.next === '0') return;
  v.busy = true;
  v.error = '';
  render(v);
  try {
    if (!v.health) {
      const data = await read(v, 'venue_health', [v.mode]);
      if (view !== v) return;
      health(v, data);
    }
    const start = v.rows.length;
    do {
      const before = v.next ?? (v.public ? String(BigInt(v.health.spot_fills) + 1n) : '0');
      const page = v.public
        ? await read(v, 'spot_trades', [v.mode, v.health.round, before, 64])
        : await read(v, 'my_activity', [before, 64]);
      if (view !== v) return;
      const ceiling = before === '0' ? BigInt(page.newest) + 1n : BigInt(before);
      const next = BigInt(page.next_before);
      if (next >= ceiling || (v.oldest && BigInt(page.oldest) > BigInt(v.oldest))) throw new Error('expired');
      let prior = ceiling;
      for (const row of page.rows) {
        const id = BigInt(v.public ? row.id : row.seq);
        if (id >= prior || id < next || id < BigInt(page.oldest)) throw new Error('expired');
        prior = id;
      }
      v.newest ??= v.public ? v.health.spot_fills : page.newest;
      v.oldest ??= page.oldest;
      v.truncated = page.truncated;
      v.next = page.next_before;
      v.rows.push(...page.rows.filter(row => v.public || row.mode === v.mode));
    } while (v.next !== '0' && v.rows.length === start);
  } catch (error) {
    if (view !== v) return;
    if (['restart','expired'].includes(error.message)) {
      v.error = 'The session, round or retained records changed. Refresh for a new snapshot.';
      v.rows = [];
      v.next = v.newest = null;
    } else {
      v.error = 'Could not load history. Try again or refresh for a new snapshot.';
    }
  } finally {
    v.busy = false;
    if (view === v) render(v);
  }
}

function reset(isPublic) {
  view?.abort.abort();
  const user = $('user').value, mode = Number($('mode').value);
  view = {user, mode, public:isPublic, rows:[], abort:new AbortController()};
  const scope = '?user=' + user + '&mode=' + mode;
  $('home').href = $('trade').href = '/' + scope;
  $('account').href = '/portfolio.html?user=' + user;
  $('activity').href = '/activity.html' + scope + (isPublic ? '#trades' : '');
  history.replaceState(null, '', $('activity').href);
  document.body.classList.toggle('ranked', !!mode);
  $('avatar').textContent = user[0];
  $('scope').textContent = 'Loading…';
  $('stats').replaceChildren();
  $('filter').value = '';
  for (const id of ['mine', 'fills']) {
    const active = isPublic === (id === 'fills');
    $(id).setAttribute('aria-pressed', String(active));
    $(id).classList.toggle('primary', active);
  }
  $('description').textContent = isPublic
    ? 'Settled SOL trades in this market, newest first. The exchange retains up to 32. Gross excludes fees.'
    : user + ' · Accepted commands in ' + (mode ? 'all ranked rounds' : 'open play') +
      '. An accepted order may still be waiting for a fill. Gaps include other players and operator actions.';
  load(view);
}

$('download').onclick = () => {
  const v = view;
  if (v.busy || !v.visible.length) return;
  const data = {
    scope:v.public ? {market:'SOL/ICPUSD', mode:v.mode, round:v.health.round} :
      {user:v.user, mode:v.mode, rounds:'all'},
    source:v.public ? 'spot_trades' : 'my_activity',
    units:{monetary_decimals:8, timestamps:'nanoseconds', raw_command_parameters:!v.public},
    snapshot:{newest:v.newest, oldest:v.oldest, next_before:v.next, truncated:v.truncated},
    search:$('filter').value.trim(),
    rows:v.visible,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], {type:'application/json'});
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = ['multidex', v.public ? 'trades' : v.user, v.mode ? 'ranked' : 'open', v.newest].join('-') + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
$('mine').onclick = () => reset(false);
$('fills').onclick = () => reset(true);
$('older').onclick = () => load(view);
$('filter').oninput = () => render(view);
$('user').onchange = $('mode').onchange = $('refresh').onclick = () => reset(view.public);
reset(location.hash === '#trades');
