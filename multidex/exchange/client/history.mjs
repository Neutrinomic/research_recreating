// The server joins the caller's current account and archived records at
// one venue revision. Local filtering and paging must never request another
// revision, combine two identities or reinterpret an unsettled fee as paid.
import {display} from './amounts.mjs';
import {checkedDirect,directReason} from './direct.mjs';
import {checkedPartial,partialReason} from './paired.mjs';
import {checkedStageRows,stageStatus,stageName,stageSource,stageCode,stageWaiting,allowsStall} from './staging.mjs';

const states = ['', 'Prepared', 'In progress', 'Uncertain', 'Confirmed', 'Refused', 'Cancelled', 'Proven absent'];
const pageSize = 12;
const columns = ['time','time_ns','type','market','detail','status','key','source',
  'amount','amount_asset','gross','fee','fee_asset','fee_state','price','block','trade_id'];
const directColumns = ['side','mode','input','input_asset','spent','remaining','minimum','received',
  'output_asset','target','limit','deadline_ns','direct_gross','direct_fee','reason','first_fill','last_fill'];
const pairedColumns = ['requested','sold','remaining','input_asset','received','output_asset','absolute','full',
  'floor','cap','deadline_ns','sale_gross','sale_fee','buy_gross','buy_fee','residual','reason',
  'first_fill','last_sale','last_fill'];
const total = a => BigInt(a.free) + BigInt(a.held) + BigInt(a.locked);
const instant = ns => new Date(Number(BigInt(ns) / 1_000_000n));
const utc = ns => instant(ns).toISOString().replace('T',' ').replace('Z',' UTC');
const valid = value => { if (!value) throw Error('Inconsistent account history'); };
const unsigned = n => typeof n==='string' && /^(0|[1-9]\d{0,38})$/.test(n);
const newest = (a,b) => b.length-a.length || (a===b ? 0 : a<b ? 1 : -1);

export function balanceChanges(assets, baseline) {
  return assets.map((a,i)=>{
    const amount = total(a), delta = amount-baseline[i];
    return [a.symbol+(a.frozen?' · Frozen':''),
      ...[a.free,a.held,a.locked,amount].map(n=>display(n,a.decimals)),
      (delta>0n?'+':'')+display(delta,a.decimals)];
  });
}

// Fast path for a complete receipt in the current book. A packed book can
// omit a closed ticket, or just the first executions of a standing maker.
// In either case ask for the original key, never a new order or cancel.
export async function resolveOrder(current,item,post){
  const {book}=current;
  const check=ok=>{if(!ok)throw Error('Mismatched order receipt. Check the original request again.');};
  check(item.token===book.asset&&item.user===current.user);
  let order=book.orders.find(o=>o.key===item.key);
  let fills=book.fills.filter(f=>f.key===item.key),entry;
  const sum=field=>fills.reduce((n,f)=>n+BigInt(f[field]),0n);
  if(!order||sum('amount')!==BigInt(order.filled)){
    const result=await post({type:'status',key:item.key,user:item.user,market:item.token});
    check(result.code===0&&result.principal===current.principal&&result.exchange===current.exchange&&
      result.market===book.asset&&Array.isArray(result.fills));
    if(order)check(order.id===result.order?.id);
    ({order,fills,entry}=result);
    if(!order)return {entry};
    if(item.type==='swap'){
      const peer=result.related?.order;
      check(peer&&result.related.asset===item.target&&peer.key===item.buyKey&&peer.route_peer===order.key&&
        peer.side===0&&peer.kind===2&&peer.status===order.status&&peer.amount===item.buyAmount&&
        peer.price===item.buyPrice&&peer.deadline_ns===item.deadline&&
        peer.filled===(order.status===2?item.buyAmount:'0'));
    }
  }
  check(order.key===item.key&&[1,2,3,4,5].includes(order.status));
  if(item.type!=='cancel'){
    check(order.amount===item.amount&&order.price===item.price&&order.deadline_ns===item.deadline);
    if(item.type==='swap'){
      check(order.side===1&&order.kind===2&&order.route_peer===item.buyKey&&
        [2,5].includes(order.status)&&order.filled===(order.status===2?item.amount:'0'));
    }else{
      check(order.route_peer==='0'&&(item.type==='replace'?order.kind===0:
        order.kind===item.kind&&order.side===item.side));
    }
  }
  if(fills.length){
    check(fills.every(f=>f.key===order.key&&f.side===order.side)&&new Set(fills.map(f=>f.id)).size===fills.length&&
      sum('amount')===BigInt(order.filled)&&sum('gross')===BigInt(order.gross)&&sum('fee')===BigInt(order.fee));
  }
  return {order,fills,entry};
}

// A direct receipt describes the whole instruction. Gross and fee totals
// have separate columns so summing the execution columns counts each once.
function directSummary(d,order,base,assets) {
  try {checkedDirect(d,{type:'directStatus',key:order.key},assets);}
  catch {valid(false);}
  valid(d.asset===base.asset&&d.side===order.side&&d.exact===(order.kind===5)&&d.status===order.status&&
    d.base===order.filled&&d.gross===order.gross&&d.fee===order.fee&&d.limit===order.price&&
    d.created_ns===order.created_ns&&d.deadline_ns===order.deadline_ns&&order.route_peer==='0'&&
    order.amount===(d.side?d.input:d.exact?d.target:d.base));
  const quote=assets[0],buy=d.side===0,settled=d.status===2,source=buy?quote:base,output=buy?base:quote;
  const side=buy?'Buy':'Sell',mode=d.exact?'Exact':'Partial allowed';
  return {time:instant(d.created_ns).toISOString(),time_ns:d.created_ns,type:'direct',
    market:base.symbol+'-'+quote.symbol,detail:'Direct swap · '+side+' · '+mode,
    status:settled?'Settled':'Killed',key:d.key,source:order.archived?'Archived':'Current',
    amount:display(d.base,base.decimals),amount_asset:base.symbol,gross:'',fee:'',fee_asset:quote.symbol,
    fee_state:settled?'Included in fills':'Not charged',price:'',block:'',trade_id:'',
    side,mode,input:display(d.input,source.decimals),input_asset:source.symbol,
    spent:display(d.spent,source.decimals),remaining:display(d.remaining,source.decimals),
    minimum:display(d.minimum,output.decimals),received:display(d.received,output.decimals),output_asset:output.symbol,
    target:display(d.target,base.decimals),limit:display(d.limit,8),deadline_ns:d.deadline_ns,
    direct_gross:display(d.gross,quote.decimals),direct_fee:display(d.fee,quote.decimals),
    reason:settled?'':directReason(d.reason),first_fill:d.first_fill,last_fill:d.last_fill};
}

function partialSummary(r,tickets,assets){
  const sale=tickets.get(r.sell_key),buy=tickets.get(r.buy_key);
  valid(sale&&buy&&sale.asset===r.source&&buy.asset===r.target);
  try {checkedPartial(r,{type:'partialStatus',key:sale.order.key},assets);}
  catch {valid(false);}
  for(const [leg,side,peer,amount,price,filled,gross,fee] of [
    [sale,1,r.buy_key,r.requested,r.floor,r.sold,r.sale_gross,r.sale_fee],
    [buy,0,r.sell_key,r.received,r.cap,r.received,r.buy_gross,r.buy_fee],
  ]){
    const o=leg.order;
    valid(o.side===side&&o.route_peer===peer&&o.amount===amount&&o.price===price&&o.filled===filled&&
      o.gross===gross&&o.fee===fee&&o.status===r.status&&o.held==='0'&&
      o.deadline_ns===r.deadline_ns&&o.created_ns===r.created_ns&&
      leg.filled===BigInt(filled)&&leg.gross===BigInt(gross)&&leg.fee===BigInt(fee));
  }
  if(r.status===2)valid(sale.first===r.first_fill&&sale.last===r.last_sale&&
    BigInt(buy.first)===BigInt(r.last_sale)+1n&&buy.last===r.last_fill);
  tickets.delete(r.sell_key);
  tickets.delete(r.buy_key);
  const source=assets[r.source],target=assets[r.target],quote=assets[0],settled=r.status===2;
  const sold=display(r.sold,source.decimals),cash=n=>display(n,quote.decimals);
  return {time:instant(r.created_ns).toISOString(),time_ns:r.created_ns,type:'partial',
    market:source.symbol+'-'+target.symbol,detail:'Partial swap · '+source.symbol+' → '+target.symbol,
    status:settled?'Settled':'Killed',key:r.sell_key,sell_key:r.sell_key,buy_key:r.buy_key,
    source:sale.order.archived?'Archived':'Current',amount:sold,amount_asset:source.symbol,
    gross:'',fee:'',fee_asset:quote.symbol,fee_state:settled?'Included in fills':'Not charged',
    price:'',block:'',trade_id:'',requested:display(r.requested,source.decimals),sold,
    remaining:display(BigInt(r.requested)-BigInt(r.sold),source.decimals),input_asset:source.symbol,
    received:display(r.received,target.decimals),output_asset:target.symbol,
    absolute:display(r.absolute,target.decimals),full:display(r.full,target.decimals),
    floor:display(r.floor,8),cap:display(r.cap,8),deadline_ns:r.deadline_ns,
    sale_gross:cash(r.sale_gross),sale_fee:cash(r.sale_fee),buy_gross:cash(r.buy_gross),buy_fee:cash(r.buy_fee),
    residual:cash(r.residual),reason:settled?'':partialReason(r.reason),
    first_fill:r.first_fill,last_sale:r.last_sale,last_fill:r.last_fill};
}

export function timeline(data, current) {
  valid(data.schema==='multidex-icrc-desk/v1' && data.exchange===current.exchange &&
    data.principal===current.principal && unsigned(data.revision) && unsigned(data.as_of_ns) &&
    Array.isArray(data.assets) && data.assets.length===5 && Array.isArray(data.markets) && data.markets.length===4 &&
    Array.isArray(data.transfers) && Array.isArray(data.retired) &&
    (data.direct===undefined||Array.isArray(data.direct))&&(data.partial===undefined||Array.isArray(data.partial)));
  const direct=new Map((data.direct??[]).map(d=>[d.key,d]));
  const paired=new Map();
  valid(direct.size===(data.direct?.length??0));
  const assets=data.assets, quote=assets[0], rows=[], trades=new Set(), payments=new Set();
  for (const [i,a] of assets.entries()) {
    const expected=current.wallet.assets[i];
    valid(a.asset===i && a.symbol===expected.symbol && a.decimals===expected.decimals &&
      a.ledger===current.ledgers[i] && typeof a.frozen==='boolean' &&
      [a.free,a.held,a.locked].every(unsigned));
  }
  const stages=new Map(),released=new Map();
  if(data.stages!==undefined){
    checkedStageRows(data.stages,assets,data.as_of_ns);
    valid(!data.stages.length||data.stages.at(-1).ordinal==='1');
    for(const r of data.stages){
      stages.set(r.key,r);
      const base=assets[r.asset],source=r.side?base:quote;
      rows.push({time:instant(r.created_ns).toISOString(),time_ns:r.created_ns,type:'stage',
        market:base.symbol+'-'+quote.symbol,detail:stageName(r)+' · '+(r.side?'Sell':'Buy'),status:stageStatus(r.status,r.order,r.source),
        key:r.key,source:'Private receipt',amount:display(r.amount,base.decimals),amount_asset:base.symbol,
        gross:'',fee:'',fee_asset:quote.symbol,fee_state:stageCode(r)===2||r.order&&r.order.filled!=='0'?'See fills':'Not charged',
        price:display(r.price,8),block:'',trade_id:'',order_id:r.order_id,epoch:r.epoch,
        ...(allowsStall(r)?{stage_policy:'Stall allowed',decision_source:stageSource(r),
          effective_limit:r.order?display(r.order.price,8):''}:{}),
        reserved:display(r.reserved,source.decimals),reserve_asset:source.symbol,
        still_held:display(stageWaiting(r)?r.reserved:r.order?.held??0,source.decimals),
        ...(r.order?{filled:display(r.order.filled,base.decimals),remaining:display(r.order.remaining,base.decimals)}:{}),
        deadline_ns:r.deadline_ns,final_ns:r.final_ns,round:r.round,dispatch_ns:r.dispatch_ns,
        observed_ns:r.observed_ns,applied_ns:r.applied_ns,test_usd:r.mark==='0'?'':display(r.mark,8)});
    }
  }
  for (const [i,market] of data.markets.entries()) {
    const asset=assets[i+1];
    valid(market.asset===asset.asset && market.symbol===asset.symbol &&
      Array.isArray(market.fills) && Array.isArray(market.orders));
    const swaps=new Set();
    for (const o of market.orders) {
      const staged=stages.get(o.key);
      if(staged){
        const status=stageCode(staged);
        valid(!released.has(o.key)&&market.asset===staged.asset&&o.id===staged.order_id&&o.id!=='0'&&
          o.side===staged.side&&o.price===(staged.order?.price??staged.price)&&o.amount===staged.amount&&
          o.created_ns===staged.final_ns&&o.deadline_ns===staged.deadline_ns);
        if(status===18){
          valid(['kind','route_peer','status','remaining','filled','held','gross','fee']
            .every(k=>staged.order[k]===o[k]));
        }else valid(o.kind===2&&o.held==='0'&&[2,3].includes(status)&&o.status===(status===2?2:5)&&
          o.filled===(status===2?staged.amount:'0')&&o.gross===staged.gross&&o.fee===staged.fee);
        released.set(o.key,{order:o,filled:0n,gross:0n,fee:0n,releaseGross:0n,releaseFee:0n});
      }
      if(o.kind===6){
        valid(!paired.has(o.key));
        paired.set(o.key,{asset:market.asset,order:o,filled:0n,gross:0n,fee:0n});
      }
      if(o.kind!==4&&o.kind!==5)continue;
      rows.push(directSummary(direct.get(o.key),o,asset,assets));
      swaps.add(o.key);
      direct.delete(o.key);
    }
    for (const f of market.fills) {
      valid([f.id,f.key,f.price,f.amount,f.at_ns,f.gross,f.fee].every(unsigned) &&
        !trades.has(f.id) && [0,1].includes(f.side) && typeof f.maker==='boolean');
      trades.add(f.id);
      const price=display(f.price,8),amount=display(f.amount,asset.decimals),leg=paired.get(f.key);
      const staged=stages.get(f.key);
      if(staged){
        const sum=released.get(f.key),at=BigInt(f.at_ns),gross=BigInt(f.gross),fee=BigInt(f.fee);
        valid(sum&&market.asset===staged.asset&&f.side===staged.side&&gross>0n&&
          gross===BigInt(f.amount)*BigInt(f.price)/(10n**BigInt(asset.decimals+2))&&
          fee===gross/(f.maker?2000n:1000n)&&at>=BigInt(staged.final_ns)&&
          at<BigInt(staged.deadline_ns)&&at<=BigInt(data.as_of_ns));
        if(f.maker)valid(stageCode(staged)===18&&f.price===sum.order.price);
        else{
          valid(f.at_ns===staged.final_ns&&(f.side?BigInt(f.price)>=BigInt(sum.order.price):
            BigInt(f.price)<=BigInt(sum.order.price)));
          sum.releaseGross+=gross;
          sum.releaseFee+=fee;
        }
        sum.filled+=BigInt(f.amount);
        sum.gross+=gross;
        sum.fee+=fee;
      }
      if(leg){
        valid(leg.asset===market.asset&&leg.order.side===f.side&&!f.maker&&f.at_ns===leg.order.created_ns&&
          BigInt(f.amount)>0n&&BigInt(f.gross)>0n&&BigInt(f.fee)===BigInt(f.gross)/1_000n&&
          (!leg.last||BigInt(f.id)===BigInt(leg.last)+1n));
        leg.first??=f.id;
        leg.last=f.id;
        leg.filled+=BigInt(f.amount);
        leg.gross+=BigInt(f.gross);
        leg.fee+=BigInt(f.fee);
      }
      rows.push({time:instant(f.at_ns).toISOString(),time_ns:f.at_ns,type:'fill',
        ...(leg?{sell_key:f.side?f.key:leg.order.route_peer,buy_key:f.side?leg.order.route_peer:f.key}:{}),
        market:asset.symbol+'-'+quote.symbol,detail:(leg?'Partial swap · ':swaps.has(f.key)?'Direct swap · ':staged?stageName(staged)+' · ':'')+
          (f.side===0?'Buy':'Sell')+' · '+(f.maker?'Maker':'Taker')+
          ' · #'+f.id+' at '+price+' '+quote.symbol,status:'Filled',key:f.key,source:f.archived?'Archived':'Current',
        amount,amount_asset:asset.symbol,gross:display(f.gross,quote.decimals),
        fee:display(f.fee,quote.decimals),fee_asset:quote.symbol,fee_state:'Charged',price,block:'',trade_id:f.id});
    }
  }
  valid(!direct.size);
  for(const r of stages.values()){
    const sum=released.get(r.key);
    valid(Boolean(sum)===(r.order_id!=='0'));
    if(sum)valid(['filled','gross','fee'].every(k=>sum[k]===BigInt(sum.order[k]))&&
      sum.releaseGross===BigInt(r.gross)&&sum.releaseFee===BigInt(r.fee));
  }
  for(const r of data.partial??[])rows.push(partialSummary(r,paired,assets));
  valid(!paired.size);
  for (const [source,receipts] of [['Current',data.transfers],['Retired',data.retired]]) {
    for (const t of receipts) {
      const asset=assets[t.asset];
      valid(asset && asset.asset===t.asset && [1,2,3].includes(t.kind) &&
        Number.isInteger(t.status) && states[t.status] && !payments.has(t.key) && !stages.has(t.key) &&
        [t.key,t.created,t.amount,t.block,t.fee].every(unsigned) &&
        (source!=='Retired' || (t.kind===2 && t.status>=4)));
      payments.add(t.key);
      const paid=t.status===4, released=t.status>=5;
      rows.push({time:instant(t.created).toISOString(),time_ns:t.created,type:t.kind===2?'withdrawal':'deposit',
        market:asset.symbol,detail:['','ICRC-2 deposit','Withdrawal','Direct deposit'][t.kind],
        status:states[t.status],key:t.key,source,amount:display(t.amount,asset.decimals),
        amount_asset:asset.symbol,gross:'',fee:released?'0':display(t.fee,asset.decimals),
        fee_asset:asset.symbol,fee_state:paid?'Charged':released?'Not charged':'Quoted',
        price:'',block:paid?t.block:'',trade_id:''});
    }
  }
  // The trade ID breaks equal-time fill ties. Receipt keys are random,
  // so equal-time transfers keep their source order with no sequence claim.
  return rows.sort((a,b)=>newest(a.time_ns,b.time_ns)||newest(a.trade_id,b.trade_id));
}

function localDay(iso) {
  const d=new Date(iso);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}

export function filterActivity(rows,{symbol,kind,search='',from,to}) {
  const text=search.trim().toLowerCase();
  return rows.filter(r=>{
    if ((kind && r.type!==kind) || (symbol && r.amount_asset!==symbol&&
      !(r.type==='partial'&&r.output_asset===symbol))) return false;
    if (from || to) {
      const day=localDay(r.time);
      if ((from && day<from) || (to && day>to)) return false;
    }
    return !text || [r.market,r.type,r.detail,r.status,r.key,r.source,r.amount,r.block,r.reason??'',
      r.sell_key??'',r.buy_key??'']
      .some(v=>v.toLowerCase().includes(text));
  });
}

function csvCell(value) {
  const text=String(value);
  // Preserve numeric fields and protect free text even behind whitespace.
  const prefix=typeof value==='string' && /^\s*[=+\-@\t\r\n]/.test(text) ? "'" : '';
  return '"'+prefix+text.replaceAll('"','""')+'"';
}

export function activityCSV(rows) {
  const fields=[...new Set([...columns,...(rows.some(row=>row.type==='direct')?directColumns:[]),
    ...(rows.some(row=>row.type==='stage')?['order_id','epoch','reserved','reserve_asset','still_held','filled','remaining','deadline_ns',
      'final_ns','round','dispatch_ns','observed_ns','applied_ns','test_usd']:[]),
    ...(rows.some(row=>row.stage_policy)?['stage_policy','decision_source','effective_limit']:[]),
    ...(rows.some(row=>row.sell_key)?['sell_key','buy_key']:[]),
    ...(rows.some(row=>row.type==='partial')?pairedColumns:[])])];
  return [fields,...rows.map(row=>fields.map(name=>row[name]??''))]
    .map(values=>values.map(csvCell).join(',')).join('\r\n')+'\r\n';
}

function activityCells(r){
  const time=r.time.replace('T',' ').replace('Z',''),action=r.detail+' · Key '+r.key;
  const status=r.status+' · '+r.source+(r.reason?' · '+r.reason:'');
  if(r.type==='stage')return [time,action+' · Limit '+r.price+' ckUSDC'+
    (r.effective_limit?' · Effective '+r.effective_limit+' ckUSDC':''),
    r.amount+' '+r.amount_asset+' · Initial reserve '+r.reserved+' '+r.reserve_asset+
      ' · Still held '+r.still_held+' '+r.reserve_asset,
    '—',r.fee_state,status+(r.decision_source?' · '+r.decision_source:'')+(r.order_id!=='0'?' · Order #'+r.order_id:'')];
  if(r.type==='partial')return [time,action+' · Buy key '+r.buy_key+
    ' · Sale floor '+r.floor+' · Buy cap '+r.cap+' ckUSDC',
    'Sold '+r.sold+' of '+r.requested+' '+r.input_asset+' · Received '+r.received+' '+r.output_asset+
      ' · Unused '+r.remaining+' '+r.input_asset+' · Surplus '+r.residual+' '+r.fee_asset,
    'Sale '+r.sale_gross+' · Buy '+r.buy_gross,
    r.reason?'Not charged':'Sale '+r.sale_fee+' · Buy '+r.buy_fee+' '+r.fee_asset,status];
  if(r.type==='direct')return [time,action+' · Limit '+r.limit+' ckUSDC · Minimum '+r.minimum+' '+r.output_asset,
    'Spent '+r.spent+' of '+r.input+' '+r.input_asset+' · Received '+r.received+' '+r.output_asset+
      ' · Unused '+r.remaining+' '+r.input_asset,
    r.direct_gross,r.reason?'Not charged':r.direct_fee+' '+r.fee_asset,status];
  return [time,action,r.amount+' '+r.amount_asset,r.gross||'—',r.fee_state==='Not charged'?r.fee_state:
    r.fee+' '+r.fee_asset+(r.fee_state==='Quoted'?' · Quoted':''),status+(r.block?' · Block '+r.block:'')];
}

// Only fixed labels are markup. Account values go through textContent or
// the desk's table helper, never through an HTML or URL parser.
const markup=`
  <div class="historyActions">
    <button id="historyRefresh" type="button">Refresh activity</button>
    <p id="historyNotice" role="status"></p>
  </div>
  <h3 id="balanceChangesHeading">Exchange balances</h3>
  <p class="sub" id="historyBaseline"></p>
  <div id="balanceChanges"></div>
  <h3 id="accountTimelineHeading">Fills, staged orders, swaps and transfers</h3>
  <p class="sub">Times show execution for trades and request creation for transfers. Gross trade value is in ckUSDC before fees. Swap summaries include the same trades listed under fills. Count only fills when adding up trading fees. Approval fees and external wallet activity are excluded.</p>
  <form id="historyFilters" role="search" aria-label="Filter account activity" autocomplete="off">
    <label>Asset or base token<select id="historyMarket"></select></label>
    <label>Activity<select id="historyKind">
      <option value="">All activity</option><option value="fill">Fills</option>
      <option value="stage">Staged orders</option>
      <option value="direct">Direct swaps</option>
      <option value="partial">Partial swaps</option>
      <option value="deposit">Deposits</option><option value="withdrawal">Withdrawals</option>
    </select></label>
    <label>Search activity<input type="search" id="historySearch" placeholder="Status, key or trade"></label>
    <label>From · local date<input id="historyFrom" type="date"></label>
    <label>Through · local date<input id="historyTo" type="date"></label>
    <button id="historyReset" type="button">Clear filters</button>
  </form>
  <p id="historySummary" class="summary" role="status"></p>
  <div id="accountTimeline"></div>
  <div class="historyActions">
    <button id="historyPrevious" type="button">Previous</button>
    <button id="historyNext" type="button">Next</button>
    <button id="historyCSV" type="button">Filtered CSV</button>
    <button id="historyJSON" type="button">Filtered JSON</button>
  </div>
  <p class="sub">Downloads include all matching rows across pages. Keep these records private. Use JSON to preserve long keys when a spreadsheet rounds numbers.</p>`;

export function setupHistory({post,scope,table,feedback}) {
  const $=id=>document.getElementById(id);
  const panel=$('accountHistory'), views=$('accountViews');
  let generation=0, baseline, seen, timer, profile, loaded, matches=[], offset=0;
  const owner=({user,current})=>current&&JSON.stringify([user,current.exchange,current.principal]);
  const active=s=>!s.stale && !!s.user && !!s.current && owner(s)===profile;
  const validRead=(s,id)=>{
    const now=scope();
    return generation===id && panel.open && active(now) && now.current===s.current;
  };

  function invalidate() {
    generation++;
    loaded=seen=undefined;
    matches=[];
    offset=0;
    if (!views.childElementCount) return;
    for (const id of ['balanceChanges','accountTimeline']) table(id,[],[],'');
    for (const id of ['historyPrevious','historyNext','historyCSV','historyJSON']) $(id).disabled=true;
    for (const id of ['historyNotice','historyBaseline','historySummary']) $(id).textContent='';
    $('historyRefresh').disabled=false;
  }

  function clear() {
    invalidate();
    clearTimeout(timer);
    profile=baseline=undefined;
    panel.open=false;
    views.replaceChildren();
  }

  function paint() {
    if (!loaded) return;
    const from=$('historyFrom'), to=$('historyTo'), filter=$('historyMarket').value;
    const invalid=!from.validity.valid || !to.validity.valid || (from.value && to.value && from.value>to.value);
    matches=invalid?[]:filterActivity(loaded.rows,{
      symbol:filter && loaded.assets[Number(filter)].symbol,
      kind:$('historyKind').value,search:$('historySearch').value,from:from.value,to:to.value});
    const page=matches.slice(offset,offset+pageSize);
    $('historySummary').textContent=invalid?'Choose a valid date range with the start on or before the end.':
      !matches.length?'No matching activity to export.':
      (offset+1)+'–'+(offset+page.length)+' of '+matches.length+' matching records · Newest first';
    table('accountTimeline',['Time UTC','Activity','Amount','Gross ckUSDC','Fee','Status'],
      page.map(activityCells),'No activity to show.');
    $('historyPrevious').disabled=offset===0;
    $('historyNext').disabled=offset+pageSize>=matches.length;
    $('historyCSV').disabled=$('historyJSON').disabled=!matches.length;
  }

  function download(kind) {
    if (!loaded || !matches.length || !validRead(loaded.scope,loaded.id)) return;
    const json=kind==='json';
    const blob=new Blob([json?JSON.stringify(matches,null,2)+'\n':activityCSV(matches)],
      {type:json?'application/json':'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob);
    try {
      const link=document.createElement('a');
      link.href=url;
      link.download='multidex-activity-'+loaded.time+'.'+kind;
      link.click();
      feedback('Filtered activity prepared. Keep the downloaded file private.');
    } finally {setTimeout(()=>URL.revokeObjectURL(url),30_000);}
  }

  function mount(assets) {
    views.innerHTML=markup;
    $('historyMarket').add(new Option('All assets',''));
    for (const a of assets) $('historyMarket').add(new Option(a.symbol,String(a.asset)));
    const refilter=()=>{offset=0;paint();};
    $('historyFilters').oninput=refilter;
    $('historyFilters').onsubmit=e=>{e.preventDefault();refilter();};
    $('historyReset').onclick=()=>{$('historyFilters').reset();refilter();};
    $('historyPrevious').onclick=()=>{offset=Math.max(0,offset-pageSize);paint();};
    $('historyNext').onclick=()=>{if (offset+pageSize<matches.length) offset+=pageSize;paint();};
    $('historyRefresh').onclick=refresh;
    $('historyCSV').onclick=()=>download('csv');
    $('historyJSON').onclick=()=>download('json');
  }

  async function refresh() {
    const s=scope();
    if (!s.user || !s.current || s.stale) return invalidate();
    if (profile && owner(s)!==profile) clear();
    if (!baseline) {
      profile=owner(s);
      baseline={time:s.current.wallet.now,totals:s.current.wallet.assets.map(total),label:'sign-in'};
    }
    if (!panel.open) return;
    if (!views.childElementCount) mount(s.current.wallet.assets);
    invalidate();
    const id=generation;
    $('historyRefresh').disabled=true;
    $('historyNotice').textContent='Loading account activity…';
    try {
      const data=await post({type:'history',user:s.user});
      if (!validRead(s,id)) return;
      const rows=timeline(data,s.current);
      table('balanceChanges',['Asset','Free','Held','Locked','Total','Change'],
        balanceChanges(data.assets,baseline.totals),'');
      $('historyBaseline').textContent='Change since '+baseline.label+' · '+utc(baseline.time)+
        '. Totals include holds and locked withdrawals. Close this view for 30 seconds to save a new comparison in this session.';
      $('historyNotice').textContent='Revision '+data.revision+' · '+utc(data.as_of_ns);
      loaded={scope:s,id,rows,time:data.as_of_ns,assets:data.assets};
      paint();
      seen={time:data.as_of_ns,totals:data.assets.map(total),label:'last look'};
    } catch {
      if (!validRead(s,id)) return;
      invalidate();
      $('historyNotice').textContent='Account history unavailable. Refresh to try again.';
    } finally {
      if (validRead(s,id)) $('historyRefresh').disabled=false;
    }
  }

  panel.ontoggle=()=>{
    clearTimeout(timer);
    if (panel.open) return refresh();
    const last=seen, closed=profile;
    invalidate();
    if (last) timer=setTimeout(()=>{
      if (!panel.open && profile===closed) baseline=last;
    },30_000);
  };
  return {clear,refresh,invalidate};
}
