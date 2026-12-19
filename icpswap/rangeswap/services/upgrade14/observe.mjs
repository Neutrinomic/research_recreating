// Query-only inventory of a registered pool and both local fixture ledgers.
// The coordinator separately checks mode transitions, dispatch and Rechain
// ancestry. All remaining business and custody fields must compare exactly.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {orderInventory} from './order-inventory.mjs';
import {inspectDelivery,validateDelivery} from './connect.mjs';
import {verifyFills} from './connect-history.mjs';
import {returnEvidence,checkStaging} from './return-pin.mjs';
import {returnRows} from './return-rows.mjs';
import {returnBlocks} from './return-blocks.mjs';

const hex = bytes => Buffer.from(bytes).toString('hex');
const bytes = principal => principal.toUint8Array();
const key = (owner,id) => hex(owner)+'/'+id;
const account = owner => ({owner,subaccount:[]});
const legs = ['funding','output','refund'];

// Keep JSON round trips exact even with nat64 values above 2^53. Generated
// Wire records and Candid records need not share a JS prototype.
function plain(value) {
  if(typeof value==='bigint') return String(value);
  if(value instanceof Uint8Array) return hex(value);
  if(Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value,plain);
  if(value===null || typeof value!=='object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,plain(value[k])]));
}
const same = (actual,expected,label) => assert.deepEqual(plain(actual),plain(expected),label);
function matches(actual,expected,label) {
  for(const [k,v] of Object.entries(expected)) same(actual[k],v,label+'.'+k);
}
function queries(pic,wire,pool) {
  const url = new URL(pic.client.serverClient.baseUrl);
  assert.ok(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    && url.port && /^\/instances\/\d+$/.test(pic.client.instancePath),'loopback PocketIC required');
  return sender=>async (name,...args)=>{
    const m=wire[name];
    assert.equal(m.mode,'query','inventory permits queries only');
    return m.decodeResponse(await pic.queryCall({
      sender,canisterId:pool,method:m.methodName,arg:m.encodeRequest(args),
    }));
  };
}

async function head(read,pool,records) {
  const index=records-1n;
  const log=(await read('debug_log',{some:1},null,1)).ok;
  assert.equal(log.tip.some.length,32);
  matches(log,{pool,revision:records,window:1,next:null},'Rechain tip');
  assert.equal(log.entries.length,1);
  matches(log.entries[0],{index,hash:log.tip.some},'Rechain event');
  const page=(await read('history_page',index,1)).ok;
  matches(page,{chain:0,log_length:records},'Rechain page');
  assert.equal(page.blocks.length,1);
  const {id,block}=page.blocks[0];
  assert.equal(id,index);
  const context=block.header.context;
  matches(context,{source:pool,index,chain:0},'Rechain block');
  assert.equal(block.disclosure.tag,'Original');
  assert.equal(context.phash.some.length,32); // Pin and activation are mandatory.
  return {tip:hex(log.tip.some),parentTip:hex(context.phash.some),lastTag:log.entries[0].tag};
}

async function portfolio(read,context,limits) {
  const {mode,...market}=(await read('market_snapshot')).some;
  assert.equal(mode,context.mode);
  matches(market,context.market,'market');
  const positions=[],ticks=[],ranges=[];
  let after=0n;
  do {
    const page=await read('position_page',false,after,32);
    assert.equal(page.total,limits.positions);
    assert.equal(page.rows.length,Math.min(32,page.total-positions.length));
    for(const row of page.rows) {
      assert.ok(row.id>after);
      after=row.id;
      const {last0,last1,...amounts}=row;
      const detail=await read('position',row.id);
      matches(detail,amounts,'position');
      positions.push({...detail,last0,last1});
    }
  } while(positions.length<limits.positions);
  let tick=-887273;
  do {
    const rows=await read('tick_infos',tick,32);
    assert.equal(rows.length,Math.min(32,limits.ticks-ticks.length));
    for(const row of rows) {
      assert.ok(row.id>tick);
      tick=row.id;
      ticks.push(row);
    }
  } while(ticks.length<limits.ticks);
  let cursor=null;
  for(;;) {
    const rows=await read('range_positions',cursor,32);
    for(const row of rows) {
      const prev=cursor?.some;
      assert.ok(!prev || row.lower>prev[0] || (row.lower===prev[0] && row.upper>prev[1]));
      cursor={some:[row.lower,row.upper]};
      ranges.push(row);
    }
    if(rows.length<32) break;
  }
  const distinct=rows=>[...new Set(rows.map(r=>r.lower+'/'+r.upper))].sort();
  same(distinct(ranges),distinct(positions),'range index');
  const orders=await read('limit_orders',false);
  const queue=await read('limit_order_queue');
  same(queue,{pending:null,stack:[]},'drain order queue before inventory');
  return {market,positions,ticks,ranges,bitmaps:await read('tick_bitmaps'),orders,queue};
}

async function transactions(read,identity,health) {
  const state=await read('get_swap_record_state');
  const {paused,...stable}=state;
  matches(state,{...identity,paused:health.dispatch_paused,
    completed:health.admissions-health.pending_operations},'transaction state');
  assert.equal(state.scanned,state.legacy_end,'prepare the legacy transaction index before planning');
  assert.equal(state.visible,state.completed,'incomplete transaction index');
  assert.equal(state.pending+state.acknowledged,state.completed);
  const rows=[];
  do {
    const page=await read('transaction_archive',rows.length,null);
    same(page.state,state,'archive moved');
    assert.equal(page.rows.length,Math.min(100,state.completed-rows.length));
    for(const row of page.rows) {
      assert.equal(row.sequence,rows.length+1);
      rows.push(row);
    }
  } while(rows.length<state.completed);
  const pending=await read('get_pending_sync_data',null);
  same(pending.state,state,'pending queue moved');
  // The pending reader has no cursor. Above one page an entirely pending
  // archive is reconstructible, a partially acknowledged one is not.
  assert.ok(state.pending<=100 || state.acknowledged===0,'unobservable pending suffix');
  assert.equal(pending.rows.length,Math.min(100,state.pending));
  let sequence=0;
  for(const row of pending.rows) {
    assert.ok(row.sequence>sequence);
    sequence=row.sequence;
    same(row,rows[sequence-1],'pending receipt');
  }
  const open=[];
  let cursor=0;
  do {
    const page=await read('open_obligations',cursor,16);
    assert.equal(page.length,Math.min(16,health.pending_operations-open.length));
    for(const row of page) {
      assert.ok(row.cursor>cursor);
      cursor=row.cursor;
      open.push(row);
    }
  } while(open.length<health.pending_operations);
  return {state:stable,rows,pending:pending.rows.map(r=>r.sequence),open,
    checkpoint:await read('transaction_checkpoint')};
}

// Every physical admission appears exactly once in the completed archive
// or the open index. Join it to the private request using both owner and ID.
function indexTransactions({rows,open},count) {
  const indexed=new Map(), slots=new Set();
  function add(row,transaction,settled) {
    const k=key(row.owner,row.id);
    assert.ok(transaction>0 && transaction<=count && !slots.has(transaction),'duplicate or invalid slot');
    assert.ok(!indexed.has(k),'duplicate owner request or unsupported renewal lane');
    indexed.set(k,{row,transaction,settled});
    slots.add(transaction);
  }
  for(const item of rows) add(item.record,item.transaction,true);
  for(const item of open) add(item,item.cursor,false);
  assert.equal(indexed.size,count);
  return indexed;
}

async function ownerRows(read,identity,high,indexed) {
  const rows=[];
  let after=0n;
  do {
    const page=await read('operation_page',after,32);
    matches(page,{...identity,high},'operation page');
    for(const operation of page.rows) {
      const {status,created}=operation;
      assert.ok(status.id>after && status.id<=high);
      after=status.id;
      const k=key(identity.owner,after);
      const {row,transaction,settled}=indexed.get(k);
      indexed.delete(k);
      assert.equal(status.settled,settled);
      assert.ok(transaction>(rows.at(-1)?.transaction??0));
      matches(row,{created,decision:status.decision},'request');
      if(settled) {
        const {funding,output,refund,settled:done,...terms}=status;
        matches(row,terms,'archived request');
        if(operation.op) matches(row.liquidity.some,{op:operation.op,position:operation.position,
          order:operation.order,order_state:operation.order_state,automatic:operation.automatic},'LP receipt');
      }
      for(const name of legs) {
        const {execution,...leg}=status[name];
        matches(row[name],settled?leg:status[name],'receipt '+name);
      }
      rows.push({transaction,operation});
    }
    same(page.next,after<high?{some:after}:null,'operation cursor');
    if(after<high) assert.equal(page.rows.length,32,'incomplete owner history');
  } while(after<high);
  return rows;
}

// C14 adds the owner feed. Match both projections to the original client
// without adding version-specific fields to the stable comparison.
async function ownerFeed(read,identity,rows) {
  let through=[];
  for(let end=rows.length;;end-=32) {
    const start=Math.max(0,end-32);
    const batch=rows.slice(start,end).reverse();
    const next=start?[rows[start-1].operation.status.id,0n,0n]:[];
    for(const pending of [false,true]) {
      const page=(await read('owner_activity',through,32,pending)).some;
      same(page,{...identity,pending_funding:0,examined:batch.length,next,
        rows:pending?batch.filter(r=>!r.operation.status.settled):batch},'owner activity');
    }
    if(!start) break;
    through=next;
  }
}

function splitTerms({epoch,can_deposit,can_exit,role,next_request,remaining,...terms}) {
  return {epoch,terms,permissions:{role,can_deposit,can_exit},request:{next_request,remaining}};
}

async function ownersView(as,people,context,indexed,positions,hasFeed) {
  const {health,terms,identity,limits}=context;
  const access=[],accounts=[];
  let owned=0;
  for(const principal of people) {
    const read=as(principal);
    const owner=bytes(principal);
    const info=splitTerms(await read('pool_terms'));
    same(info.terms,terms,'shared terms');
    assert.equal(info.epoch,health.epoch);
    const {role,can_exit}=info.permissions;
    const enabled=role!==1 && health.mode!==2;
    const entry=enabled && limits.modes<254 && (health.mode===0 || [2,3].includes(role)
      || (limits.modes===0 && hex(owner)===hex(terms.creator)));
    matches(info.permissions,{can_exit:enabled,can_deposit:entry},'role permissions');
    access.push({owner,...info.permissions});
    const balances=await read('balances');
    assert.equal(info.request.next_request,balances.high+1n);
    const {creation,...ids}=identity;
    const rows=await ownerRows(read,{owner,...ids},balances.high,indexed);
    if(hasFeed) await ownerFeed(read,{owner,...identity,registry:terms.registry,
      records:health.records,mode:health.mode,can_exit,paused:health.dispatch_paused,
      retired:false,balances},rows);
    const idsOwned=positions.filter(p=>hex(p.owner)===hex(owner)).map(p=>p.id);
    for(let i=0;i<=idsOwned.length;i+=32) {
      same(await read('positions',owner,idsOwned[i-1]??0n,32),idsOwned.slice(i,i+32),'owned LP index');
    }
    owned+=idsOwned.length;
    const staging=await read('staging_subaccount');
    assert.equal(hex(staging),hex(stagingOf(owner)),'staging account');
    accounts.push({owner,...info.request,balances,rows,staging});
  }
  assert.equal(owned,positions.length,'missing LP owner');
  assert.equal(indexed.size,0,'missing request owner');
  assert.equal(accounts.filter(a=>a.rows.length).length,health.users,'incomplete account coverage');
  // There is no public enumeration of roles. For these fixtures each
  // nonzero rule was issued once. Every edit must be accounted for.
  const grants=access.filter(a=>a.role!==0).map(({owner,role})=>({owner,role}));
  assert.equal(grants.length,limits.policy_changes,'unaccounted role or order policy change');
  return {access,accounts,grants};
}

// A fee refusal is the only supported open obligation in this rehearsal.
// The original gross stays in the vault and in exactly one owner's reserve.
function reconcile(accounts,totals) {
  const expected=[];
  for(const {balances,rows} of accounts) {
    const reserved=[0n,0n];
    for(const {operation:{status,created}} of rows) {
      if(status.settled) continue;
      const {zero_for_one,output}=status;
      const asset=Number(!zero_for_one);
      assert.equal(status.route,5,'unresolved non-withdrawal');
      matches(status.funding,{state:0,gross:0n},'open funding');
      matches(status.refund,{state:0,gross:0n},'open refund');
      matches(output,{state:7,gross:status.requested,block:null},'fee hold required');
      assert.ok(output.gross>output.fee);
      reserved[asset]+=output.gross;
      const bucket=expected[asset]??={asset,funding:false,state:7,count:0,gross:0n,oldest_created:created};
      bucket.count++;
      bucket.gross+=output.gross;
      if(created<bucket.oldest_created) bucket.oldest_created=created;
    }
    same([balances.reserved0,balances.reserved1],reserved,'owner reserves');
  }
  same(totals,expected.filter(Boolean),'operator obligations');
}

async function ledgerBlocks(ledger) {
  const blocks=[];
  let length;
  do {
    const start=BigInt(blocks.length);
    const page=await ledger.icrc3_get_blocks([{start,length:100n}]);
    length??=page.log_length;
    assert.equal(page.log_length,length,'ledger moved during scan');
    assert.equal(page.archived_blocks.length,0,'local unarchived ICRC-3 fixture required');
    assert.ok(length>=start && (length===start || page.blocks.length>0),'missing ledger history');
    for(const {id,block} of page.blocks) {
      assert.equal(id,BigInt(blocks.length),'ledger history gap');
      blocks.push(block);
    }
  } while(BigInt(blocks.length)<length);
  assert.equal(BigInt(blocks.length),length);
  return blocks;
}

function receiptCheck(rows,asset,state,vault,recovery) {
  const {blocks}=state;
  const used=new Set();
  const party=owner=>({Array:[{Blob:Uint8Array.from(owner)}]});
  for(const {record} of rows) {
    assert.equal(record.subaccount.length,0,'default wallets required');
    for(const name of legs) {
      const leg=record[name];
      if(leg.asset!==asset || leg.state!==4) continue;
      const id=leg.block.some;
      assert.ok(id<BigInt(blocks.length) && !used.has(id),'missing or reused ledger block');
      used.add(id);
      const funding=name==='funding';
      const staged=funding && [1,3].includes(record.route);
      const pull=funding && [2,4].includes(record.route);
      if(funding) assert.ok(pull || staged,'unexpected funding route');
      const block=Object.fromEntries(blocks[Number(id)].Map);
      assert.equal(block.btype.Text,pull?'2xfer':'1xfer');
      const wallet=party(record.owner);
      const pool=party(vault);
      const source=pull?wallet:party(vault);
      if(staged) source.Array.push({Blob:stagingOf(record.owner)});
      const expected={op:{Text:'xfer'},from:source,to:funding?pool:wallet,
        amt:{Nat:leg.net},fee:{Nat:leg.fee},memo:{Blob:Uint8Array.from(leg.memo)},ts:{Nat:leg.sent_at}};
      if(pull) expected.spender=pool;
      assert.equal(leg.net+leg.fee,leg.gross);
      assert.equal(block.tx.Map.length,Object.keys(expected).length);
      same(Object.fromEntries(block.tx.Map),expected,'ICRC-3 transfer');
    }
  }
  if(recovery) {
    const evidence=returnBlocks(recovery.rows,state.ledger,vault,blocks,used);
    assert.equal(evidence.length,2,'missing return ledger evidence');
    checkStaging(recovery.rows,evidence,state,vault,stagingOf);
    recovery.proofs.push(...evidence);
  }
  for(const [id,block] of blocks.entries()) {
    const tx=Object.fromEntries(Object.fromEntries(block.Map).tx.Map);
    const caller=(tx.spender??tx.from)?.Array[0].Blob;
    const debit=tx.op.Text==='xfer' && !!caller && hex(caller)===hex(vault);
    assert.equal(used.has(BigInt(id)),debit,'unmatched pool transfer');
  }
}

function participants(owners,roles,creator) {
  const known=new Map();
  for(const p of [...owners,...roles,Principal.fromUint8Array(creator)]) {
    assert.ok(!p.isAnonymous() && bytes(p).length>0,'authenticated principals required');
    known.set(hex(bytes(p)),p);
  }
  return [...known.values()];
}

function stagingOf(owner) {
  const expected=new Uint8Array(32);
  expected[0]=owner.length;
  expected.set(owner,1);
  return expected;
}

// This projection remains available when the pool has stopped. Compare its
// digest to the previously reconciled ledger view before taking a snapshot
// and again before KEEP. No query to a stopped pool is required.
async function ledgerState(token,pool,people) {
  const {admin}=token;
  const blocks=await ledgerBlocks(admin);
  const fee=await admin.icrc1_fee();
  const wallets=[];
  for(const principal of people) {
    const owner=bytes(principal);
    const allowance=await admin.icrc2_allowance({account:account(principal),spender:account(pool)});
    wallets.push({owner,allowance,balance:await token.balance(principal),
      staged:await token.balance(pool,stagingOf(owner))});
  }
  const vault=await token.balance(pool);
  const supply=await admin.icrc1_total_supply();
  assert.equal((await admin.icrc3_get_blocks([])).log_length,BigInt(blocks.length),'ledger changed');
  return {ledger:bytes(token.id),fee,vault,supply,wallets,blocks};
}

export async function independentCustody(t,ctx,images) {
  const {id,owners,roles,entry,ledgers}=t;
  const recovery=t.returns ? await returnEvidence(ctx,images,t) : null;
  const people=participants(owners,roles,entry.creator);
  const custody=[];
  for(const token of ledgers) custody.push(await ledgerState(token,id,people));
  if(recovery) {
    custody.push(await ledgerState(recovery.foreign,id,people));
    await recovery.check();
    return plain({ledgers:custody,authority:recovery.authority});
  }
  if(t.connection) return plain({ledgers:custody,delivery:await inspectDelivery(ctx,images,t)});
  return plain(custody);
}

async function custodyView(token,asset,pool,people,accounts,metadata,transactions,recovery) {
  const state=await ledgerState(token,pool,people);
  receiptCheck(transactions.rows,asset,state,bytes(pool),recovery);
  assert.equal(state.fee,metadata['fee'+asset],'pool fee differs from pinned ledger');
  let due=metadata['inventory'+asset]; // Includes the protocol share.
  for(const {balances} of accounts) due+=balances['available'+asset]+balances['reserved'+asset];
  assert.equal(state.vault,due,'vault differs from inventory, available credit and reserved payouts');
  return state;
}

async function controls(read,recovery) {
  // Version delimits a single observation. Management operations deliberately
  // change it between observations. Cycles and age advance with work and time.
  const {version,cycles,liquid_cycles,dispatch_paused:paused,mode,epoch,records,totals,...health}
    =await read('operator_health');
  const {version:v,mode:m,modes,can_restore_mode:canRestore,...limits}=await read('operator_limits');
  assert.equal(v,version,'canister changed during inventory');
  assert.equal(m,mode);
  matches(health,{retired:false,workflow_pending:0,logical_calls:0,physical_calls:0,
    reactor_outgoing:0n,active_generation:0n},'drain work before inventory');
  const count=recovery?2:0;
  matches(limits,{foreign_used:count,staged0_used:count,staged1_used:count,activity_consumer:false},
    recovery?'unexpected return lane occupancy':'fixture requires empty recovery lanes and a non-consumer pool');
  health.totals=totals.map(({age_ns,...row})=>row);
  return {version,mode,modes,epoch,records,paused,canRestore,limits,health};
}

export async function observe({pic,wire,pool,gov,ledgers,owners,roles=[],
  target,ctx,images,initial=false}) {
  const as=queries(pic,wire,pool);
  const read=as(gov);
  const enrollment=target?.returns ? await returnEvidence(ctx,images,target) : null;
  const start=await controls(read,enrollment);
  const {mode,modes,epoch,records,paused,canRestore,limits,health}=start;
  const {mode:observedMode,records:observedRecords,...metadata}=await read('metadata');
  assert.equal(observedMode,mode);
  assert.equal(observedRecords,records);
  const {ledger0,ledger1,sqrt,tick}=metadata;
  same([ledger0,ledger1],ledgers.map(t=>bytes(t.id)),'pinned ledger pair');
  const admin=splitTerms(await read('pool_terms'));
  const {terms}=admin;
  assert.equal(admin.epoch,epoch);
  assert.ok(terms.creation>0n && !terms.retired,'active registered pool required');
  const {creation,fee_ppm,spacing,active,orders,retired}=terms;
  const identity={pool:bytes(pool),ledger0,ledger1,creation};
  const market={pool:identity.pool,ledger0,ledger1,fee_ppm,spacing,active,orders,retired,sqrt,tick};
  const context={identity,terms,limits:{...limits,modes},market,mode,
    health:{...health,records,mode,epoch,dispatch_paused:paused}};
  const history=await head(read,identity.pool,records);
  const activity=await read('activity_status');
  matches(activity,{incoming:0n,outgoing:0n,pending:false,consumer:false},'Reactor');
  const connected=!!target?.connection;
  assert.equal(connected,activity.configured,'missing enrollment or changed producer');
  assert.equal(limits.activity_configured,connected,'Reactor configuration');
  assert.ok(activity.confirmed<=activity.count && (connected || activity.confirmed===0n));
  assert.equal(health.unconfirmed_fills,activity.count-activity.confirmed);
  assert.equal(limits.forwarding_backlog,connected?health.unconfirmed_fills:0n);
  if(connected) {
    assert.equal(target.id.toText(),pool.toText());
    assert.equal(ctx.pic,pic);
    const additional=initial && mode!==2 ? 2n : 0n;
    assert.ok(records+additional<=1000n && activity.count<=records,'complete decision evidence required');
  }
  const fills=[];
  for(let i=1n;i<=activity.count;i++) {
    const fill=(await read('activity_record',i))?.some;
    assert.ok(fill,'missing activity record');
    fills.push(fill);
  }
  assert.equal(await read('activity_record',activity.count+1n),null,'trailing producer fill');
  same(activity.last,fills.length?{some:fills.at(-1)}:null,'last fill');
  const lp=await portfolio(read,context,limits);
  const receipts=await transactions(read,identity,context.health);
  const indexed=indexTransactions(receipts,health.admissions);
  const people=participants(owners,roles,terms.creator);
  const {access,accounts,grants}=await ownersView(as,people,context,indexed,lp.positions,!!wire.owner_activity);
  reconcile(accounts,health.totals);
  lp.failures=await orderInventory({as,people,accounts,lp,receipts,market,same});
  let recovery=null;
  if(enrollment) {
    assert.equal(pool.toText(),target.id.toText());
    assert.equal(pic,ctx.pic);
    assert.equal(connected,false,'mixed delivery and recovery fixture');
    assert.equal(initial?mode:target.mode,1,'return rehearsal requires withdrawal-only mode');
    const rows=await returnRows(read,as,identity.pool,start.version,limits,enrollment.entries);
    recovery={rows,proofs:[]};
  }
  const custody=[];
  for(const [asset,token] of ledgers.entries()) {
    custody.push(await custodyView(token,asset,pool,people,accounts,metadata,receipts,recovery));
  }
  if(enrollment) {
    const foreign=await ledgerState(enrollment.foreign,pool,people);
    assert.equal(foreign.vault,2996n,'protected foreign vault changed');
    assert.equal(foreign.fee,4n,'unexpected foreign fee');
    receiptCheck([],2,foreign,identity.pool,recovery);
    custody.push(foreign);
    await enrollment.check();
  }
  const business={pool:identity.pool,metadata,terms,health,limits,lp,receipts,activity,fills,
    accounts,grants,feeRefreshAfter:await read('fee_refresh_after')};
  if(recovery) business.recovery=recovery;
  if(connected) business.decisions=await verifyFills(read,identity.pool,records,history.tip,receipts,fills);
  const delivery=connected?await inspectDelivery(ctx,images,target):null;
  const view=plain({mode,modes,epoch,records,paused,canRestore,...history,access,business,
    custody:connected?{ledgers:custody,delivery}:
      enrollment?{ledgers:custody,authority:enrollment.authority}:custody});
  if(connected) validateDelivery(delivery,target,view,initial);
  same(await controls(read,enrollment),start,'pool changed during inventory');
  return view;
}
