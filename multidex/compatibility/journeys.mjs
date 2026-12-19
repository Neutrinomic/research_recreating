// Exercise published Candid APIs on locally compiled Motoko, with no wallet mocks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@dfinity/principal';
import { idlFactory as backend } from './backend.mjs';
import { idlFactory as bridge } from './bridge.mjs';
import { idlFactory as archive } from './archive.mjs';

const unit = 100_000_000n;
const cash = 'ICPUSD', sol = 'SOL', market = 'SOL-ICPUSD', mark = 100n * unit;
const buy = { buy: null }, sell = { sell: null }, slip = 5_000_000n;
const identity = n => Principal.selfAuthenticating(Uint8Array.of(n));
const operator = identity(1);
const results = { upstream: process.argv[2], environments: {} };

function accept(result) {
  assert.ok(Object.hasOwn(result, 'ok'), result.err);
  return result.ok;
}
function refuse(result, reason) {
  assert.ok(Object.hasOwn(result, 'err'), 'expected refusal');
  assert.match(result.err, reason);
}

async function install(pic, mode) {
  const wasm = name => gzipSync(readFileSync(mode + '-' + name + '.wasm'));
  const deploy = (name, idlFactory) => pic.setupCanister({
    sender: operator, controllers: [operator], cycles: 100_000_000_000_000n,
    wasm: wasm(name), idlFactory,
  });
  const d = await deploy('backend', backend), b = await deploy('bridge', bridge);
  function as(n) {
    const principal = identity(n);
    const dex = pic.createActor(backend, d.canisterId);
    const wallet = pic.createActor(bridge, b.canisterId);
    dex.setPrincipal(principal);
    wallet.setPrincipal(principal);
    return { dex, wallet, principal };
  }
  const op = as(1);
  assert.equal(await op.dex.getDeployMode(), mode);
  assert.equal(await op.wallet.getDeployMode(), mode);
  await op.dex.setBridge(b.canisterId);
  await op.wallet.setDex(d.canisterId);
  assert.equal((await op.dex.getBridge())[0].toText(), b.canisterId.toText());
  assert.equal((await op.wallet.getDex())[0].toText(), d.canisterId.toText());

  const advance = async ms => {
    await pic.advanceTime(ms);
    await pic.tick();
  };
  const publish = async () => {
    await advance(3600);
    accept(await op.dex.setAmmRefPrice(market, mark));
    accept(await op.dex.requoteAmm(market));
  };
  const cases = [];
  results.environments[mode] = cases;
  function passed(name) {
    cases.push(name);
    console.error('PASS', mode, name);
  }
  return { pic, admin: op.dex, alice: as(2), bo: as(3), cy: as(4), as,
    passed, advance, publish, d, b, wasm };
}

async function onboarding({ admin, alice: { dex, wallet }, bo, passed }) {
  accept(await admin.createAmmPool(market));
  const specs = await dex.getMarketSpecs();
  assert.equal(specs.apiVersion, '6.0.0');
  assert.equal(specs.decimals, 8n);
  assert.equal(specs.quoteToken, cash);
  assert.equal(specs.minOrderNotionalUsd, 10n * unit);
  assert.deepEqual(specs.markets.map(m => m.baseToken).sort(), ['BTC', 'ETH', 'ICP', 'SOL']);
  assert.equal((await dex.whyAmIRefused()).registered, false);
  assert.equal(await dex.getBalance(cash), 0n);
  const profile = await dex.getMyProfile();
  const next = accept(await dex.regenerateUsername());
  assert.equal(next.userId, profile.userId);
  assert.equal(next.regenCount, profile.regenCount + 1n);
  const prefs = { lastMarket: [market], recentMarkets: [market] };
  await dex.setUserPreferences(prefs);
  assert.deepEqual(await dex.getUserPreferences(), prefs);
  assert.deepEqual((await bo.dex.getUserPreferences()).lastMarket, []);
  assert.equal((await dex.whyAmIRefused()).registered, false);
  passed('Market discovery, profile regeneration and caller-specific preferences');

  assert.deepEqual(await dex.getMyVerification(), { required: true, bound: false, lastError: [] });
  const addresses = await wallet.createDepositAddress();
  assert.deepEqual(addresses.map(a => a.asset).sort(), ['BTC', 'ETH', 'ICP', 'ICPUSD', 'SOL']);
  assert.deepEqual((await wallet.getMyDepositAddresses())[0], addresses);
  const initial = await dex.getPlayDepositAllowance();
  assert.equal(initial[0].remainingUsd, 100_000n * unit);
  refuse(await wallet.devSimulateDeposit(cash, 250n * unit), /verified/i);
  assert.deepEqual(await dex.getPlayDepositAllowance(), initial);
  assert.ok((await wallet.getMyDeposits()).every(x => x.pending === 0n && x.claimable === 0n));
  assert.equal(await dex.getBalance(cash), 0n);
  passed('Unverified deposit refusal preserves every balance and allowance');
}

// Upstream #dev substitutes binding and price samples only. All wallet credits
// below go through the two installed canisters and their actual admission log.
async function bind({ admin }, player, name) {
  accept(await admin.setTestEmailBinding(player.principal, name + '@gmail.com'));
  assert.equal((await player.dex.getMyVerification()).bound, true);
}

async function fund({ dex, wallet }, token, amount, value) {
  const ledger = async () => (await wallet.getMyDeposits()).find(x => x.asset === token);
  const prior = await dex.getBalance(token);
  const [cap] = await dex.getPlayDepositAllowance();
  accept(await wallet.devSimulateDeposit(token, amount));
  assert.equal((await ledger()).pending, amount);
  assert.equal((await ledger()).claimable, 0n);
  assert.equal(await dex.getBalance(token), prior);
  const [admitted] = await dex.getPlayDepositAllowance();
  assert.equal(admitted.usedUsd, cap.usedUsd + value);
  await wallet.devConfirmDeposits();
  const confirmed = await ledger();
  assert.equal(confirmed.pending, 0n);
  assert.equal(confirmed.claimable, amount);
  assert.equal(await dex.getBalance(token), prior);
  assert.equal(accept(await wallet.claim(token)), amount);
  assert.equal((await ledger()).claimed, confirmed.confirmed);
  assert.equal((await ledger()).claimable, 0n);
  refuse(await wallet.claim(token), /Nothing to claim/);
  assert.equal(await dex.getBalance(token), prior + amount);
  assert.deepEqual(await dex.getPlayDepositAllowance(), [admitted]);
  assert.equal((await dex.whyAmIRefused()).registered, true);
}

async function partialFill(ctx) {
  const { admin, alice, bo, passed, publish } = ctx;
  const a = alice.dex, b = bo.dex;
  accept(await admin.setAmmRefPrice(market, mark));
  accept(await admin.enableAmm(market, true));
  await b.getMyProfile();
  await bind(ctx, alice, 'alicefixture');
  await bind(ctx, bo, 'bofixture');
  await fund(alice, cash, 250n * unit, 250n * unit);
  await fund(bo, sol, unit, mark);
  refuse(await alice.wallet.devSimulateDeposit(cash, 100_000n * unit), /cap|allowance/i);
  assert.equal((await a.getPlayDepositAllowance())[0].usedUsd, 250n * unit);
  passed('Binding, staged Bridge credits, lifetime cap, registration and repeat claim');

  const ask = accept(await b.placeLimitOrder(market, sell, mark, unit)).order;
  assert.equal(await b.getMyReservedBalance(sol), unit);
  assert.deepEqual((await a.getOrderBook(market)).asks, []);
  await publish();
  assert.deepEqual((await b.getMyOrderStatus(ask.id))[0].phase, { resting: null });
  assert.equal(await b.getMyReservedBalance(sol), 0n);
  const bid = accept(await a.placeLimitOrder(market, buy, 101n * unit, 2n * unit)).order;
  const status = async () => (await a.getMyOrderStatus(bid.id))[0];
  const held = await a.getMyReservedBalance(cash);
  assert.equal(held, 20_220_200_000n);
  assert.equal(await a.getMyAvailableBalance(cash), 4_779_800_000n);
  assert.deepEqual((await b.getOrderBook(market)).bids, []);
  assert.deepEqual(await b.getMyOrderStatus(bid.id), []);
  accept(await admin.requoteAmm(market));
  assert.deepEqual((await status()).phase, { staged: null });
  assert.equal(await a.getBalance(sol), 0n);
  passed('Private staging and no release on a pre-placement price');

  await publish();
  const partial = await status();
  assert.deepEqual(partial.phase, { resting: null });
  assert.equal(partial.order.filled, unit);
  assert.deepEqual(partial.releasedAsId, [partial.order.id]);
  assert.equal((await b.getOrderBook(market)).bids[0].quantity, unit);
  assert.equal(await a.getMyReservedBalance(cash), 0n);
  const treasury = await admin.getTreasury();
  const settled = {
    held, buyerCash: await a.getBalance(cash), buyerSol: await a.getBalance(sol),
    sellerCash: await b.getBalance(cash), sellerSol: await b.getBalance(sol),
    vault: treasury.lifetimeVaultFeesUsd, treasury: treasury.lifetimeFeesUsd,
  };
  assert.deepEqual(settled, {
    held: 20_220_200_000n, buyerCash: 14_990_000_000n, buyerSol: unit,
    sellerCash: 9_995_000_000n, sellerSol: 0n, vault: 7_500_000n, treasury: 7_500_000n,
  });
  assert.equal(settled.buyerCash + settled.sellerCash + settled.vault + settled.treasury, 250n * unit);
  results.partialFillE8 = settled;
  accept(await a.cancelMyOrder(bid.id));
  const closed = await status();
  assert.deepEqual(closed.phase, { closed: null });
  assert.deepEqual(closed.order.status, { cancelled: null });
  assert.equal(closed.order.filled, unit);
  assert.equal(await a.getBalance(cash), settled.buyerCash);
  assert.equal(await a.getMyReservedBalance(cash), 0n);
  assert.deepEqual((await b.getOrderBook(market)).bids, []);
  const trades = await a.getMyTradeHistory();
  assert.equal(trades.length, 1);
  assert.equal(trades[0].quantity, unit);
  assert.equal(trades[0].price, mark);
  assert.deepEqual(await admin.adminVerifyBookAggregates(), []);
  passed('Partial fill, exact split fees and cancellation through the original receipt');

  await admin.adminRecomputeLeaderboard();
  const board = await a.getLeaderboard();
  assert.equal(board.totalRanked, 2n);
  assert.equal(board.my[0].rank, 2n);
  assert.equal(board.my[0].profitUsd, -10_000_000n);
  assert.equal(board.rows[0].profitUsd, -5_000_000n);
  assert.ok(board.rows.every(row => !Object.hasOwn(row, 'principal')));
  const allowance = await a.getPlayDepositAllowance();
  accept(await a.withdraw(cash, 10n * unit, 'simulation'));
  assert.equal(await a.getBalance(cash), settled.buyerCash - 10n * unit);
  assert.deepEqual(await a.getPlayDepositAllowance(), allowance);
  passed('Leaderboard net performance and simulated withdrawal without allowance reset');
}

async function poolAndSwap({ alice: { dex: a }, bo: { dex: b }, publish, passed }) {
  const opening = await a.getBalance(cash);
  const pool = accept(await a.createMarginPool('Independent pool', true));
  accept(await a.fundMarginPool(pool, 50n * unit));
  const tooLarge = [market, buy, 1000n * unit, slip, [mark]];
  const preview = accept(await a.previewOpenPosition([pool], ...tooLarge, 0n));
  assert.equal(preview.canOpen, false);
  refuse(await a.openPosition(pool, ...tooLarge), /borrow cap/i);
  assert.equal((await a.getMyMarginPools())[0].freeQuote, 50n * unit);
  assert.equal(await a.getBalance(cash), opening - 50n * unit);
  assert.deepEqual(await a.getMyPositions(), []);
  assert.deepEqual(await b.getMyMarginPools(), []);
  accept(await a.withdrawMarginPool(pool, 50n * unit));
  assert.equal(await a.getBalance(cash), opening);
  assert.equal((await a.getMyPoolTransfers()).length, 2);
  passed('Funded pool remains withdrawable after a refused entry');

  accept(await b.placeLimitOrder(market, buy, mark, unit / 2n));
  await publish();
  const previewSale = accept(await a.quoteSwap(sol, cash, unit / 2n, slip));
  assert.equal(previewSale.outAmount, 4_995_000_000n);
  assert.equal(previewSale.feeQuote, 5_000_000n);
  const receipt = accept(await a.swap({
    fromToken: sol, toToken: cash, amount: unit / 2n, noPartialFill: true,
    mode: { marketOrder: { maxSlippage: slip } },
  }));
  assert.ok(receipt.swapOrderId[0] > 0n);
  assert.equal(receipt.toAmount, 0n);
  assert.equal(await a.getMyReservedBalance(sol), unit / 2n);
  await publish();
  assert.equal(await a.getMyReservedBalance(sol), 0n);
  assert.equal(await a.getBalance(sol), unit / 2n);
  assert.equal(await a.getBalance(cash), opening + previewSale.outAmount);
  assert.equal((await a.getMyTradeHistory()).length, 2);
  passed('Direct swap quote, hold, release and history reconciliation');
  return pool;
}

async function liquidity(ctx) {
  const { cy, passed, publish, admin } = ctx;
  const c = cy.dex;
  await bind(ctx, cy, 'cyfixture');
  await fund(cy, sol, 100n * unit, 10_000n * unit);
  await fund(cy, cash, 10_000n * unit, 10_000n * unit);
  const request = accept(await c.depositLp(market, 100n * unit, 10_000n * unit));
  assert.deepEqual(request.waitingOn, [market]);
  await admin.adminRunStagedLp();
  assert.equal((await c.getMyStagedLpRequests()).pending[0].id, request.id);
  assert.equal(await c.getMyVaultLp(), 0n);
  assert.equal(await c.getMyReservedBalance(sol), 100n * unit);
  assert.equal(await c.getMyReservedBalance(cash), 10_000n * unit);
  await publish();
  await admin.adminRunStagedLp();
  const lp = await c.getMyVaultLp();
  assert.equal(lp, 20_000n * unit);
  assert.equal((await c.getMyStagedLpRequests()).recent[0].outcome.minted, lp);
  assert.equal((await c.getMyVaultPosition()).estimatedValue, lp);
  assert.equal(await c.getMyReservedBalance(sol), 0n);
  assert.equal(await c.getMyReservedBalance(cash), 0n);
  const redemption = accept(await c.withdrawLp(lp / 2n));
  assert.equal(await c.getMyVaultLp(), lp);
  await publish();
  await admin.adminRunStagedLp();
  const outcome = (await c.getMyStagedLpRequests()).recent[0];
  assert.equal(outcome.id, redemption.id);
  assert.equal(await c.getMyVaultLp(), lp / 2n);
  assert.equal(outcome.outcome.redeemed.sol, 4_980_000_000n);
  assert.equal(outcome.outcome.redeemed.icpusd, 4980n * unit);
  assert.equal(await c.getBalance(sol), outcome.outcome.redeemed.sol);
  assert.equal(await c.getBalance(cash), outcome.outcome.redeemed.icpusd);
  passed('Sealed LP mint and half redemption with the 40 bp exit fee');
}

async function financedTrade({ alice: { dex: a }, cy: { dex: c }, publish, passed }, pool) {
  accept(await a.fundMarginPool(pool, 80n * unit));
  accept(await c.placeLimitOrder(market, sell, mark, unit));
  await publish();
  const entry = [market, buy, unit, slip, [mark]];
  const quoted = accept(await a.previewOpenPosition([pool], ...entry, 0n));
  assert.equal(quoted.canOpen, true);
  assert.equal(quoted.borrowNeeded, 20n * unit);
  accept(await a.openPosition(pool, ...entry));
  await publish();
  const [open] = await a.getMyPositions();
  assert.equal(open.size, unit);
  assert.equal(open.entryPrice, mark);
  assert.equal(open.poolId, pool);
  assert.equal(open.isLiquidatable, false);
  assert.equal((await a.getMyMarginPools())[0].health.debtUsd, 2_010_000_000n);
  accept(await c.placeLimitOrder(market, buy, mark, 2n * unit));
  await publish();
  accept(await a.closePosition(pool, market, slip, []));
  await publish();
  assert.deepEqual(await a.getMyPositions(), []);
  const [closed] = await a.getMyMarginPools();
  assert.deepEqual(closed.loans, []);
  assert.equal(closed.health.debtUsd, 0n);
  assert.ok(closed.freeQuote > 79n * unit && closed.freeQuote < 7_980_000_000n);
  const [episode] = await a.getMyPositionEpisodes();
  assert.equal(episode.qty, unit);
  assert.equal(episode.liquidated, false);
  assert.equal(episode.realizedPnl, 0n);
  accept(await a.withdrawMarginPool(pool, closed.freeQuote));
  assert.equal((await a.getMyMarginPools())[0].freeQuote, 0n);
  passed('Financed long, market close, automatic debt repayment and pool withdrawal');
}

async function insurance({ alice: { dex: a }, advance, passed }) {
  const initial = await a.getBalance(cash);
  refuse(await a.stakeInsurance(20n * unit), /first stake/i);
  const stake = accept(await a.stakeInsurance(100n * unit));
  assert.equal(stake, 100n * unit);
  const info = await a.getMyInsuranceStake();
  assert.equal(info.shares, stake);
  assert.equal(info.valueUsd, stake);
  refuse(await a.unstakeInsurance(stake), /locked/i);
  assert.equal(await a.getBalance(cash), initial - stake);
  await advance(601_000);
  assert.equal(accept(await a.unstakeInsurance(stake)), stake);
  assert.equal((await a.getMyInsuranceStake()).shares, 0n);
  assert.equal(await a.getBalance(cash), initial);
  passed('Insurance initial floor, cooldown and full redemption');
}

async function archiveHistory({ pic, alice, admin, passed }) {
  const before = await alice.dex.getMyUnshippedEvents();
  assert.ok(before.length >= 4);
  assert.ok(before.some(event => event.kind.fill));
  assert.equal(await admin.adminForceShipTick(), 0n);
  assert.deepEqual(await alice.dex.getMyUnshippedEvents(), []);
  const [entry] = await admin.getArchives();
  const cid = Principal.fromText(entry.canisterId);
  const page = await alice.dex.getMyArchivedEvents(cid, 0n, 100n);
  assert.deepEqual(page.unavailable, []);
  for (const event of before) {
    assert.ok(page.events.some(item => item.seq === event.seq));
  }
  assert.equal(new Set(page.events.map(event => event.seq)).size, page.events.length);
  const actor = pic.createActor(archive, cid);
  const stats = await actor.stats();
  const head = await actor.getCertifiedHead();
  const audit = await actor.verifyChain(0n, 100n);
  assert.ok(head.certificate[0]?.length > 0);
  assert.deepEqual(head.headHash, stats.chainHead);
  assert.equal(head.headSeq[0] + 1n, stats.nextSeq);
  assert.equal(audit.ok, true);
  assert.equal(audit.checked, stats.eventCount);
  assert.equal(audit.linksChecked, stats.eventCount);
  assert.deepEqual(audit.brokenAt, []);
  results.archiveEvents = Number(stats.eventCount);
  passed('Archive shipping, caller history, head consistency and archive-reported chain check');
}

async function upgrade({ pic, alice, admin, d, b, wasm, passed }) {
  const snapshot = async () => ({
    balance: await alice.dex.getBalances(),
    registered: (await alice.dex.whyAmIRefused()).registered,
    profile: await alice.dex.getMyProfile(),
    preferences: await alice.dex.getUserPreferences(),
    allowance: await alice.dex.getPlayDepositAllowance(),
    deposits: await alice.wallet.getMyDeposits(),
    archives: await admin.getArchives(),
  });
  const expected = await snapshot();
  for (const [name, canister] of [['bridge', b], ['backend', d]]) {
    await pic.upgradeCanister({
      canisterId: canister.canisterId, sender: operator, wasm: wasm(name),
      upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
    });
  }
  assert.deepEqual(await snapshot(), expected);
  refuse(await alice.wallet.claim(cash), /Nothing to claim/);
  assert.deepEqual(await snapshot(), expected);
  passed('Same-Wasm upgrades preserve profile, funds, claim watermark and archive index');
}

async function crossSwap(ctx) {
  const { admin, as, passed, advance } = ctx;
  const source = 'ETH-ICPUSD', target = 'ICP-ICPUSD', targetMark = 10n * unit;
  const maker = as(6), trader = as(7);
  const a = trader.dex;
  for (const [m, price] of [[source, mark], [target, targetMark]]) {
    accept(await admin.createAmmPool(m));
    accept(await admin.setAmmRefPrice(m, price));
    accept(await admin.enableAmm(m, true));
  }
  await bind(ctx, maker, 'crossmaker');
  await bind(ctx, trader, 'crosstrader');
  await fund(maker, 'ICP', 50n * unit, 500n * unit);
  await fund(maker, cash, 250n * unit, 250n * unit);
  await fund(trader, 'ETH', unit, mark);
  await fund(trader, cash, 25n * unit, 25n * unit);
  const move = async (m, price) => {
    await advance(1000);
    accept(await admin.setAmmRefPrice(m, price));
    accept(await admin.requoteAmm(m));
  };
  accept(await maker.dex.placeLimitOrder(source, buy, mark, unit / 2n));
  await move(source, mark);
  accept(await maker.dex.placeLimitOrder(target, sell, targetMark, 2n * unit));
  await move(target, targetMark);
  const quote = accept(await a.quoteSwap('ETH', 'ICP', unit / 2n, slip));
  assert.equal(quote.outAmount, 2n * unit);
  assert.equal(quote.exhausted, true);
  const priorCash = await a.getBalance(cash);
  const receipt = accept(await a.swap({
    fromToken: 'ETH', toToken: 'ICP', amount: unit / 2n, noPartialFill: false,
    mode: { marketOrder: { maxSlippage: slip } },
  }));
  assert.ok(receipt.swapOrderId[0] > 0n);
  await move(source, mark);
  await admin.adminRunDeferredSwaps();
  assert.equal(await a.getBalance('ETH'), unit);
  assert.equal(await a.getBalance('ICP'), 0n);
  assert.equal(await a.getMyReservedBalance('ETH'), unit / 2n);
  assert.deepEqual(await a.getMyRecentSwap(), []);
  await move(target, targetMark);
  await admin.adminRunDeferredSwaps();
  const [outcome] = await a.getMyRecentSwap();
  assert.equal(outcome.id, receipt.swapOrderId[0]);
  assert.equal(outcome.filled, true);
  assert.equal(outcome.fromAmount, 20_000_000n);
  assert.equal(outcome.toAmount, 199_800_199n);
  assert.equal(await a.getBalance('ETH'), unit - outcome.fromAmount);
  assert.equal(await a.getBalance('ICP'), outcome.toAmount);
  assert.equal(await a.getMyReservedBalance('ETH'), 0n);
  // Observed upstream behavior only. The RSX net-proceeds rule in T-08
  // intentionally differs and must protect every atom of existing cash.
  const finalCash = await a.getBalance(cash);
  assert.equal(priorCash - finalCash, 1_999_991n);
  results.upstreamCrossSwapE8 = {
    fromEth: outcome.fromAmount, toIcp: outcome.toAmount, priorCash, finalCash,
  };
  passed('Cross swap waits for both markets and reports partial size on thin depth');
}

async function makerTools({ admin, alice: { dex: a }, publish, passed }) {
  const initial = await a.getBalance(cash);
  accept(await a.placeLimitOrderExp(market, buy, mark, unit / 2n, [2n]));
  assert.equal(await a.getMyReservedBalance(cash), 5_005_000_000n);
  await publish();
  await admin.adminSweepExpiredOrders();
  assert.deepEqual(await a.getMyOrders(), []);
  assert.equal(await a.getMyReservedBalance(cash), 0n);
  const batch = await a.placeLimitOrdersBulk([98n, 99n].map(n => ({
    marketId: market, side: buy, quantity: unit / 4n, price: n * unit,
    expiresInSec: [], postOnly: true,
  })));
  assert.equal(batch.length, 2);
  const [old] = batch.map(item => accept(item).order);
  await publish();
  const updated = accept(await a.replaceMyOrder(old.id, 97n * unit, unit / 4n)).order;
  assert.deepEqual((await a.getMyOrderStatus(old.id))[0].phase, { closed: null });
  await publish();
  assert.deepEqual((await a.getMyOrderStatus(updated.id))[0].phase, { resting: null });
  assert.equal(await a.cancelAllMyOrders([market]), 2n);
  assert.deepEqual(await a.getMyOrders(), []);
  assert.equal(await a.getBalance(cash), initial);
  passed('Expiry, post-only bulk limits, replacement and market-wide cancellation');
}

async function deadman({ admin, alice: { dex: a }, passed, advance, publish }) {
  accept(await a.cancelAllAfter([5n]));
  assert.equal((await a.getMyCancelAllAfter())[0].windowNs, 5_000_000_000n);
  accept(await a.placeLimitOrder(market, buy, 90n * unit, unit / 2n));
  await publish();
  assert.equal((await a.getMyOrders()).length, 1);
  await admin.setTestTimersPaused(false);
  await advance(7000);
  await advance(3000);
  await admin.setTestTimersPaused(true);
  assert.deepEqual(await a.getMyOrders(), []);
  assert.deepEqual(await a.getMyCancelAllAfter(), []);
  passed('Armed dead-man timer removes a resting wallet order');
}

async function top50(ctx) {
  const { admin, as, passed } = ctx;
  const holders = [];
  accept(await admin.setAmmRefPrice(market, mark));
  for (let i = 10; i < 62; i++) {
    const holder = as(i);
    await holder.dex.getMyProfile();
    await bind(ctx, holder, 'passive' + i);
    accept(await holder.wallet.devSimulateDeposit(sol, unit));
    await holder.wallet.devConfirmDeposits();
    assert.equal(accept(await holder.wallet.claim(sol)), unit);
    holders.push(holder.dex);
  }
  accept(await admin.setAmmRefPrice(market, 110n * unit));
  await admin.adminRecomputeLeaderboard();
  let outside = 0;
  for (const holder of holders) {
    const board = await holder.getLeaderboard();
    assert.equal(board.rows.length, 50);
    assert.ok(board.totalRanked >= 52n);
    assert.equal(board.my[0].profitUsd, 0n);
    assert.equal(board.my[0].capitalUsd, 110n * unit);
    if (board.my[0].rank > 50n) {
      assert.ok(board.rows.every(row => !row.isMe));
      outside++;
    }
  }
  assert.ok(outside >= 2);
  passed('Passive holders score zero after a mark move and retain rank outside the top 50');
}

const server = await PocketIcServer.start();
try {
  for (const mode of ['play', 'dev']) {
    const pic = await PocketIc.create(server.getUrl());
    try {
      await pic.setTime(new Date('2026-01-03T00:00:00Z'));
      await pic.tick();
      const ctx = await install(pic, mode);
      if (mode === 'dev') await ctx.admin.setTestTimersPaused(true);
      await onboarding(ctx);
      if (mode === 'dev') {
        await partialFill(ctx);
        await makerTools(ctx);
        await crossSwap(ctx);
        const pool = await poolAndSwap(ctx);
        await liquidity(ctx);
        await financedTrade(ctx, pool);
        await insurance(ctx);
        await archiveHistory(ctx);
        await upgrade(ctx);
        await deadman(ctx);
        await top50(ctx);
      }
    } finally {
      await pic.tearDown();
    }
  }
} finally {
  await server.stop();
}
console.log(JSON.stringify(results, (_, v) => typeof v === 'bigint' ? String(v) : v, 2));
