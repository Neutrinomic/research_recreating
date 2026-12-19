// Local registered maintenance. Join the approved external receiver, the
// complete short claim prefix and the existing operator's custody checks.
import {Assert} from 'node:assert';
import {bytes,client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {createClaimReader} from '../protocol-claims/client.mjs';
import {local} from './target/client/local.mjs';
import {FEES} from './images.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const hex = values => Buffer.from(values).toString('hex');
const plain = obj => JSON.parse(JSON.stringify(obj,(_,v)=>
  typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? hex(v) : v));

// This path supports a single registry route on a two-base-token receiver.
// Reject any active command except a claim already confirmed by the pool.
// The independent ledger checks in observe.mjs validate its actual transfer.
export function matchDesk({info,state,routes,logs}, t, gov, registry) {
  const who = bytes(t.receiver), [a,b] = t.ledgers.map(l=>bytes(l.id));
  assert.deepEqual([info.receiver,info.controller,info.paused,info.burn_enabled],
    [who,true,true,false],'pause the configured V5 receiver before review');
  assert.deepEqual([state.registry,state.governance,state.icp,state.ics,state.lease,state.sync_failed,
    state.policy.to_ics,state.policy.to_governance],[bytes(registry),bytes(gov),b,a,0n,false,false,false],
    'receiver authority or workflow mismatch');
  assert.equal(routes.length,state.count);
  assert.ok(routes.length<=1,'expected at most one route');
  if(routes.length) {
    const [r] = routes;
    assert.deepEqual([r.pool,r.token0,r.token1,r.fee_ppm,r.active,r.listed],
      [bytes(t.id),a,b,t.entry.tier,true,true],'receiver route changed');
  }
  assert.ok(state.completed<=32n && BigInt(logs.length)===state.completed,'complete command log required');
  for(const [i,row] of logs.entries()) {
    assert.deepEqual([row.id,row.route,row.kind,row.stage],[BigInt(i+1),0,1,6]);
    assert.ok([0,1,6].includes(row.code),'unsupported claim outcome');
  }
  const c=state.active;
  if(c.id!==0n) {
    assert.deepEqual([state.phase,state.policy.automatic,state.automatic_id,c.id,c.kind,c.stage,c.route,
      c.paid,c.forced,routes.length],[1,true,c.id,state.completed+1n,1,5,0,0n,false,1],
      'receiver must be idle or awaiting a payment receipt');
  } else assert.equal(state.phase,0,'finish the receiver cycle before maintenance');
}

async function external(ctx,fees,t,gov) {
  const {pic,sender,canisterId}=ctx;
  const host=pocket(ctx), name=t.receiver.toText();
  const management=await host.status(name);
  assert.deepEqual(management,{controllers:[sender.toText()],digest:FEES,state:'running',version:management.version},
    'receiver management changed');
  const read=client(pic,t.receiver,fees.wire,sender);
  const {cycles_low,cycles_high,...info}=await read('info');
  const desk={info,state:await read('status'),routes:await read('routes'),logs:await read('logs',0n,32)};
  matchDesk(desk,t,gov,canisterId);
  assert.deepEqual(await host.status(name),management,'receiver changed during observation');
  return plain({management,...desk});
}

export function matchPayments(account,desk,totals) {
  const {state,logs} = desk;
  const payments=logs.filter(c=>c.code===0);
  for(const c of logs) if(c.code!==0) assert.equal(c.paid,'0');
  if(state.active.id!=='0') payments.push(state.active);
  assert.equal(account.renewals.length,0);
  assert.equal(payments.length,account.rows.length,'missing receiver withdrawal');
  const gross=[0n,0n];
  for(const [i,c] of payments.entries()) {
    const {status:s}=account.rows[i].operation;
    const leg=s.output;
    assert.ok(c.side===0 || c.side===1);
    assert.deepEqual([s.id,s.route,s.decision,s.zero_for_one,s.settled,s.expires,s.requested,
      s.subaccount,s.minimum,s.partial,leg.state,leg.gross,leg.fee],
      [c.pool_id,5,6,c.side===0,true,c.expires,c.amount,[],'0',false,4,c.amount,c['fee'+c.side]],
      'receiver instruction does not match pool receipt');
    assert.ok(BigInt(leg.gross)>BigInt(leg.fee) && leg.block?.some!==undefined);
    if(c.stage===6)
      assert.deepEqual([c.payout_block,BigInt(c.paid)],[leg.block.some,BigInt(leg.gross)-BigInt(leg.fee)]);
    gross[c.side]+=BigInt(leg.gross);
  }
  for(const side of [0,1]) {
    assert.equal(account.balances['reserved'+side],'0');
    assert.equal(BigInt(account.balances['available'+side])+gross[side],totals[side],
      'public credit must equal unspent balance and gross withdrawals');
  }
}

export const publicRows = claims => claims.map(({amount0,amount1,committed_at_ns},i)=>
  ({sequence:i+1,amount0,amount1,timestamp_ns:committed_at_ns}));

export async function comparePublic(reader,claims,receiver,amounts) {
  const state=await reader.state(), rows=[];
  const expected=publicRows(claims);
  assert.deepEqual([state.high,state.unindexed_records,state.receiver,state.last_collection_ns,
    state.inventory0,state.inventory1,state.protocol0,state.protocol1],
    [expected.length,0n,bytes(receiver),expected.at(-1)?.timestamp_ns??0n,...amounts],
    'public token state differs');
  let cursor=null;
  do {
    const page=await reader.page({cursor,limit:16});
    assert.equal(page.high,expected.length);
    rows.push(...page.entries);
    cursor=page.next;
    if(!cursor) assert.equal(page.complete,true,'missing legacy claim prefix');
  } while(cursor);
  assert.deepEqual(rows,expected,'C15 claim log differs from approved history');
}

// A short, complete diagnostic scan names the exact C14 actions the
// operator approved. The offline reducer separately verifies amounts.
async function credits(read,view,t,initial) {
  const n=BigInt(view.records);
  const extra=initial && view.mode!==2 ? 1n : 0n;
  assert.ok(n+extra<=BigInt(initial ? 256 : 257),'short local history required');
  let cursor=null, index=0n;
  const events=[];
  do {
    const page=(await read('debug_log',null,cursor,8)).ok;
    assert.deepEqual([page.revision,hex(page.tip.some),page.pool],[n,view.tip,bytes(t.id)]);
    for(const event of page.entries) {
      assert.equal(event.index,index++);
      if(event.tag==='protocol_collection')
        events.push([event.index,event.committed_at_ns,hex(event.hash)]);
    }
    cursor=page.next;
  } while(cursor);
  assert.equal(index,n);
  const totals=[0n,0n];
  const claims=t.claims.map(({index,committed_at_ns,hash,receiver,amount0,amount1})=>{
    assert.deepEqual(receiver,bytes(t.receiver));
    assert.ok([amount0,amount1].every(v=>typeof v==='bigint' && v>=0n && v<1n<<64n)
      && amount0+amount1>0n);
    totals[0]+=amount0;
    totals[1]+=amount1;
    return {index,committed_at_ns,hash:hex(hash),amount0,amount1};
  });
  assert.deepEqual(events,claims.map(c=>[c.index,c.committed_at_ns,c.hash]),'collection events changed');
  return {claims,totals};
}

export function maintenance(ctx,images,fixture,fees) {
  assert.equal(fees.wasmSha256,FEES);
  const host=local(ctx,images,fixture);
  const targets=new Map(fixture.targets.map(t=>[t.id.toText(),t]));
  const observeDesk=pool=>external(ctx,fees,targets.get(pool),fixture.gov);
  return {...host,
    async custody(pool) {
      const desk=await observeDesk(pool);
      const ledgers=await host.custody(pool);
      assert.deepEqual(await observeDesk(pool),desk);
      return {ledgers,desk};
    },
    async observe(pool,successor,initial=false) {
      const t=targets.get(pool);
      const desk=await observeDesk(pool);
      if(desk.state.active.id!=='0') {
        const owner=client(ctx.pic,t.id,images.source.wire,t.receiver);
        const op=await owner('operation',BigInt(desk.state.active.pool_id));
        if(!op.settled && op.output.state===3)
          throw Error('Keep the gross reserved and resolve the pending withdrawal with ledger evidence before maintenance.');
      }
      const view=await host.observe(pool,successor,initial);
      const {business}=view, {metadata,terms,accounts}=business;
      const receiver=hex(bytes(t.receiver));
      assert.equal(terms.receiver,receiver,'incorrect receiver identity');
      const account=accounts.find(a=>a.owner===receiver);
      assert.ok(account,'missing receiver account');
      const read=client(ctx.pic,t.id,images.source.wire,fixture.gov);
      const {claims,totals}=await credits(read,view,t,initial);
      matchPayments(account,desk,totals);
      if(successor) {
        const {wire}=images.destination;
        const reader=createClaimReader({pool:bytes(t.id),creation:t.creation,ledger0:t.entry.ledger0,
          ledger1:t.entry.ledger1,wire,query:client(ctx.pic,t.id,wire,fixture.gov)});
        await comparePublic(reader,claims,t.receiver,[metadata.inventory0,metadata.inventory1,
          terms.protocol0,terms.protocol1].map(BigInt));
      }
      assert.equal((await read('metadata')).records,BigInt(view.records));
      assert.deepEqual(await observeDesk(pool),desk,'receiver changed during review');
      return {...view,business:{...business,claims:plain(claims)},custody:{ledgers:view.custody,desk}};
    }
  };
}
