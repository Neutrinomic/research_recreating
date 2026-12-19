import {atoms, display, pricing} from './amounts.mjs';

// One fill per leg at the two submitted limits, in native ckUSDC atoms.
// The bid's hold is a rounded-up reservation, not the actual purchase debit.
export function swapBudget(sale, purchase) {
  const net = sale.gross - sale.taker;
  const cost = purchase.gross + purchase.taker;
  return {net, cost, leftover:net - cost};
}

const quote = n => display(n, 6) + ' ckUSDC';
const risk = 'Existing ckUSDC at risk · 0 ckUSDC.';

function depthLevels(reply, target) {
  if (reply?.asset !== target || !Array.isArray(reply.asks)) throw Error('Wrong market.');
  const positive = n => {
    if ((typeof n !== 'string' && typeof n !== 'bigint') || !/^[1-9]\d{0,38}$/.test(n)) {
      throw Error('Invalid price or size.');
    }
    return BigInt(n);
  };
  return reply.asks.map(({price, amount}) => ({price:positive(price), amount:positive(amount)}));
}

export function setupSwapPreview({post, snapshot}) {
  const field = id => document.getElementById(id);
  const panel = field('swapDetail'), target = field('target');
  const sell = field('sellAmount'), floor = field('floor');
  const buy = field('buyAmount'), ceiling = field('ceiling');
  const symbol = field('targetSymbol'), estimate = field('swapEstimate'), depth = field('targetDepth');
  let active;

  function view() {
    const {user, market, current} = snapshot();
    const rows = current?.wallet?.assets, to = Number(target.value);
    if (!user || !market || !to || market === to || !rows?.[market] || !rows[to]) return;
    if (current.book && current.book.asset !== market) return;
    const scope = JSON.stringify([user, current.principal, current.exchange, market, to]);
    return {user, to, source:rows[market], destination:rows[to], scope};
  }

  function budget({source, destination}) {
    estimate.classList.remove('issue');
    if (![sell, floor, buy, ceiling].every(e => e.value.trim())) {
      estimate.textContent = 'Enter both quantities and prices to compare proceeds and cost. ' + risk;
      return;
    }
    try {
      const sale = pricing(atoms(sell.value, source.decimals), atoms(floor.value, 8), source.decimals);
      const purchase = pricing(atoms(buy.value, destination.decimals), atoms(ceiling.value, 8), destination.decimals);
      const {net, cost, leftover} = swapBudget(sale, purchase);
      // display() expects unsigned atoms. Keep the sign separate even for
      // sub-unit differences, where string padding could swallow a minus.
      const difference = leftover < 0n ? 'Shortfall -' + quote(-leftover)
        : leftover > 0n ? 'Surplus +' + quote(leftover) : 'Exact coverage · ' + quote(0n);
      const warning = leftover < 0n ? ' Better prices may cover the shortfall.' : '';
      estimate.classList.toggle('issue', leftover < 0n);
      estimate.textContent = 'At your limits, one fill per leg · Net sale ' + quote(net) +
        ' · Purchase including fees ' + quote(cost) + ' · ' + difference + '.' + warning + ' ' + risk;
    } catch (error) {
      estimate.textContent = error.message + ' ' + risk;
    }
  }

  function showDepth({destination, scope}) {
    if (active?.scope !== scope) {
      depth.textContent = '';
      return;
    }
    const {levels} = active;
    const name = destination.symbol;
    if (!levels) {
      depth.textContent = active.failed ? name + ' asks unavailable. Refresh to try again.'
        : 'Loading ' + name + ' asks…';
      return;
    }
    if (!levels.length) {
      depth.textContent = 'No ' + name + ' asks in this snapshot.';
      return;
    }
    const best = levels.reduce((p, level) => level.price < p ? level.price : p, levels[0].price);
    let text = 'Best observed ' + name + ' ask · ' + display(best, 8) + ' ckUSDC.';
    let limit;
    try {
      limit = atoms(ceiling.value, 8);
    } catch {
      depth.textContent = text + ' Enter a purchase limit to check depth.';
      return;
    }
    const available = levels.reduce((n, level) => level.price <= limit ? n + level.amount : n, 0n);
    text += ' Depth at or below your limit · ' + display(available, destination.decimals) + ' ' + name + '.';
    try {
      if (atoms(buy.value, destination.decimals) > available) text += ' Below the requested quantity.';
    } catch {
      // The order form handles incomplete or invalid quantities.
    }
    depth.textContent = text + ' Displayed depth can change and may include your own orders.';
  }

  function render() {
    const v = view();
    symbol.textContent = v?.destination.symbol ?? '';
    if (!v || !panel.open) {
      active = undefined;
      estimate.textContent = depth.textContent = '';
      estimate.classList.remove('issue');
      return;
    }
    budget(v);
    showDepth(v);
    return v;
  }

  function refresh(force = false) {
    const v = render();
    if (!v) return;
    if (active?.scope === v.scope && (!force || active.loading)) return active.request;
    const ticket = {scope:v.scope, loading:true};
    active = ticket;
    showDepth(v);
    ticket.request = (async () => {
      try {
        const reply = await post({type:'depth', user:v.user, market:v.to});
        ticket.levels = depthLevels(reply, v.to);
      } catch {
        ticket.failed = true;
      }
      ticket.loading = false;
      if (ticket !== active) return;
      const latest = view();
      if (!panel.open || latest?.scope !== v.scope) {
        active = undefined;
        depth.textContent = '';
        return;
      }
      showDepth(latest);
    })();
    return ticket.request;
  }

  panel.addEventListener('toggle', () => refresh());
  target.addEventListener('change', () => {
    buy.value = ceiling.value = '';
    refresh();
  });
  // Reprice and sum cached depth locally. Editing never requests another book.
  for (const input of [sell, floor, buy, ceiling]) input.addEventListener('input', render);
  return refresh;
}
