// The exchange's global revision changes on each accepted Rechain action.
// The first message also fixes its own clock and reads advisory Takt state.
// Continuations read only immutable executions, closed orders and receipts.
import assert from 'node:assert/strict';

function reconcileMarkets(markets,assets) {
  const ids=new Set(),orders=new Map(),trades=new Set(),direct=new Map(),partial=new Map();
  const compare=(a,b)=>a.id===b.id?0:a.id<b.id?-1:1;
  for(const {asset,orders:rows,fills} of markets){
    // A surviving maker can have a smaller ID than many archived tickets.
    for(const order of rows.sort(compare)){
      assert.ok(order.id>0n&&!ids.has(order.id)&&!orders.has(order.key),'duplicate private order');
      ids.add(order.id);
      const ticket={asset,order,amount:0n,gross:0n,fee:0n};
      orders.set(order.key,ticket);
      if(order.kind===4||order.kind===5)direct.set(order.key,ticket);
    }
    for(const f of fills.sort(compare)){
      const ticket=orders.get(f.key);
      assert.ok(f.id>0n&&!trades.has(f.id)&&ticket?.asset===asset&&ticket.order.side===f.side,
        'duplicate or misattributed execution');
      trades.add(f.id);
      ticket.amount+=f.amount;
      ticket.gross+=f.gross;
      ticket.fee+=f.fee;
      if(direct.has(f.key)||ticket.order.kind===6){
        const {order}=ticket;
        assert.ok(f.maker===false&&f.at_ns===order.created_ns&&f.fee===f.gross/1_000n&&
          (f.side===0?f.price<=order.price:f.price>=order.price),'invalid swap execution');
        if(order.kind===6){
          const scale=10n**BigInt(assets[asset].decimals+2);
          assert.ok(f.amount>0n&&f.price>0n&&f.gross>0n&&f.amount*f.price/scale===f.gross,
            'incorrect paired execution gross');
          if(ticket.last)assert.ok(f.id===ticket.last+1n&&
            (f.side===0?f.price>=ticket.price:f.price<=ticket.price),'unordered paired execution');
          ticket.price=f.price;
          if(f.side===1){
            // Removing one atom from the final sale slice must make the
            // purchase unaffordable, even across a fee rounding boundary.
            const less=(f.amount-1n)*f.price/scale;
            ticket.lastAtom=f.gross-f.fee-(less-less/1_000n);
          }
        }
        ticket.first??=f.id;
        ticket.last=f.id;
      }
    }
  }
  for(const ticket of orders.values()){
    const {order,amount,gross,fee}=ticket;
    assert.deepEqual([amount,gross,fee],[order.filled,order.gross,order.fee],'incomplete execution totals');
    if(order.kind!==6)continue;
    const peer=orders.get(order.route_peer);
    assert.ok(peer?.order.kind===6&&peer.order.route_peer===order.key&&peer.asset!==ticket.asset&&
      [0,1].includes(order.side)&&peer.order.side!==order.side&&order.held===0n,'unpaired swap ticket');
    if(order.side===1)partial.set(order.key,{sale:ticket,buy:peer});
  }
  return {direct,partial};
}

function checkDirect(d,{asset,order,first=0n,last=0n}){
  assert.deepEqual([d.code,d.asset,d.side,d.exact,d.limit,d.deadline_ns,d.created_ns,d.status,
    d.base,d.gross,d.fee,d.first_fill,d.last_fill],
    [0,asset,order.side,order.kind===5,order.price,order.deadline_ns,order.created_ns,order.status,
      order.filled,order.gross,order.fee,first,last],'direct swap differs from its ticket or fills');
  assert.equal(order.route_peer,0n);
  assert.equal(order.amount,d.side?d.input:d.exact?d.target:d.base);
}

function checkPair(r,{sale,buy}){
  assert.ok(r.code===0&&r.requested>0n&&r.absolute>0n&&r.full>0n&&r.floor>0n&&r.cap>0n&&
    r.created_ns<r.deadline_ns&&sale.order.id<buy.order.id,'invalid paired terms');
  assert.deepEqual([r.free_source,r.free_target,r.free_quote,r.sale_plan,r.buy_plan],[0n,0n,0n,[],[]],
    'quote data in a committed paired receipt');
  for(const [t,asset,key,amount,limit,filled,gross,fee] of [
    [sale,r.source,r.sell_key,r.requested,r.floor,r.sold,r.sale_gross,r.sale_fee],
    [buy,r.target,r.buy_key,r.received,r.cap,r.received,r.buy_gross,r.buy_fee],
  ]){
    const o=t.order;
    assert.deepEqual([t.asset,o.key,o.amount,o.price,o.filled,o.gross,o.fee,o.status,o.created_ns,o.deadline_ns],
      [asset,key,amount,limit,filled,gross,fee,r.status,r.created_ns,r.deadline_ns],
      'paired swap differs from its tickets or fills');
  }
  if(r.status===5){
    assert.ok([1,2,3,4,5].includes(r.reason)&&[r.sold,r.received,r.sale_gross,r.sale_fee,r.buy_gross,
      r.buy_fee,r.residual,r.first_fill,r.last_sale,r.last_fill].every(n=>n===0n),'killed swap moved funds');
    return;
  }
  assert.ok(r.status===2&&r.reason===0&&r.sold>0n&&r.sold<=r.requested&&r.received>=r.absolute&&
    r.received*r.requested>=r.full*r.sold&&r.residual>=0n&&r.residual<sale.lastAtom&&
    r.sale_gross-r.sale_fee===r.buy_gross+r.buy_fee+r.residual,'invalid paired settlement');
  assert.deepEqual([sale.first,sale.last,buy.first,buy.last],
    [r.first_fill,r.last_sale,r.last_sale+1n,r.last_fill],'incorrect paired execution interval');
}

// A budget cannot be reconstructed from a ticket's executed quantity. Walk
// the caller's original terms only on an explicit activity/export request.
// The ticket set bounds the walk and supplies an independent membership check.
async function swapReceipts(call,revision,expected,sameOwner,method,keyField,check){
  const receipts=[];
  let after=0n;
  while(expected.size){
    const page=await call(method,after,64);
    sameOwner(page);
    assert.equal(page.revision,revision,'history changed while paging swaps');
    assert.ok(page.items.length>0&&page.items.length<=64&&(!page.more||page.items.length===64));
    for(const row of page.items){
      const key=row[keyField];
      assert.ok(key>after&&expected.has(key),'unexpected swap key');
      check(row,expected.get(key));
      expected.delete(key);
      receipts.push(row);
      after=key;
    }
    assert.equal(page.more,expected.size>0,'incomplete swap history');
  }
  return receipts;
}

export async function accountSnapshot(call,owner) {
  const snapshot=await call('account_snapshot');
  const sameOwner=page=>assert.deepEqual([...page.owner],[...owner.toUint8Array()],'history owner changed');
  sameOwner(snapshot);
  const {revision,inbox}=snapshot;
  const markets=snapshot.markets.map(m=>({...m,orders:[...m.orders],fills:[...m.fills]}));
  assert.equal(typeof revision,'bigint');
  assert.deepEqual(markets.map(m=>m.asset),[1,2,3,4]);
  const keys=new Set(inbox.map(t=>t.receipt.key));
  assert.equal(keys.size,inbox.length);
  const retired=[];
  let page=snapshot,after=0n;
  for(;;){
    sameOwner(page);
    assert.equal(page.revision,revision,'history changed while paging');
    assert.equal(typeof page.has_more,'boolean');
    assert.ok(page.retired.length<=64&&(!page.has_more||page.retired.length===64));
    if(page!==snapshot)assert.ok(page.retired.length>0,'missing continuation');
    for(const row of page.retired){
      assert.ok(row.key>after&&!keys.has(row.key),'duplicate or unordered receipt');
      assert.ok(row.kind===2&&row.status>=4&&row.status<=7);
      after=row.key;
      retired.push(row);
      // The unpruned journal can never contain more than this many actions.
      assert.ok(retired.length<=65_536);
    }
    if(!page.has_more)break;
    page=await call('account_retired',revision,after);
    assert.equal(page.code,0,'account changed before history was complete');
  }
  if(snapshot.wallet.wallet.member){
    let orderId=0n,fillId=0n;
    // Each of at most 65,536 journal actions creates at most two orders.
    // Each execution finishes a maker or a taker. Bound even bad continuations.
    let remaining=6*65_536;
    for(;;){
      const archive=await call('account_archive',revision,orderId,fillId);
      sameOwner(archive);
      assert.equal(archive.code,0,'account changed before archive was complete');
      assert.equal(archive.revision,revision,'history changed while paging');
      const {orders,fills,has_more}=archive;
      assert.equal(typeof has_more,'boolean');
      assert.ok(orders.length<=64&&fills.length<=64&&(!has_more||orders.length===64||fills.length===64));
      const count=orders.length+fills.length;
      assert.ok(count<=remaining&&(count>0||(!orderId&&!fillId)),'invalid archive continuation');
      remaining-=count;
      for(const {asset,order} of orders){
        assert.ok(markets[asset-1]?.asset===asset&&order.id>orderId&&order.status>=2&&order.status<=5&&order.held===0n);
        markets[asset-1].orders.push({...order,archived:true});
        orderId=order.id;
      }
      for(const {asset,fill} of fills){
        assert.ok(markets[asset-1]?.asset===asset&&fill.id>fillId);
        markets[asset-1].fills.push({...fill,archived:true});
        fillId=fill.id;
      }
      if(!has_more)break;
    }
  }
  const expected=reconcileMarkets(markets,snapshot.wallet.wallet.assets);
  const direct=await swapReceipts(call,revision,expected.direct,sameOwner,'direct_page','key',checkDirect);
  const partial=await swapReceipts(call,revision,expected.partial,sameOwner,'partial_page','sell_key',checkPair);
  return {...snapshot,markets,retired,direct,partial};
}

// Recovery may need a ticket that has left the book, or older slices of a
// still-open order. The order is authoritative. Only show execution prices
// when the immutable prefix reconciles with that exact order projection.
export async function orderReceipt(call,market,key,related){
  const [row,other]=await call('order_status',related?[key,related]:[key]);
  if(row===null)return {order:null,fills:[]};
  const {asset,order}=row.some;
  assert.ok(asset===market&&order.key===key,'order context changed');
  const receipt={order,fills:[]};
  if(related){
    assert.equal(other?.some.order.key,related,'related order unavailable');
    receipt.related=other.some;
  }
  if(!order.filled||order.route_peer)return receipt;
  let after=0n,through=0n,filled=0n;
  const fills=[];
  for(let turn=0;turn<2;turn++){
    const page=await call('my_fill_page',after,through,200);
    if(!turn)through=page.high_water;
    assert.ok(page.code===0&&page.gap===false&&page.high_water===through&&
      typeof page.has_more==='boolean'&&page.fills.length<=200&&(!page.has_more||page.fills.length===200));
    for(const {asset,fill} of page.fills){
      assert.ok(fill.id>after&&fill.id<=through);
      after=fill.id;
      // Another execution can commit between the receipt and the first page.
      if(fill.key!==key||filled===order.filled)continue;
      assert.ok(asset===market&&fill.side===order.side&&fill.amount>0n);
      fills.push(fill);
      filled+=fill.amount;
      assert.ok(filled<=order.filled);
    }
    assert.equal(page.next_after,after);
    if(filled===order.filled){
      reconcileMarkets([{asset,orders:[order],fills}]);
      return {...receipt,fills};
    }
    assert.ok(page.has_more&&after<through,'missing executions');
  }
  // Keep the recovery cost bounded. Full activity is available on demand.
  return receipt;
}

// The public tape uses global IDs. Walk actual market cursors across gaps.
const tradeLimit=100;
function publicRows(page,market,seconds,through) {
  assert.equal(page.code,0);
  assert.equal(page.asset,market);
  assert.equal(page.interval_secs,seconds);
  assert.equal(page.high_water,through);
  assert.equal(typeof page.has_more,'boolean');
  assert.ok(page.trades.length<=tradeLimit&&(!page.has_more||page.trades.length===tradeLimit));
  return page.trades.map(({id,at_ns,price,amount})=>{
    assert.ok(id>0n&&id<=through&&at_ns>=0n&&price>0n&&amount>0n);
    return {id,at_ns,price,amount};
  });
}

async function recent(call,market,before,through) {
  const page=await call('market_recent',market,before,through,tradeLimit);
  const trades=publicRows(page,market,0,through);
  assert.ok(trades.length>0,'missing retained executions');
  let cursor=before||through+1n;
  for(const t of trades){
    assert.ok(t.id<cursor,'unordered trade continuation');
    cursor=t.id;
  }
  assert.equal(page.next_after,cursor);
  return {asset:market,high_water:through,before,trades,has_more:page.has_more};
}

export async function olderTrades(call,market,before,through) {
  assert.ok(before>0n&&before<=through);
  return recent(call,market,before,through);
}

// One query for small markets. On larger tapes fetch only the newest page
// at the same high water, keeping the first query's clock and full metrics.
export async function marketSnapshot(call,market,seconds) {
  const first=await call('market_data',market,0n,0n,tradeLimit,seconds);
  const {asset,interval_secs,high_water,now_ns,last,open_24h,volume_24h,has_more}=first;
  const head=publicRows(first,market,seconds,high_water);
  let after=0n;
  for(const t of head){
    assert.ok(t.id>after&&t.at_ns<=now_ns);
    after=t.id;
  }
  assert.equal(first.next_after,after);
  assert.equal(has_more,after<high_water);
  const first_id=head[0]?.id??0n;
  let trades=head.reverse();
  if(has_more){
    const tail=await recent(call,market,0n,high_water);
    assert.equal(tail.has_more,true);
    trades=tail.trades;
    assert.equal(trades[0].id,high_water);
    assert.ok(trades.at(-1).id>first_id);
    // At 101–199 prints the two pages overlap across a possible rollover.
    assert.deepEqual(trades.filter(t=>t.id<=after),head.filter(t=>t.id>=trades.at(-1).id));
  }
  const candles=first.candles.map(({start_ns,open,high,low,close,volume})=>
    ({start_ns,open,high,low,close,volume}));
  return {asset,interval_secs,high_water,now_ns,last,open_24h,volume_24h,
    candles,first_id,trades,has_more};
}
