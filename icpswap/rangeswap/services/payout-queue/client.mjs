// Read-only replacement for the caller's payout summary. A transfer with
// an unknown outcome is still reserved even if it already reached the wallet.
import {ownerActivity} from '../owner-activity/client.mjs';

const WIDTH = 32;
// C14 physical rows include ordinary work, closes and both exit reserves.
const MAX_PAGES = Math.ceil((1_000_000 + 10_000 + 65_536 + 131_072) / WIDTH);

export class QueueLimit extends Error {
  constructor(pages) {
    super('Payout history exceeds the page budget. Start a new review with a larger budget.');
    this.name = 'QueueLimit';
    this.pages = pages;
  }
}

// Stop waiting immediately. A query already in progress may still finish.
// Its reply cannot publish a summary or schedule another page.
async function pageOf(reader, cursor, signal) {
  signal.throwIfAborted();
  let stop;
  const canceled = new Promise((_,reject)=>{
    stop = ()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try {
    return await Promise.race([reader.page({cursor,limit:WIDTH,pendingOnly:true}),canceled]);
  } finally {
    signal.removeEventListener('abort',stop);
  }
}

function add(items, totals, row) {
  for(const leg of row.legs) {
    if(leg.index === 0 || !leg.reserved) continue;
    const asset = totals.find(t=>t.ledger === leg.ledger);
    if(!asset || leg.destination.owner !== row.owner || leg.reserved !== leg.gross ||
        leg.gross <= leg.agreedFee || leg.block !== null || !leg.guidance) {
      throw new Error('Inconsistent outgoing payout');
    }
    const netIfPaid = leg.gross - leg.agreedFee;
    asset.reserved += leg.gross;
    asset.agreedFees += leg.agreedFee;
    asset.netIfPaid += netIfPaid;
    items.push({
      txIndex:row.transaction, leg:leg.index, request:row.request, lane:row.lane,
      label:row.label, route:row.route, zeroForOne:row.zeroForOne, position:row.position,
      order:row.order, automatic:row.automatic, created:row.created,
      caller:row.owner, token:leg.ledger, from:{owner:row.pool,subaccount:[]},
      to:leg.destination, amount:leg.gross, fee:leg.agreedFee, netIfPaid,
      memo:null, state:leg.state, nextActor:leg.nextActor, guidance:leg.guidance,
    });
  }
}

export function withdrawalQueue(feed) {
  // The reader validates the original principals and creation, independent
  // request sequences, physical order, revision, policy and continuation.
  const reader = ownerActivity(feed);
  const closed = new AbortController();
  async function read({maxPages=64,signal}={}) {
    if(!Number.isSafeInteger(maxPages) || maxPages<1 || maxPages>MAX_PAGES) {
      throw new RangeError('Choose a page budget between 1 and '+MAX_PAGES+'.');
    }
    const active = signal === undefined ? closed.signal : AbortSignal.any([closed.signal,signal]);
    const items = [];
    let cursor = null, examined = 0, assets;
    for(let pages=1; pages<=maxPages; pages++) {
      const page = await pageOf(reader,cursor,active);
      active.throwIfAborted();
      assets ??= page.assets.map(({ledger,available})=>({
        ledger, available, reserved:0n, agreedFees:0n, netIfPaid:0n,
      }));
      examined += page.examined;
      for(const row of page.rows) add(items,assets,row);
      cursor = page.next;
      if(cursor) continue;
      // Reconcile exactly what this wallet would show, independently of
      // the underlying reader's reconciliation of every raw activity row.
      if(assets.some((t,i)=>t.reserved !== page.assets[i].reserved ||
          t.netIfPaid + t.agreedFees !== t.reserved)) {
        throw new Error('Outstanding payouts do not match owner reserves. Refresh the queue.');
      }
      const {owner,pool,registry,creation,records,policy,pendingFunding} = page;
      return {owner,pool,registry,creation,records,policy,pendingFunding,pages,examined,assets,items,
        token0TotalAmount:assets[0].reserved,token1TotalAmount:assets[1].reserved};
    }
    throw new QueueLimit(maxPages);
  }
  function invalidate() {
    reader.invalidate();
    closed.abort(new Error('Wallet disconnected. Start a new review.'));
  }
  return Object.freeze({read,invalidate});
}
