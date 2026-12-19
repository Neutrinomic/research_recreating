// Keep the original #docs routes and reading order. These instructions describe
// the local ledger desk. All content is static, including the worked examples.
const groups = [
  'Start here', 'Trading', 'Costs and rewards', 'Beyond spot',
  'Money and data', 'Managing orders', 'About this version',
];

export const topics = [
  {
    slug: 'launch', group: 0, title: 'Start on the local desk',
    body: [
      'Use test tokens only. This disposable PocketIC installation has no real sign-in. Anyone with local access can choose a test identity. Never send real funds to these addresses.',
      'Pick Alice or Bo for a funded ledger wallet. Cy starts empty. Open Transfer funds to move test tokens to the exchange. Only your exchange balance marked Spendable can fund a new order.',
      'Keep the runner open while checking a payment. Stopping it deletes the installation, including balances and receipts.',
    ],
    related: ['custody', 'welcome', 'ledger'],
  },
  {
    slug: 'welcome', group: 0, title: 'Try a partial fill',
    body: [
      'On an empty ckBTC book, deposit 250 ckUSDC as Alice. Switch to Bo, deposit 1 ckBTC and sell 1 at a limit of 100. Switch back to Alice and buy 2 at a limit of 101. Review and confirm each action.',
      'One ckBTC fills at 100. Alice pays 100.10 including the taker fee. The other unit holds 101.101, leaving 48.799 spendable. Cancel the remainder under My orders to free that hold. Alice now has 149.90 ckUSDC and 1 ckBTC.',
      'If a response is missing, use Check status before continuing. Switching identities or closing the tab leaves committed orders in place.',
    ],
    related: ['markets', 'fees', 'market-making'],
  },
  {
    slug: 'platform', group: 0, title: 'Reviews, pauses and capacity',
    body: [
      'Check the identity, asset, ledger, amounts and fees before confirming. A review expires after 90 seconds or at an earlier instruction deadline. If the market or account changes, refresh and review again.',
      'An unavailable wallet balance is unknown. Refresh before making another transfer. During a trading pause you can check receipts, cancel orders and withdraw assets that are not frozen.',
      'The test exchange shares 128 active order slots across all markets. It moves closed orders and fills into history as space is needed. A cross-swap needs room for both orders. The shared journal limits lifetime activity, including payments. If capacity runs out, check existing receipts before trying again.',
    ],
    related: ['ledger', 'custody'],
  },
  {
    slug: 'swap', group: 1, title: 'Swap between two assets',
    body: [
      'For a direct swap with ckUSDC, select the market and open Direct swap. A buy spends up to a ckUSDC budget including fees. A sale spends up to the base quantity and deducts fees from proceeds. Enter a maximum buy price or minimum sale price and a positive minimum output for the whole swap.',
      'Exact buys set a fixed quantity from your budget and price cap, rounding down to fit the fee. Better prices leave cash unused. Exact sales must sell the full quantity. Allow partial fill lets you use less input if the minimum output is still met. The exchange rounds down each 0.10% taker fee separately.',
      'Select Preview swap. Check expected balances, unused input and expiry, then review and confirm. The deadline runs from preview. No funds are reserved. The book can change before confirmation. A self-cross, missed minimum or insufficient exact depth kills the whole swap. No remainder rests.',
      'A killed swap has a final receipt and no trade. A refused request was never admitted. After a lost reply use Check status with the original identity. Find previous outcomes under Direct swap receipts using the original key. A missing receipt is inconclusive. Never repeat the swap to check it.',
      'For a cross-swap, choose the market for the asset to sell and open Swap. Select a different asset to receive. Enter both exact quantities, a minimum sale price and a maximum purchase price in ckUSDC per token.',
      'Both orders must fill in full within the same two-minute deadline. The sale must cover the purchase and both taker fees. Your other ckUSDC stays untouched. A shortfall, self-cross or insufficient depth cancels both legs.',
      'To allow a partial swap, open the separate panel under the exact swap. Set the most you will sell and both price limits. The absolute minimum is the least you will receive on any fill. The minimum for full sale scales with the fraction sold. For example, selling half with a full-sale minimum of 10 requires at least 5, even if your absolute minimum is 3.',
      'Preview both books and check every projected fill, fee, balance and expiry. The exchange chooses the largest affordable purchase and sells only what it needs. It spends no existing ckUSDC. If that purchase misses either minimum, both legs cancel without searching for a smaller swap. Any unused tokens and surplus ckUSDC remain free.',
      'A partial swap never turns into a sale alone. Open a separate direct sale to review new terms for cash. After a lost reply select Check status. Under Partial swap receipts use the original sale key to check both legs together. A missing receipt is inconclusive. Never repeat the swap to check it.',
      'For example, selling 0.1 ckETH at 100 and buying 0.05 ckSOL at 100 leaves 4.985 ckUSDC after fees. Actual prices and per-fill rounding may differ from the preview. Check both markets after a lost reply.',
    ],
    related: ['fees', 'matching', 'data'],
  },
  {
    slug: 'markets', group: 1, title: 'Place a spot order',
    body: [
      'Select ckBTC, ckETH, ICP or ckSOL against ckUSDC. Pick Buy or Sell. Enter a base quantity and a maximum buy price or minimum sell price. Selecting a book price copies it into the ticket.',
      'Limit leaves a funded remainder on the book. Immediate or cancel (IOC) takes available fills and cancels the rest. Fill or kill (FOK) requires the full size. Post only cannot take liquidity and ends unfilled if it would cross.',
      'Choose Until cancelled, 1 minute or 1 hour. A rolling cancel timer can end the order earlier. Check My orders and your fills after confirmation. A review is an estimate, never a guaranteed fill.',
      'Wait for the next price round defaults to fill or kill. Choose Limit to allow partial fills. Refresh staged orders to see the pricing epoch. A 5, 10 or 15 second deadline from review requires a qualifying round dispatched after acceptance. The exchange reserves all required funds. An open remainder can trade as a maker at the effective limit until expiry.',
      'The optional 30-second stall policy allows a decision starting 15 seconds after acceptance. A qualifying later round still takes priority. Otherwise fill or kill refunds in full. A limit can match customer orders using a prior reference up to 180 seconds old. A buy can pay at most 102% of that reference and a sale requires at least 98%. Your tighter limit wins. Without a usable reference, the reserve returns in full.',
      'While waiting you cannot cancel for the first 3 seconds. A later active round also blocks cancellation until 15 seconds after acceptance. After release, cancelling the remainder keeps earlier fills. Check a held order by its original key to review cancellation. No execution can occur at or after the deadline, but delayed cleanup can keep the reserve locked longer. Use Check status after a lost reply. A missing receipt is inconclusive.',
    ],
    related: ['matching', 'market-making', 'fees'],
  },
  {
    slug: 'matching', group: 1, title: 'Priority and reserved funds',
    body: [
      'The best eligible price wins. At that price the earliest accepted order goes first. A resting maker sets the fill price. No one earns faster matching by trading more.',
      'A sell reserves base tokens. A buy reserves the limit cost rounded up plus a fee ceiling of 0.10% rounded up. Open quantities keep their holds. Cancellation frees only the remaining hold. Completed fills and fees stand.',
      'You cannot trade with yourself. An ordinary crossing order can cancel your opposing resting order. Review the warning before placing it.',
    ],
    related: ['markets', 'fees', 'liquidity'],
  },
  {
    slug: 'liquidity', group: 1, title: 'Depth and liquidity',
    body: [
      'Asks offer tokens for sale. Bids offer to buy them. The spread is the gap between the best available prices. Refresh for the latest snapshot. Orders can fill, expire or disappear before you confirm.',
      'The original automated market maker (AMM) is absent here. An empty side needs another customer to post a funded quote. A limit can remain open indefinitely.',
    ],
    related: ['markets', 'oracle'],
  },
  {
    slug: 'oracle', group: 1, title: 'Prices and warnings',
    body: [
      'Customer orders set execution prices in ckUSDC. Check USD reference shows separate local test readings and their age. The test sources have no live feed. The optional 30-second stall policy can tighten a limit using a prior reference. It assumes 1 USD = 1 ckUSDC. No currency is converted.',
      'When the local price guard is on, every new limit uses the same test rate. It needs a mark observed within 180 seconds. Limits may range from 1% to 100 times the mark. When a buy reaches the best ask or a sale reaches the best bid, the limit must also be within 5% of the mark. The exchange counts your own live quotes, too.',
      'This check applies to each submitted limit, including both legs of a swap. Fills can still be far from the mark. Refresh to see the latest publication. If the mark goes stale, you can still check receipts and cancel eligible orders.',
      'A limit at least 5% through the best opposing price triggers a review warning. It can still execute. Check the side, decimal point and worst acceptable price before confirming.',
    ],
    related: ['markets', 'data'],
  },
  {
    slug: 'arbitrage', group: 1, title: 'Arbitrage and price differences',
    body: [
      'The original simulated arbitrage trader does not rebalance these books. Prices may differ widely across markets. Compare funded depth and fees on both legs before swapping.',
    ],
    related: ['swap', 'liquidity'],
  },
  {
    slug: 'fees', group: 2, title: 'Trading and ledger fees',
    body: [
      'The maker pays 0.05% and the taker pays 0.10% of each fill in ckUSDC, rounded down separately. At 100 ckUSDC a resting seller receives 99.95 and an incoming buyer pays 100.10.',
      'The smallest ckUSDC unit is 0.000001. A fill whose gross rounds down to zero cannot settle. Prices support up to eight decimal places.',
      'Approval, transfer and revocation each have a separate ledger fee. Read the total debit on the review. An unsuccessful pull can still cost the approval fee.',
    ],
    related: ['custody', 'matching', 'levels'],
  },
  {
    slug: 'levels', group: 2, title: 'Fee levels and access',
    body: [
      'The original volume and quote-uptime levels are inactive. Every local identity uses the same maker and taker rates and price-time priority.',
    ],
    related: ['fees', 'matching'],
  },
  {
    slug: 'badges', group: 2, title: 'Badges and progress',
    body: [
      'The original game awarded badges. This desk has no badge progress or trading rewards. Use your exchange balances and fill records to check what changed.',
    ],
    related: ['data', 'prizes'],
  },
  {
    slug: 'margin', group: 3, title: 'Margin and borrowing',
    body: [
      'This desk supports funded spot trades only. The original margin pools, leverage, borrowing and liquidations are unavailable. A held balance cannot fund another order or withdrawal.',
    ],
    related: ['matching', 'custody'],
  },
  {
    slug: 'earn', group: 3, title: 'Earn and insurance',
    body: [
      'The original LP vault and insurance staking are unavailable. Deposits fund your spot balance. They earn no yield and offer no insurance against trading losses.',
    ],
    related: ['custody', 'liquidity'],
  },
  {
    slug: 'custody', group: 4, title: 'Deposit or withdraw',
    body: [
      'Open Transfer funds. Check Accounts and ledger. Enter the amount to receive in whole-token units. Decimal limits are 6 for ckUSDC, 8 for ckBTC and ICP, 9 for ckSOL and 18 for ckETH.',
      'ICRC-2 approves one pull for ten minutes. Depositing 250 ckUSDC debits 250.002 including approval and transfer fees. If the pull fails, check the remaining allowance. Let it expire for free or review revocation for one more fee.',
      'ICRC-1 prepares a ticket before the wallet sends once. Never send manually. Wait for ledger verification before spending the credit. If a reply is lost, keep the original request key and block index.',
      'Withdraw pays your own default ledger account only. Use maximum after fee excludes order holds and pending withdrawals. It still requires confirmation. You can cancel an unsent withdrawal or pull before dispatch.',
    ],
    related: ['ledger', 'fees', 'platform'],
  },
  {
    slug: 'ledger', group: 4, title: 'Recover a lost payment reply',
    body: [
      'Stay on the original installation. Select the same identity and use Check status or enter the request key in Transfer history. An empty result, expiry or timeout does not prove a payment failed. Never send a second deposit.',
      'Have the original receipt? Use Verify ledger block with its index, including zero. Verification reads the selected ledger without sending money again. A direct deposit needs its original block even after expiry.',
      'For an uncertain pull or withdrawal, use Retry once only when offered and after checking the original dated terms. Never renew the approval to recover a payment. If a posting is queued, check its status.',
      'For a pull or withdrawal without a known block, wait until after the displayed cutoff for Scan history. This may take over 24 hours and five minutes. Confirm each page of up to eight blocks. A gap keeps the result unresolved. A proven absent withdrawal frees its amount and fee. An absent pull adds no balance.',
    ],
    related: ['custody', 'data'],
  },
  {
    slug: 'data', group: 4, title: 'Trades and private history',
    body: [
      'Open Chart and recent trades for the last price, 24-hour volume and change. Choose one of seven intervals to see up to 100 occupied candles. Gaps between candles mean there were no trades. Group prices to combine levels, or select Exact. The spread always uses real prices.',
      'Show older trades reveals up to 100 executions at a time, newest first. Further pages replace the list and keep the chart and totals fixed. Back to latest returns to the start of this snapshot. Refresh to include new trades.',
      'Download my history saves a private JSON file with balances, orders, fills and transfers at one exchange revision. Account activity and changes lets you filter the timeline and save matching rows. External wallet activity and approval fees are excluded. Keep these files private.',
      'This installation has no permanent public archive, explorer or assistant like the original venue.',
    ],
    related: ['ledger', 'platform'],
  },
  {
    slug: 'market-making', group: 5, title: 'Cancel, replace or set a timer',
    body: [
      'In My orders, cancel a live remainder or release an expired hold. Bulk cancellation covers resting orders through the last reviewed ID in one or all markets. It excludes private waiting orders and later IDs. Earlier fills are final.',
      'Replace a resting order immediately to let the new limit take liquidity at once. Or choose Replace with a staged limit for a resting or waiting order. The new limit loses priority in either case. Cancellation stands even if the new limit fails.',
      'For a staged replacement, choose 5, 10 or 15 seconds from review for a new price round. Choosing 30 seconds allows the stall policy. Partial fills are possible and the remainder can rest until the deadline. A waiting order that becomes a resting order needs a fresh review.',
      'When the price guard is on, review the publication and the best opposite price before replacing. A changed price, round or epoch stops the request before cancellation. An unchanged out-of-range limit can leave you with a cancelled original and no successor. Go back to edit the price or cancel directly.',
      'After reply loss use Check status. Check the original order and the replacement before trading again. While a staged replacement is unconfirmed you can separately review a withdrawal from your free balance. This leaves the replacement unresolved.',
      'Cancel after inactivity covers every market. The window is 5 to 86,400 seconds. Zero selects five seconds. Use Review turning off to disarm. A committed new order, cancellation or swap restarts the window. Refresh and closing the tab do not.',
      'At the cutoff, open quantities stop matching. Visible refunds can take longer. The timer disarms after firing and never releases a withdrawal lock.',
    ],
    related: ['matching', 'markets'],
  },
  {
    slug: 'prizes', group: 6, title: 'Competition and prizes',
    body: [
      'There is no leaderboard, prize or bounty on this installation. Test gains and losses have no monetary value. The original competition rules do not apply.',
    ],
    related: ['launch', 'badges'],
  },
  {
    slug: 'changelog', group: 6, title: 'What changed from the original',
    body: [
      'Five local ICRC ledgers replace the simulated Bridge. Four funded spot books settle in ckUSDC instead of ICPUSD. Orders can match immediately and resting quantities keep their holds.',
      'Direct swaps use one funded book and support exact or partial execution. Both legs of a cross-swap settle together or neither fills. The local identity selector and disposable receipts are for testing only.',
    ],
    related: ['launch', 'custody', 'swap'],
  },
];

const bySlug = new Map(topics.map(topic => [topic.slug, topic]));

// Keep unrelated desk anchors intact. Unknown guide pages land on launch.
export function guideTopic(hash) {
  if (hash !== '#docs' && !hash.startsWith('#docs/')) return null;
  return bySlug.get(hash.slice(6)) ?? topics[0];
}

export function searchGuide(query) {
  const words = query.toLowerCase().trim().split(/\s+/);
  return topics.filter(({slug, title, body}) => {
    const text = [slug, title, ...body].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}



// The guide shares only fragment navigation with the desk. No account data,
// form state, storage or network access is needed to read a topic.
export function mountGuide(triggerElement) {
  const doc = triggerElement.ownerDocument;
  const view = doc.defaultView;
  const create = (tag, text, attrs = {}) => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const link = (topic, prefix = '') => create('a', prefix + topic.title, {href: '#docs/' + topic.slug});
  const dialog = create('dialog', '', {id: 'deskGuide', 'aria-labelledby': 'guideTitle'});
  const bar = create('div', '', {class: 'guide-bar'});
  const close = create('button', 'Close guide', {type: 'button'});
  bar.append(create('h2', 'Desk guide', {id: 'guideTitle'}), close);
  const body = create('div', '', {class: 'guide-body'});
  const nav = create('nav', '', {'aria-label': 'Guide topics'});
  const search = create('input', '', {type: 'search', id: 'guideSearch', autocomplete: 'off',
    'aria-controls': 'guideIndex', placeholder: 'Try “lost reply”'});
  const count = create('p', '', {role: 'status'});
  const index = create('div', '', {id: 'guideIndex', class: 'guide-index'});
  const jump = create('label', 'Choose a topic', {class: 'guide-jump'});
  const select = create('select');
  for (const group of groups) {
    const options = create('optgroup', '', {label: group});
    for (const topic of topics.filter(t => groups[t.group] === group)) {
      options.append(create('option', topic.title, {value: topic.slug}));
    }
    select.append(options);
  }
  jump.append(select);
  nav.append(create('label', 'Search guide', {for: 'guideSearch'}), search, count, index, jump);
  const article = create('article', '', {'aria-labelledby': 'guideTopic'});
  const heading = create('h3', '', {id: 'guideTopic', tabindex: '-1', autofocus: ''});
  body.append(nav, article);
  dialog.append(bar, body);
  doc.body.append(dialog);
  triggerElement.setAttribute('aria-haspopup', 'dialog');
  triggerElement.setAttribute('aria-controls', dialog.id);

  function filter() {
    const query = search.value.trim();
    const matches = searchGuide(query);
    index.classList.toggle('filtering', !!query);
    count.textContent = !query ? '' : !matches.length ? 'No topics found. Try a shorter search.'
      : matches.length + (matches.length === 1 ? ' topic' : ' topics');
    index.replaceChildren();
    groups.forEach((name, group) => {
      const subset = matches.filter(topic => topic.group === group);
      if (!subset.length) return;
      const part = create('details');
      part.open = !!query || group === bySlug.get(select.value).group;
      part.append(create('summary', name));
      for (const topic of subset) {
        const anchor = link(topic);
        if (topic.slug === select.value) anchor.setAttribute('aria-current', 'page');
        part.append(anchor);
      }
      index.append(part);
    });
  }

  function show(topic) {
    search.value = '';
    select.value = topic.slug;
    filter();
    const i = topics.indexOf(topic);
    heading.textContent = topic.title;
    const related = create('nav', '', {'aria-label': 'Related topics', class: 'guide-related'});
    related.append(create('strong', 'See also'), ...topic.related.map(slug => link(bySlug.get(slug))));
    const pager = create('nav', '', {'aria-label': 'Guide pages', class: 'guide-pager'});
    if (i) pager.append(link(topics[i - 1], 'Previous · '));
    if (i + 1 < topics.length) pager.append(link(topics[i + 1], 'Next · '));
    article.replaceChildren(create('small', 'Topic ' + (i + 1) + ' of ' + topics.length),
      heading, ...topic.body.map(text => create('p', text)), related, pager);
    if (!dialog.open) dialog.showModal();
    body.scrollTop = 0;
    heading.focus({preventScroll: true});
  }

  let returnHash = '', opener;
  function route(event) {
    const topic = guideTopic(view.location.hash);
    if (topic) {
      // An existing payment or trade review keeps exclusive focus.
      if (!dialog.open && !doc.querySelector('dialog[open]')) {
        opener = doc.activeElement?.matches('button') ? doc.activeElement : triggerElement;
        if (event?.oldURL) {
          const previous = new URL(event.oldURL).hash;
          if (!guideTopic(previous)) returnHash = previous;
        }
      }
      if (dialog.open || !doc.querySelector('dialog[open]')) show(topic);
    } else {
      returnHash = view.location.hash;
      if (dialog.open) dialog.close();
    }
  }
  function open(event) {
    event.preventDefault();
    if (guideTopic(view.location.hash)) route();
    else view.location.hash = '#docs';
  }
  search.addEventListener('input', filter);
  select.addEventListener('change', () => { view.location.hash = '#docs/' + select.value; });
  // Selecting the page already open should still clear the search and refocus.
  index.addEventListener('click', event => {
    const anchor = event.target.closest('a');
    if (anchor && anchor.hash === view.location.hash && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      show(bySlug.get(select.value));
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    search.value = '';
    if (!dialog.open && guideTopic(view.location.hash)) {
      view.history.replaceState(view.history.state, '', returnHash || view.location.pathname + view.location.search);
      (opener?.isConnected ? opener : triggerElement).focus();
    }
  });
  triggerElement.addEventListener('click', open);
  view.addEventListener('hashchange', route);
  route();
  return dialog;
}
