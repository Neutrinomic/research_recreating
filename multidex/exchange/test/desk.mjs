import {replacementTerms,replacementDecision} from '../client/replacement.mjs';
import {marketSnapshot,olderTrades,accountSnapshot,orderReceipt} from './snapshots.mjs';
import {guardedWallet} from './ledgers.mjs';
// Disposable local client. The wallet identities and ledger actors only exist
// inside this PocketIC installation. No keys or external ledger URLs are read.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, writeFileSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {account, alice, bo, cy, identity, installLedgers, memo} from './ledgers.mjs';
import {allowanceAction} from './allowance-desk.mjs';
import {queueReplicaOperations} from './replica.mjs';
import {createStageGateway} from './stages.mjs';
import {createStageReplacementGateway,supportsStageReplacement} from './stage-replace-gateway.mjs';
import {createPoolGateway,poolMessage,supportsPools} from './pool-gateway.mjs';
import {checkedOrder,checkedRecovery,sameOrder} from '../client/recovery.mjs';

export const args = () => [null];
const people = new Map([['Alice', alice], ['Bo', bo], ['Cy', cy]]);
const files = new Map([
  ['/', ['index.html','text/html']], ['/desk.css',['desk.css','text/css']],
  ['/desk.js',['desk.js','text/javascript']], ['/amounts.mjs',['amounts.mjs','text/javascript']],
  ['/replacement.mjs',['replacement.mjs','text/javascript']],
  ['/price-guard.mjs',['price-guard.mjs','text/javascript']],
  ['/stage-replace.mjs',['stage-replace.mjs','text/javascript']],
  ['/stage-replace-form.mjs',['stage-replace-form.mjs','text/javascript']],
  ['/stage-exit-proof.mjs',['stage-exit-proof.mjs','text/javascript']],
  ['/maker.mjs',['maker.mjs','text/javascript']],
  ['/navigation.mjs',['navigation.mjs','text/javascript']],
  ['/consent.mjs',['consent.mjs','text/javascript']],
  ['/guide.mjs',['guide.mjs','text/javascript']],
  ...['chart','history','market','depth','profile'].map(name=>['/'+name+'.mjs',[name+'.mjs','text/javascript']]),
  ['/swap-preview.mjs',['swap-preview.mjs','text/javascript']],
  ['/direct.mjs',['direct.mjs','text/javascript']],
  ['/paired.mjs',['paired.mjs','text/javascript']],
  ['/marks.mjs',['marks.mjs','text/javascript']],
  ['/staging.mjs',['staging.mjs','text/javascript']],
  ['/recovery.mjs',['recovery.mjs','text/javascript']],
  ['/pools.mjs',['pools.mjs','text/javascript']],
]);
const json = value => JSON.stringify(value, (_, val) => typeof val === 'bigint' ? val.toString() : val);
const max = bits => (1n << BigInt(bits)) - 1n;
class Invalid extends Error {}
function check(ok) { if (!ok) throw new Invalid(); }
function uint(str, bits = 64) {
  check(typeof str === 'string' && /^(0|[1-9]\d{0,38})$/.test(str));
  const n = BigInt(str);
  check(n <= max(bits));
  return n;
}
function fields(item, expected) {
  check(item && typeof item === 'object' && !Array.isArray(item));
  check(Object.keys(item).sort().join(' ') === expected.split(' ').sort().join(' '));
}
function asset(id) { check(Number.isInteger(id) && id >= 0 && id < 5); return id; }
const code = n => n === 249 ? 0 : n;
export const supportsPriceGuard=wire=>Boolean(wire.price_guard&&wire.guard_evidence&&
  wire.replace_guarded&&wire.replace_with_stage_guarded&&wire.replacement_receipt&&supportsStageReplacement(wire));

// A public read has no wallet or publisher identity. Request only the
// round named by this mark, without trusting a client epoch or cursor.
export async function priceSnapshot(api,item) {
  fields(item,'type market');
  check(item.type==='prices' && asset(item.market)>0);
  const {market}=item, reader=Principal.anonymous();
  const row=await api(reader,'market_mark',market);
  assert.equal(row.code,0);
  assert.equal(row.asset,market);
  const mark={...row,active:[...row.active],publishers:row.publishers.map(bytes=>
    Principal.fromUint8Array(Uint8Array.from(bytes)).toText())};
  // The normal JSON transport encodes every Wire bigint as a decimal string.
  if(!mark.epoch || !mark.latest)return {mark,sample:null};
  let sample;
  try {
    sample=await api(reader,'price_sample',market,mark.epoch,mark.latest);
  } catch {
    // Missing diagnostics cannot change a successfully read indication.
    return {mark,sample:null};
  }
  const same=sample?.code===0 && sample.asset===market && sample.epoch===mark.epoch &&
    sample.round===mark.latest && typeof sample.dispatch_ns==='bigint' &&
    sample.dispatch_ns>0n && sample.dispatch_ns<=mark.now_ns &&
    mark.now_ns-sample.dispatch_ns<120_000_000_000n &&
    (sample.closed_ns===0n)===mark.active.includes(mark.latest) &&
    sample.closed_ns<=mark.now_ns && sample.prices?.length===8 &&
    sample.arrivals?.length===8 && sample.arrivals.every(ns=>ns<=mark.now_ns);
  return {mark,sample:same?{...sample,prices:[...sample.prices],arrivals:[...sample.arrivals]}:null};
}

const levels=[0n,6_000_000_000_000n,300_000_000_000n,750_000_000n,15_000_000_000n];

// Optional, one-shot startup fixture. Only the local launcher can request
// this setup. No HTTP command selects a publisher or supplies a reading.
export async function seedTestPrices({baseline,call,callAs}) {
  const sources=Array.from({length:9},(_,i)=>identity(81+i));
  const epoch=1n,round=1n;
  assert.equal(await call(baseline,'configure_prices',epoch,sources.map(p=>p.toUint8Array())),0);
  // Arbitrary local USD data in E8. Demonstrate fallback on ICP and
  // disagreement with an anchor on ckSOL. Late replies are diagnostics.
  const offsets=[0n,-1n,1n,2n,-2n,null,2n,null];
  for(let market=1;market<=4;market++) {
    const level=levels[market],anchor=market===4?level*9n/10n:level;
    assert.equal(await callAs(sources[8],baseline,'report_anchor',market,epoch,round,anchor,8,0n),0);
    assert.equal(await call(baseline,'begin_prices',market,epoch,round),0);
    for(const [slot,offset] of offsets.entries()){
      const price=market===3 || offset===null ? 0n : level*(10_000n+offset)/10_000n;
      assert.equal(await callAs(sources[slot],baseline,'report_price',market,epoch,round,slot,price),0);
    }
  }
}

// Explicit local test conversion. Only the host configures the feed and
// activates it. Publish five independent primary test slots per market,
// which is enough to close a round. A new round invalidates old approvals
// even at the same price. Never silently update a customer's consent.
export async function seedGuardPrices({baseline,call,callAs,pic}) {
  assert.ok(supportsPriceGuard(baseline.wire)&&baseline.wire.enable_test_price_guard,
    'This image cannot enable the local price guard.');
  const sources=Array.from({length:9},(_,i)=>identity(81+i));
  const epoch=1n;
  assert.equal(await call(baseline,'configure_prices',epoch,sources.map(p=>p.toUint8Array())),0);
  const publish=async round=>{
    for(let asset=1;asset<=4;asset++){
      assert.equal(await call(baseline,'begin_prices',asset,epoch,round),0);
      for(let slot=0;slot<5;slot++){
        assert.equal(await callAs(sources[slot],baseline,'report_price',asset,epoch,round,slot,levels[asset]),0);
      }
    }
  };
  let elapsed=0,round=1n;
  await publish(round);
  assert.equal(await call(baseline,'enable_test_price_guard',epoch),0);
  // Use elapsed PocketIC time. After a quiet tab, publish once with the
  // actual current clock. There are no backdated catch-up observations.
  return async ms=>{
    elapsed+=ms;
    if(elapsed<10_000)return;
    elapsed=0;
    await pic.tick();
    await publish(++round);
    await pic.tick(4);
  };
}

// Quote and execution share exactly the same owner-selected terms. Keep
// atom amounts as integers all the way to Wire. An estimate has no key.
function directTerms(item) {
  fields(item,'type user asset side exact input limit minimum deadline'+(item.type==='direct'?' key':''));
  check(asset(item.asset)>0 && [0,1].includes(item.side) && typeof item.exact==='boolean');
  return [item.asset,item.side,item.exact,uint(item.input,128),uint(item.limit,128),
    uint(item.minimum,128),uint(item.deadline)];
}
function directReply(row,key,terms) {
  if(row.code!==0)return {code:row.code,receipt:null};
  assert.equal(row.key,key);
  assert.ok(row.status===2 || row.status===5);
  if(terms) {
    const actual=[row.asset,row.side,row.exact,row.input,row.limit,row.minimum,row.deadline_ns];
    if(!actual.every((v,i)=>v===terms[i]))return {code:10,receipt:null};
  }
  return {code:0,receipt:row};
}

const partialError = code => ({code,receipt:null});
function partialTerms(item) {
  fields(item,'type user source target requested floor cap absolute full deadline'+
    (item.type==='partial'?' key buyKey':''));
  check(asset(item.source)>0 && asset(item.target)>0 && item.source!==item.target);
  return [item.source,item.target,uint(item.requested,128),uint(item.floor,128),
    uint(item.cap,128),uint(item.absolute,128),uint(item.full,128),uint(item.deadline)];
}

function partialReply(row,sell,buy,terms) {
  // A malformed or unrelated response cannot release a pending consent.
  // Expiry applies at the original IC decision, including for a later replay.
  const actual=[row.source,row.target,row.requested,row.floor,row.cap,row.absolute,row.full,row.deadline_ns];
  if(row.code!==0 || row.sell_key!==sell || (buy!==undefined && row.buy_key!==buy) ||
      (sell!==0n && (typeof row.buy_key!=='bigint' || row.buy_key<=0n || row.buy_key>max(64) || row.buy_key===sell)) ||
      ![1,2,3,4].includes(row.source) || ![1,2,3,4].includes(row.target) || row.source===row.target ||
      actual.slice(2).some(v=>typeof v!=='bigint' || v<=0n) ||
      (terms && !actual.every((v,i)=>v===terms[i])) ||
      !(typeof row.created_ns==='bigint' && row.created_ns>0n && row.created_ns<row.deadline_ns) ||
      !(row.status===2 && row.reason===0 || row.status===5 && [1,2,3,4,5].includes(row.reason)))
    return partialError(16);
  return {code:0,receipt:row};
}

// Use the same caller and both economic key slots as every other desk
// command. No ledger operations, timers or automatic write retries.
export function pairedGateway(api,records,unknownMaker) {
  const refused=new Map();
  return async item=>{
    const {user,type}=item, who=people.get(user);
    check(who);
    if(type==='partialQuote'){
      const terms=partialTerms(item);
      const row=await api(who,'partial_quote',...terms);
      return row.code ? partialError(row.code) : partialReply(row,0n,0n,terms);
    }
    const sell=uint(item.key),id=user+'/'+item.key;
    check(sell>0n);
    const prior=records.get(id);
    async function lookup(entry){
      // The canister owns terminal receipts even after this bridge restarts.
      const row=await api(who,'partial_status',sell);
      if(row.code===8){
        const last=refused.get(user);
        if(!entry && last?.key===item.key && !records.has(user+'/'+last.buyKey))
          return partialError(last.code);
        return partialError(8);
      }
      if(entry && (entry.item.type!=='partial' || entry.item.key!==item.key))return partialError(16);
      const reply=partialReply(row,sell,entry && uint(entry.item.buyKey),entry?.terms);
      if(entry && reply.code===0)entry.stage='returned';
      return reply;
    }
    if(type==='partialStatus'){
      fields(item,'type user key');
      return lookup(prior);
    }
    check(type==='partial');
    const terms=Object.freeze(partialTerms(item)),buy=uint(item.buyKey),other=user+'/'+item.buyKey;
    check(buy>0n && buy!==sell);
    const paired=records.get(other);
    if(prior || paired){
      if(!prior || prior!==paired || prior.item.type!=='partial' || prior.item.key!==item.key ||
          prior.item.buyKey!==item.buyKey || !terms.every((v,i)=>v===prior.terms[i]))
        return partialError(10);
      return lookup(prior);
    }
    // Keep at most one definitive refusal per local identity. Neither key
    // is consumed by a pre-admission refusal. Uncertainty keeps both.
    const refuse=n=>{
      refused.set(user,{key:item.key,buyKey:item.buyKey,code:n});
      return partialError(n);
    };
    if(unknownMaker(user))return refuse(9);
    if(records.size+2>448)return refuse(7);
    const entry={user,item:Object.freeze({...item}),terms,stage:'unknown'};
    records.set(id,entry);
    records.set(other,entry);
    const [source,target,...args]=terms;
    const result=code(await api(who,'partial_swap',source,target,sell,buy,...args));
    if(result===0)return lookup(entry);
    if(result===8)return partialError(8);
    if(!Number.isInteger(result) || result<1 || result>255 || result===9 || result===16)
      return partialError(16);
    records.delete(id);
    records.delete(other);
    return refuse(result);
  };
}

// A restart or a lost placement response gives no permission to trade.
// Retain at most one reviewed absence per local identity, independently
// of the placement cache. Never create an order record for a key closure.
export function orderRecoveryGateway({api, records, exchange, enabled}) {
  const reviews = new Map();
  return async item => {
    const {type,user,order} = item, who = people.get(user);
    const close = type === 'closeUnusedOrder';
    check(enabled && who && (close || type === 'orderRecovery'));
    fields(item,'type user principal exchange order'+(close?' confirm':''));
    const principal = who.toText();
    check(item.principal === principal && item.exchange === exchange && (!close || item.confirm === true));
    try { checkedOrder(order); } catch { throw new Invalid(); }
    check(order.user === user);
    const {token,key,side,amount,price,kind,deadline} = order;
    const terms = [token,uint(key),side,uint(amount,128),uint(price,128),kind,uint(deadline)];
    const prior = records.get(user+'/'+key);
    // The local gateway may never have seen the placement. If it did,
    // preserve that original binding even after the response was lost.
    if (prior) check(prior.user === user && sameOrder(prior.item,order));
    const reviewed = reviews.get(user);
    reviews.delete(user);
    if (close) check(reviewed && terms.every((v,i) => reviewed[i] === v));

    // Consume the review before the await. A lost reply requires another
    // read of the owner's durable decision before another confirmation.
    const row = await api(who, close ? 'close_unused_order' : 'order_recovery', ...terms);
    assert.deepEqual([row.asset,row.key,row.side,row.amount,row.price,row.kind,row.deadline_ns], terms,
      'unexpected order recovery terms');
    assert.ok(row.order === null || (row.order?.some && Object.keys(row.order).length === 1));
    const receipt = {...row, order:row.order === null ? null : row.order.some};
    checkedRecovery(JSON.parse(json(receipt)), order);
    if (receipt.code === 0 && receipt.state === 0) {
      assert.ok(!close,'missing order decision after closure');
      reviews.set(user, terms);
    }
    return {principal,exchange,market:token,receipt};
  };
}

export function poolGateway(config) {
  return createPoolGateway({...config,people,fields,check,uint});
}

export function stageReplacementGateway(config) {
  return createStageReplacementGateway({...config,people,check,json});
}

export async function connect(ctx, testHooks) {
  const {baseline, pic, sender, canisterId, callAs} = ctx;
  queueReplicaOperations(pic);
  const peers = await installLedgers(ctx);
  const api = (who, ...args) => callAs(who, baseline, ...args);
  for (const p of peers) {
    assert.equal(await api(sender, 'configure', p.asset, p.canisterId.toUint8Array()), 0,
      'ledger profile mismatch for ' + p.symbol);
  }
  const session = randomUUID();
  const exchange = canisterId.toText();
  const records = new Map();
  // A local actor call can fail after commit. Even another tab must see
  // that uncertainty until the original command has a definitive result.
  const unknownMaker = user => {
    for (const entry of records.values()) {
      if (entry.user===user && entry.stage==='unknown' &&
          ['cancelAfter','cancelOrders','replace','stageReplace'].includes(entry.item.type)) return entry.item;
    }
  };
  const replacementReceipt=Boolean(baseline.wire.replacement_receipt);
  const priceGuard=supportsPriceGuard(baseline.wire);
  if(testHooks&&Object.isExtensible(testHooks))testHooks.forgetReplacement=(user,key)=>{
    const id=user+'/'+key;
    return records.get(id)?.item.type==='replace'&&records.delete(id);
  };
  if(testHooks&&Object.isExtensible(testHooks))testHooks.forgetStageReplacement=(user,key)=>{
    const id=user+'/'+key;
    return records.get(id)?.item.type==='stageReplace'&&records.delete(id);
  };
  const stageReplacement=supportsStageReplacement(baseline.wire);
  const replaceStage=stageReplacementGateway({api,records,exchange,enabled:stageReplacement,priceGuard,unknownMaker,unsettled});
  const partial=pairedGateway(api,records,unknownMaker);
  const orderRecovery=Boolean(baseline.wire.order_recovery && baseline.wire.close_unused_order);
  const recoverOrder=orderRecoveryGateway({api,records,exchange,enabled:orderRecovery});
  const pools=supportsPools(baseline.wire);
  const poolClosure=pools && Boolean(baseline.wire.close_unused_pool_key);
  const pool=poolGateway({api,records,exchange,enabled:pools,poolClosure,unknownMaker});
  const handles=Boolean(baseline.wire.cancel_released&&baseline.wire.stage_detail);
  const stages=createStageGateway({api,records,unknownMaker,fields,check,uint,stageReplacement,priceGuard,
    limits:Boolean(baseline.wire.stage_limit),handles,
    stall:Boolean(baseline.wire.stage_stall_limit&&baseline.wire.stage_stall_fok)});
  // Only this isolated wallet can spend an external balance. Spot traffic
  // reuses the last wallet read. Explicit refresh and transfers invalidate it.
  const balances = new Map();
  const receipt = (who, key) => api(who, 'transfer_status', key);
  const walletReceipt = (user, tx) => {
    if (tx.kind === 3 && tx.status === 1) {
      const entry = records.get(user+'/'+tx.key);
      if (entry?.item.type === 'push' && entry.result?.definite) return {...tx, refusedByWallet:true};
    }
    return tx;
  };
  const pending = t => (t.kind===1 || t.kind===2) && (t.status===2 || t.status===3);
  const progress = (who, t) => pending(t) ? api(who, 'recovery_progress', t.key) : undefined;

  async function inbox(who) {
    return inboxRows(await api(who,'transfer_inbox'));
  }

  async function unsettled(who,user) {
    return (await inbox(who)).some(tx => tx.status>0 && tx.status<4 && !walletReceipt(user,tx).refusedByWallet);
  }

  function inboxRows(items) {
    return items.map(({receipt:tx,next,tip,cutoff,posting,retry})=>
      pending(tx) ? {...tx,recovery:{next,tip,cutoff,posting,retry}} : tx);
  }

  async function portfolio(who) {
    return checkedPortfolio(await guardedWallet(method=>api(who,method)));
  }

  function checkedPortfolio(wallet) {
    const ledgers = peers.map(p => p.canisterId.toText());
    // An unexpected configuration must never be shown as an approved market.
    assert.equal(wallet.assets.length, peers.length);
    for (const [i, row] of wallet.assets.entries()) {
      const p = peers[i];
      assert.deepEqual([row.asset, row.symbol, row.decimals, row.fee],
        [i, p.symbol, p.decimals, p.fee]);
      assert.deepEqual([...row.ledger], [...p.canisterId.toUint8Array()]);
    }
    return {wallet, ledgers};
  }

  async function read(who, user, item) {
    fields(item, 'type user market token refresh');
    check(typeof item.refresh === 'boolean');
    check(asset(item.market) !== 0);
    const token = peers[asset(item.token)];
    const {wallet,ledgers} = await portfolio(who);
    const maker = await api(who, 'maker_state');
    const book = await api(who, 'book', item.market);
    const id=user+'/'+token.asset;
    if(item.refresh||!balances.has(id)) {
      // A failed wallet read must never hide exchange holds or prevent
      // cancellation. Clear the last value until an explicit refresh.
      let amount=null;
      try {amount=await token.balance(who);} catch { /* Ledger unavailable. */ }
      balances.set(id,amount);
    }
    const balance=balances.get(id);
    const history = (await inbox(who)).map(tx => walletReceipt(user, tx));
    // This probe describes the selected market's profile. An actual
    // approval always reads its own side and price. Keep exits visible
    // when the publication is unavailable, without implying rule 1.
    let guard;
    if(priceGuard){
      try {guard=await api(who,'price_guard',item.market,0,1n);}
      catch {guard=null;}
    }
    return {user, principal: who.toText(), exchange, wallet, maker, book, token: token.asset,
      balance, ledgers, history, unknownMaker:unknownMaker(user),guard};
  }

  async function history(who) {
    const snap=await accountSnapshot((...args)=>api(who,...args),who);
    const {wallet,ledgers}=checkedPortfolio(await guardedWallet(()=>snap.wallet));
    const staged=await stages.history(who,snap,wallet);
    const markets=snap.markets.map(({asset,orders,fills})=>({asset,symbol:peers[asset].symbol,orders,fills}));
    const assets=wallet.assets.map(row=>({...row, ledger:ledgers[row.asset]}));
    const transfers=inboxRows(snap.inbox);
    const {revision,retired}=snap;
    return {
      schema:'multidex-icrc-desk/v1',exchange,principal:who.toText(),
      as_of_ns:wallet.now,revision,assets,markets,transfers,retired,direct:snap.direct,partial:snap.partial,stages:staged,
      units:{price:'E8 ckUSDC per whole base token',gross:'ckUSDC atoms',order_fee:'ckUSDC atoms',
        balance:'Native token atoms',quantity:'Native token atoms',transfer_fee:'Native token atoms',
        stages:'Amount in base atoms. Reserve in ckUSDC atoms for buys and base atoms for sells. '+
          'Statuses 1, 17, 33 and 49 hold the initial reserve. Status 18 or 50 links a limit to its current or archived order. '+
          'Add 32 to the base status for the stall policy. Source 3 or 4 tightens the submitted price using a prior primary or anchor reference. '+
          'Source 5 refunds without trading. Use order.price for the effective limit. '+
          'Use order.held once. The stage gross and fee are at release. The order totals include later fills. '+
          'Mark is an indicative E8 USD value.',
        direct:'Input, spent and remaining in source atoms. Minimum and received in output atoms. '+
          'Base and target in base atoms. Gross and fee in ckUSDC atoms. Limit is an E8 price.',
        partial:'Requested and sold in source atoms. Absolute, full and received in target atoms. '+
          'Floor and cap are E8 prices. Gross, fees and residual in ckUSDC atoms.'},
      scope:'Current local installation only. All four spot markets including archived orders and executions. '+
        'Includes staged orders, direct swaps, partial paired swaps, current receipts and retired withdrawals. Excludes external wallet history and approval fees. One committed revision. Time and recovery hints belong to the initial query.',
    };
  }

  async function transfer(who, item, entry) {
    const {type, token, key} = item;
    const k = uint(key);
    const n = uint(item.amount, 128), expires = uint(item.expires);
    const p = peers[token];
    balances.delete(item.user+'/'+token);
    const direct = type === 'push', deposit = type === 'deposit';
    const prepare = direct ? 'prepare_push' : deposit ? 'prepare_pull' : 'prepare_withdraw';
    // A prepared ticket can outlive a wallet response. Never reconstruct
    // authority to send or approve from a pre-existing exchange receipt.
    if (direct || deposit) {
      const prior = await receipt(who,k);
      if (prior.status) return {code:10, tx:prior};
    }
    // Recheck the wallet after the owner reviews the pinned terms. A fee
    // quote never changes either the consent or the explicit instruction fee.
    try {
      if (await p.actor.icrc1_fee() !== p.fee) return {code:19};
    } catch { return {code:19}; }
    if (direct || deposit) {
      let available;
      try { available = await p.balance(who); }
      catch { return {code:2}; }
      if (typeof available !== 'bigint') return {code:2};
      if (n + (direct ? p.fee : 2n*p.fee) > available) return {code:6};
    }
    const prepared = code(await api(who, prepare, token, n, k, expires));
    if (prepared) return {code:prepared};
    const tx = await receipt(who,k);
    if (tx.status !== 1) return {code:0, tx};
    assert.deepEqual([tx.kind,tx.asset,tx.amount,tx.expires,tx.fee],
      [direct ? 3 : deposit ? 1 : 2, token, n, expires, p.fee]);
    // The installed scenario can interrupt the first dispatch after a real
    // preparation. The served desk has no hook and the RPC has no such field.
    if (testHooks?.beforeDispatch) {
      await testHooks.beforeDispatch(Object.freeze({type, user:item.user, key, token}));
    }
    if (direct) {
      // The canister has reserved a receipt. Send exactly once with its
      // timestamp. A later retry can only present this block as evidence.
      entry.stage = 'sending';
      const response = await p.as(who).icrc1_transfer({
        from_subaccount:[], to:account(canisterId), amount:n, fee:[p.fee],
        memo:[memo(k)], created_at_time:[tx.created],
      });
      const error = response.Err;
      if (error && ['BadFee','BadBurn','InsufficientFunds','TooOld','CreatedInFuture']
        .some(tag => Object.hasOwn(error,tag))) return {code:11,definite:true};
      // Even a duplicate index must pass the exchange's full receipt check.
      const block = response.Ok ?? error?.Duplicate?.duplicate_of;
      assert.ok(typeof block==='bigint' && block>=0n && block<=max(64),
        'Ledger did not confirm direct transfer');
      entry.block = String(block);
      entry.stage = 'verifying';
      const result = code(await api(who,'claim_push',token,n,k,block));
      return {code:result, tx:await receipt(who,k), block:entry.block};
    }
    if (deposit) {
      // Only a new, owner-reviewed command reaches this branch. A retry of
      // an uncertain approval may leave an allowance. Never approve twice.
      entry.stage = 'approving';
      entry.approval = String(await p.approve(who, n, k, expires));
    }
    entry.stage = 'dispatching';
    return execute(who,k);
  }

  async function execute(who,k) {
    const result = code(await api(who, 'execute_transfer', k));
    let state = await receipt(who, k);
    for (let i=0; state.status === 2 && i<6; i++) {
      await pic.tick(2);
      state = await receipt(who, k);
    }
    return {code: result, tx: state};
  }

  async function directStatus(who,key,entry) {
    // The exchange retains committed receipts even after the browser
    // or bridge loses its cache. A missing receipt alone proves nothing.
    const row=await api(who,'direct_status',key);
    const prior=entry?.item.type==='direct' ? entry : undefined;
    if(row.code===8 && prior?.stage==='returned' && prior.result.code &&
       ![8,16].includes(prior.result.code))return {code:prior.result.code,receipt:null};
    return directReply(row,key,prior && directTerms(prior.item));
  }

  async function invoke(item) {
    if(item?.type==='prices')return priceSnapshot(api,item);
    if (item?.type==='public') {
      fields(item,'type market');
      check(asset(item.market)>0);
      // The public view neither selects a wallet nor queries a ledger.
      const {asset:slot,asks,bids}=await api(Principal.anonymous(),'book',item.market);
      assert.equal(slot,item.market);
      const {symbol,decimals}=peers[slot];
      const levels=rows=>rows.map(({price,amount})=>({price,amount}));
      const ledgers=[peers[slot],peers[0]].map(p=>({
        symbol:p.symbol,decimals:p.decimals,fee:p.fee,principal:p.canisterId.toText(),
      }));
      return {asset:slot,symbol,decimals,ledgers,asks:levels(asks),bids:levels(bids)};
    }
    if(item?.type==='tape'){
      // Support the former signed-in request while reading only the public projection.
      const legacy='user' in item;
      fields(item,legacy?'type user market':'type market seconds');
      if(legacy)check(people.has(item.user));
      const seconds=legacy?60:item.seconds;
      check(asset(item.market)>0&&[60,300,900,3600,14400,86400,604800].includes(seconds));
      const snapshot=await marketSnapshot((...args)=>api(Principal.anonymous(),...args),item.market,seconds);
      return legacy?{asset:item.market,last:snapshot.last,volume_24h:snapshot.volume_24h,
        trades:snapshot.trades.slice(0,12)}:snapshot;
    }
    if(item?.type==='older'){
      fields(item,'type market before through');
      const before=uint(item.before),through=uint(item.through);
      check(asset(item.market)>0&&before>0n&&before<=through);
      return olderTrades((...args)=>api(Principal.anonymous(),...args),item.market,before,through);
    }
    const user = item?.user, who = people.get(user);
    check(who);
    const type = item.type;
    if(type==='priceGuard'){
      fields(item,'type user asset side price');
      check(priceGuard&&asset(item.asset)>0&&[0,1].includes(item.side));
      const price=uint(item.price,128);
      check(price>0n);
      return api(who,'price_guard',item.asset,item.side,price);
    }
    if (type === 'orderRecovery' || type === 'closeUnusedOrder') return recoverOrder(item);
    if (type === 'stageReplace' || type === 'stageReplaceStatus') return replaceStage(item);
    if (type === 'stageReplaceParent') return replaceStage(item);
    if (poolMessage(type)) return pool(item);
    if(['stage','stagePage','stageStatus','stageCancel','cancelReleased'].includes(type))return stages.run(who,item);
    if(type==='partialQuote' || type==='partial' || type==='partialStatus')return partial(item);
    if (type==='directQuote') {
      const terms=directTerms(item);
      return directReply(await api(who,'direct_quote',...terms),0n,terms);
    }
    if (['profile','profileStatus','preferences','rename'].includes(type)) {
      // Settings never traverse the economic request-key cache. The actor
      // scopes each change by caller and a non-reusable profile revision.
      const writes = type === 'preferences' || type === 'rename';
      const fallback = type === 'profile' || type === 'preferences';
      fields(item, 'type user' + (writes ? ' revision' : '') + (fallback ? ' last recent' : ''));
      if (fallback) {
        const bounded = s => typeof s === 'string' && Array.from(s).length <= 32;
        check(bounded(item.last) && Array.isArray(item.recent) && item.recent.length <= 8 && item.recent.every(bounded));
      }
      const method = {profile:'open_profile',profileStatus:'my_profile',preferences:'save_preferences',rename:'regenerate_name'}[type];
      const args = writes ? [uint(item.revision)] : [];
      if (fallback) args.push(item.last,item.recent);
      const {owner,...data} = await api(who,method,...args);
      assert.deepEqual([...owner],[...who.toUint8Array()]);
      return {...data,principal:who.toText(),exchange};
    }
    if (type === 'read') return read(who, user, item);
    if (type === 'history') {
      fields(item,'type user');
      return history(who);
    }
    if (type === 'depth') {
      fields(item,'type user market');
      check(asset(item.market)>0);
      const book = await api(who,'book',item.market);
      assert.equal(book.asset,item.market);
      return {asset:book.asset, asks:book.asks};
    }
    const k = uint(item.key);
    check(k > 0n);
    const id = user + '/' + item.key;
    const replacementScope={user,principal:who.toText(),exchange};
    const guarded=item.rule===2;
    const replacementFields='type user key token oldKey amount price deadline principal exchange oldId side'+
      (guarded?' rule conversion epoch round mark touch':'');
    if(type==='replacementStatus'){
      fields(item,replacementFields);
      const original={...item,type:'replace'},entry=records.get(id);
      check(replacementReceipt&&(!guarded||priceGuard)&&(!entry||json(entry.item)===json(original)));
      replacementTerms(original,replacementScope);
      const receipt=await api(who,'replacement_receipt',k);
      const reply={code:0,...replacementScope,market:item.token,receipt};
      if(!receipt.cancelled)return {...reply,entry};
      if(guarded)reply.evidence=await api(who,'guard_evidence',k);
      const old=uint(item.oldKey);
      if(receipt.placed)Object.assign(reply,await orderReceipt((...args)=>api(who,...args),item.token,k,old));
      else {
        const [child,parent]=await api(who,'order_status',[k,old]);
        Object.assign(reply,{order:child?.some.order??null,related:parent?.some,fills:[]});
      }
      const result=replacementDecision(original,replacementScope,JSON.parse(json(reply)));
      if(entry?.stage==='unknown')Object.assign(entry,{result,stage:'returned'});
      return reply;
    }
    if (type==='directStatus') {
      fields(item,'type user key');
      return directStatus(who,k,records.get(id));
    }
    if (type === 'status') {
      if('market' in item){
        fields(item,'type user key market');
        check(asset(item.market)>0);
        const entry=records.get(id),sent=entry?.item;
        const peer=sent?.type==='replace'?sent.oldKey:sent?.type==='swap'?sent.buyKey:null;
        const found=await orderReceipt((...args)=>api(who,...args),item.market,k,peer&&uint(peer));
        return {code:0,principal:who.toText(),exchange,market:item.market,entry,...found};
      }
      fields(item, 'type user key');
      const tx = walletReceipt(user,await receipt(who,k));
      if (tx.status && !pending(tx)) balances.delete(user+'/'+tx.asset);
      return {code:0, tx, progress:await progress(who,tx), entry: records.get(id)};
    }
    if (type === 'allowance' || type === 'revokeAllowance') {
      const revoke = type === 'revokeAllowance';
      fields(item,revoke ? 'type user key expected' : 'type user key');
      const expected = revoke ? uint(item.expected,128) : undefined;
      const tx = await receipt(who,k);
      if (tx.status) balances.delete(user+'/'+tx.asset);
      return allowanceAction({who,tx,peer:peers[tx.asset],canisterId,pic,expected});
    }
    if (type === 'retryTransfer') {
      fields(item,'type user key');
      const tx = await receipt(who,k);
      if (tx.status !== 3 || tx.attempts !== 1 || (tx.kind !== 1 && tx.kind !== 2)) {
        return {code:tx.status ? 13 : 4,tx};
      }
      balances.delete(user+'/'+tx.asset);
      return execute(who,k);
    }
    if (type === 'recover') {
      // Only a key travels to the canister. It authenticates ownership,
      // gates on IC time and controls the ledger, cursor and pinned tip.
      fields(item,'type user key');
      const result = code(await api(who,'recover_transfer',k));
      let tx = await receipt(who,k);
      // An accepted Takt task can still be waiting for its local posting.
      // Check the receipt, never issue a second scan or payment here.
      for (let i=0; result===0 && pending(tx) && i<6; i++) {
        await pic.tick(2);
        tx = await receipt(who,k);
      }
      if (tx.status===4 || tx.status===7) balances.delete(user+'/'+tx.asset);
      return {code:result, tx, progress:await progress(who,tx)};
    }
    if (type === 'cancel') {
      fields(item,'type user key');
      return {code:code(await api(who,'cancel',k))};
    }
    if (type === 'reconcile') {
      fields(item,'type user key block');
      const old=records.get(id),block=uint(item.block);
      // A paid wallet transfer may have lost the response before the
      // gateway learned its block. Read the owner's durable ticket. Never
      // create a fallback claim or derive credit terms from the browser.
      const saved = await receipt(who,k);
      if (saved.status) balances.delete(user+'/'+saved.asset);
      if(saved.kind===3){
        if (old?.block!==undefined) check(old.block === item.block);
        if (saved.status===4) return {code:saved.block===block?0:15,tx:saved,block:String(saved.block)};
        if (saved.status!==1 || !saved.expires) return {code:13,tx:saved};
        const result=code(await api(who,'claim_push',saved.asset,saved.amount,k,block));
        const tx=await receipt(who,k);
        const verified={code:result,tx};
        if(tx.status===4 && tx.block===block){
          verified.block=String(tx.block);
          if(old?.item.type==='push') {
            old.block=verified.block;
            old.result=verified;
          }
        }
        return verified;
      }
      const result = code(await api(who,'reconcile',k,block));
      await pic.tick(4);
      return {code:result, tx:await receipt(who,k)};
    }
    if (type === 'cancelTransfer') {
      fields(item, 'type user key');
      check(records.get(id)?.item.type !== 'push');
      const result = code(await api(who,'cancel_transfer',k));
      return {code:result, tx:await receipt(who,k)};
    }
    const swap = type === 'swap', order = type === 'order', replace = type === 'replace';
    const direct = type === 'direct';
    const timer = type === 'cancelAfter', bulk = type === 'cancelOrders';
    const maker = timer || bulk || replace;
    let terms;
    if (direct) {
      terms=directTerms(item);
    } else if (timer) {
      fields(item,'type user key generation seconds');
      uint(item.generation);
      check(item.seconds===null || (Number.isInteger(item.seconds) && item.seconds>=0 && item.seconds<=0xffff_ffff));
    } else if (bulk) {
      fields(item,'type user key token through');
      asset(item.token);
      check(uint(item.through)>0n);
    } else if (replace) {
      if('principal' in item){
        fields(item,replacementFields);
        check(replacementReceipt&&(!guarded||priceGuard));
        replacementTerms(item,replacementScope);
      }else fields(item,'type user key token oldKey amount price deadline');
      check(asset(item.token)>0 && uint(item.oldKey)>0n && item.oldKey!==item.key);
      check(uint(item.price,128)>0n);
      uint(item.deadline);
    } else if (swap) {
      fields(item,'type user key token amount price target buyKey buyAmount buyPrice deadline');
      check(asset(item.token)>0 && asset(item.target)>0 && item.token!==item.target);
      check(uint(item.buyKey)>0n && item.buyKey!==item.key);
      check(uint(item.price,128)>0n && uint(item.buyPrice,128)>0n && uint(item.deadline)>0n);
      const n=uint(item.buyAmount,128);
      check(n>0n && n<=10n**28n);
    } else if (order) {
      fields(item,'type user key token amount price kind side deadline');
      check(asset(item.token) > 0 && [0,1].includes(item.side) && [0,1,2,3].includes(item.kind));
      check(uint(item.price,128) > 0n);
      uint(item.deadline);
    } else {
      fields(item,'type user key token amount expires');
      asset(item.token);
      check(type === 'deposit' || type === 'withdraw' || type==='push');
      check(uint(item.expires)>0n);
    }
    let amount;
    if (!timer && !bulk && !direct) {
      amount = uint(item.amount,128);
      const limit = order || swap || replace ? 10n**28n : type === 'withdraw' ? 48n*10n**25n : 10n**25n;
      check(amount>0n && amount<=limit);
    }
    const existing = records.get(id);
    if (existing) {
      if (['partial','stage','stageReplace'].includes(existing.item.type))return {code:10,receipt:null};
      if (direct || existing.item.type==='direct') {
        if (!direct || existing.item.type!=='direct' ||
            !directTerms(existing.item).every((v,i)=>v===terms[i]))return {code:10,receipt:null};
        return directStatus(who,k,existing);
      }
      check(json(item) === json(existing.item));
      if (maker) return existing.result ?? {code:16};
      if (existing.result?.definite) return existing.result;
      return {code: existing.result?.code ?? 16, tx:order||swap ? undefined : await receipt(who,k)};
    }
    const unresolved=unknownMaker(user);
    // The actor reserves only free cash or tokens. A private replacement
    // with an unknown outcome never grants use of either original key.
    const separateExit=type==='withdraw'&&unresolved?.type==='stageReplace'&&
      item.key!==unresolved.key&&item.key!==unresolved.oldKey;
    if (unresolved&&!separateExit) return direct ? {code:9,receipt:null} : {code:9};
    // Reserve the final 64 command slots for exits. Replays and recovery
    // continue through the paths above even at capacity.
    if (records.size + (swap ? 2 : 1) > (type === 'withdraw' ? 512 : 448))
      return direct ? {code:7,receipt:null} : {code:7};
    const entry = {user, item:direct||order||replace?Object.freeze({...item}):item, stage:'preparing'};
    if (swap) {
      const paired = user+'/'+item.buyKey;
      if (['partial','stage','stageReplace'].includes(records.get(paired)?.item.type))return {code:10};
      check(!records.has(paired));
      records.set(paired,entry);
    }
    records.set(id, entry);
    try {
      let result;
      if (direct) {
        const [slot,side,exact,...amounts]=terms;
        const admitted=code(await api(who,'direct_swap',slot,side,exact,k,...amounts));
        result=admitted ? {code:admitted,receipt:null} : await directStatus(who,k,entry);
      } else if (maker && await unsettled(who,user)) {
        result = {code:9};
      } else if (timer) {
        const delay = item.seconds===null ? null : {some:item.seconds};
        result = {code:await api(who,'cancel_after',uint(item.generation),delay)};
      } else if (bulk) {
        const through = uint(item.through);
        result = through > (await api(who,'maker_state')).through ? {code:10} :
          await api(who,'cancel_orders',item.token,through);
      } else if (replace) {
        const key = uint(item.oldKey);
        const [old] = await api(who,'order_status',[key]);
        const matches=!('principal' in item)||
          old?.some.order.id===uint(item.oldId)&&old.some.order.side===item.side;
        if(!matches||old?.some.asset!==item.token)result={code:4};
        else if(guarded)result=await api(who,'replace_guarded',key,k,item.token,item.side,
          amount,uint(item.price,128),uint(item.deadline),uint(item.epoch),uint(item.round),
          uint(item.mark,128),uint(item.touch,128));
        else result=await api(who,'replace_order',key,k,amount,uint(item.price,128),uint(item.deadline));
      } else if (swap) {
        result = {code:code(await api(who,'cross_swap',item.token,item.target,k,uint(item.buyKey),
          amount,uint(item.price,128),uint(item.buyAmount,128),uint(item.buyPrice,128),uint(item.deadline)))};
      } else if (order) {
        result = {code:code(await api(who,'order', item.token,k,item.side,amount,
          uint(item.price,128),item.kind,uint(item.deadline)))};
      } else result = await transfer(who,item,entry);
      entry.result = result;
      entry.stage = 'returned';
      return result;
    } catch (e) {
      entry.stage = 'unknown';
      throw e;
    }
  }
  // Serialize only this disposable wallet bridge, keeping one user's switch
  // or request from mutating the local actor used by another operation.
  let tail = Promise.resolve(), last = Math.floor(performance.now());
  const run = item => {
    const result = tail.then(async () => {
      // PocketIC time is explicit. Advance from monotonic elapsed time, never
      // from browser input, so deadlines also elapse when the tab is idle.
      const current = Math.floor(performance.now());
      const elapsed = current - last;
      if (elapsed > 0) {
        await pic.advanceTime(elapsed);
        last = current;
        await pic.tick();
      }
      const result=await invoke(item);
      // Bind withdrawal replies, including a direct refusal with no
      // ticket, to this installation and the exact operation received.
      if(stageReplacement&&(item.type==='withdraw'||
          ['status','cancelTransfer','reconcile','retryTransfer','recover'].includes(item.type)&&
          (result.tx?.kind===2||result.entry?.item.type==='withdraw')))
        return {...result,request:item,exchange,principal:people.get(item.user).toText()};
      return result;
    });
    tail = result.catch(() => {});
    return result;
  };
  return {session,run,peers,handles,replacementReceipt,stageReplacement,priceGuard,orderRecovery,pools,poolClosure,...(testHooks ? {testHooks} : {})};
}

export async function route(desk, origin, {url,method,headers,body}) {
  const common = {
    'cache-control':'no-store', 'x-content-type-options':'nosniff',
    'content-security-policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'cross-origin-resource-policy':'same-origin', 'referrer-policy':'no-referrer',
  };
  function response(status, data, mime='application/json') {
    return {status, headers:{...common, 'content-type':mime+'; charset=utf-8'}, body:data};
  }
  try {
    const target = new URL(url,origin);
    check(target.origin === origin && !target.search);
    check(!headers.origin || headers.origin === origin);
    check(!headers['sec-fetch-site'] || ['same-origin','none'].includes(headers['sec-fetch-site']));
    const file = files.get(target.pathname);
    if (method === 'GET' && file) {
      return response(200, await readFile(new URL('../client/'+file[0], import.meta.url)),file[1]);
    }
    if (method === 'GET' && target.pathname === '/session')
      return response(200,json({session:desk.session,cancelReleased:desk.handles||undefined,
        replacementReceipt:desk.replacementReceipt||undefined,stageReplacement:desk.stageReplacement||undefined,
        priceGuard:desk.priceGuard||undefined,
        orderRecovery:desk.orderRecovery||undefined,pools:desk.pools||undefined,poolClosure:desk.poolClosure||undefined}));
    if (method !== 'POST' || target.pathname !== '/api') return response(404,'{}');
    if (headers['x-desk-session'] !== desk.session) {
      return response(409,json({error:'This local installation changed. Reload to reconnect.'}));
    }
    check(headers.origin === origin && headers['content-type'] === 'application/json');
    check(typeof body === 'string' && Buffer.byteLength(body) <= 2048);
    let item;
    try {
      item = JSON.parse(body,(_,value,context)=>{
        if(typeof value==='number') check(/^\d+$/.test(context.source));
        return value;
      });
    } catch {throw new Invalid();}
    return response(200,json(await desk.run(item)));
  } catch (e) {
    const invalid = e instanceof Invalid;
    if (!invalid) console.error(e);
    return response(invalid ? 400 : 503,json({error:invalid ? 'Invalid local request.' :
      'No result received. An operation may have committed. Check its status before continuing.'}));
  }
}

async function serve(desk, port) {
  const parent=Number(process.env.ICRC_DESK_PARENT);
  assert(Number.isSafeInteger(parent) && parent>0);
  const server=createServer(async (req,res)=>{
    const origin='http://127.0.0.1:'+req.socket.localPort;
    try {
      check(req.headers.host===new URL(origin).host);
      const chunks=[];
      let length=0;
      for await (const chunk of req) {
        length+=chunk.length;
        check(length<=2048);chunks.push(chunk);
      }
      const result=await route(desk,origin,{method:req.method,url:req.url,headers:req.headers,
        body:Buffer.concat(chunks).toString('utf8')});
      res.writeHead(result.status,result.headers);
      res.end(result.body);
    }catch{res.writeHead(400);res.end();}
  });
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  console.log('Local ICRC desk at http://127.0.0.1:'+server.address().port);
  console.log('Test principals only. Stop with Ctrl+C to discard this installation.');
  const closed=once(server,'close');
  const watch=setInterval(()=>{
    if(!server.listening)return;
    if(existsSync(process.env.ICRC_DESK_STOP)||process.ppid===1)server.close();
    try {process.kill(parent,0);}catch{server.close();}
  },250);
  try{await closed;}finally{clearInterval(watch);}
}

export async function seed(ctx) {
  const desk=await connect(ctx, process.env.ICRC_DESK_PORT ? undefined : {});
  if(process.env.ICRC_DESK_PORT) {
    if(process.env.ICRC_DESK_GUARD==='1'){
      const advance=ctx.pic.advanceTime.bind(ctx.pic);
      const refresh=await seedGuardPrices(ctx);
      ctx.pic.advanceTime=async ms=>{
        await advance(ms);
        try {await refresh(ms);}
        catch(error){
          // A fixture failure must never prevent an exit or represent
          // missing prices as fresh. The on-chain age check stays active.
          ctx.pic.advanceTime=advance;
          console.error('Local price publication stopped. Marks expire after 180 seconds.',error);
        }
      };
      console.log('Test guard active. One synthetic USD equals one test ckUSDC. '+
        'The first desk action after each ten-second interval publishes a fresh round. '+
        'Review replacements again if the round changes.');
    }else if(process.env.ICRC_DESK_PRICES==='1')await seedTestPrices(ctx);
    await serve(desk, Number(process.env.ICRC_DESK_PORT));
    return {closed:true};
  }
  const {exercise}=await import('../client/installed.mjs');
  return exercise(ctx,desk,route);
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) {
  const {values}=parseArgs({options:{
    port:{type:'string',default:'4174'},artifact:{type:'string'},
    test:{type:'boolean'},prices:{type:'boolean'},guard:{type:'boolean'},output:{type:'string'},
  }});
  assert(!values.guard||!values.test,'--guard starts a local desk. Use --test separately.');
  const artifact=values.artifact??resolve(import.meta.dirname,'../artifacts',
    'guard','exchange.manifest.json');
  if(!/^\d{1,5}$/.test(values.port)||Number(values.port)>65535)throw Error('Invalid loopback port');
  if(!process.env.POCKET_IC_BIN)throw Error('Set POCKET_IC_BIN to the PocketIC binary.');
  const scratch=await mkdtemp(join(tmpdir(),'icrc-desk-'));
  const stop=join(scratch,'stop');
  const cleanup=()=>writeFileSync(stop,'');
  process.on('SIGINT',cleanup);process.on('SIGTERM',cleanup);
  try{
    const child=spawn('cdk-rsx',['test','--artifact',resolve(artifact),
      '--scenario',import.meta.filename,'--output',resolve(values.output||join(scratch,'receipt.json'))],{
      stdio:'inherit',detached:true,
      env:{...process.env,ICRC_DESK_PORT:values.test?'':values.port,ICRC_DESK_STOP:stop,
        ICRC_DESK_PRICES:values.prices?'1':'',ICRC_DESK_GUARD:values.guard?'1':'',
        ICRC_DESK_PARENT:String(process.pid)},
    });
    const [exit]=await once(child,'close');
    process.exitCode=exit??1;
  }finally{
    process.off('SIGINT',cleanup);process.off('SIGTERM',cleanup);
    await rm(scratch,{force:true,recursive:true});
  }
}
