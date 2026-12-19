// Local unseeded C13 KEEP. Real registry admission and the full 32,768-row
// prefix. No owner-activity query is used to establish expected receipts.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory,init} from '../../../peers/ledger/idl.mjs';
import {installPeer} from '../../../services/fees-v3/test/registry.mjs';
import {bytes,client,digest,install} from '../../../services/registry/test/wallet.mjs';
import {alice,bob,deadline,intent,named,waitFor} from '../../../test/rehearse.mjs';
export {args} from '../../../test/chunked.mjs';

const C13='b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711';
const REGISTRY='c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4';
const LEDGER='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const MAX=(1n<<64n)-1n, GROSS=4000n, HELD=700n;
const maker=named('history-maker'), anonymous=Principal.anonymous();
const account=owner=>({owner,subaccount:[]});
const desk=(ctx,image,who)=>(...args)=>ctx.callAs(who,image,...args);
const clock=async pic=>BigInt(Math.floor(await pic.getTime()))*1000000n;

async function setup(ctx) {
  const {pic,sender,canisterId:pool,baseline}=ctx;
  assert.equal(baseline.wasmSha256,C13);
  assert.equal(baseline.wire.configure,undefined);
  const dir=fileURLToPath(new URL('../../../target/reg13-strict/final/build/',import.meta.url));
  const peer=await installPeer(ctx,'registry',dir);
  assert.equal(peer.hash,REGISTRY);
  const registry=peer.id;
  const wasm=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  assert.equal(digest(wasm),LEDGER);
  async function ledger(fee) {
    const id=await install(ctx,wasm,IDL.encode(init({IDL}),[fee]));
    const as=owner=>{
      const a=pic.createActor(idlFactory,id);
      a.setPrincipal(owner);
      return a;
    };
    const actor=as(sender);
    const length=async()=>(await actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
    const approve=async(owner,target,amount)=>{
      const block=await length();
      await actor.mint(account(owner),amount+2n*fee);
      const r=await as(owner).icrc2_approve({spender:account(target),amount:amount+fee,
        fee:[fee],expected_allowance:[0n],expires_at:[],memo:[],from_subaccount:[],created_at_time:[]});
      assert.deepEqual(r,{Ok:block});
      return block+1n;
    };
    return {id,fee,actor,length,approve,balance:p=>actor.icrc1_balance_of(account(p))};
  }
  const tokens=[await ledger(2n),await ledger(3n)].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const [a,b]=tokens, fees={fee0:a.fee,fee1:b.fee,expires:await deadline(pic)};
  const govern=client(pic,registry,peer.wire,sender);
  const creator=client(pic,registry,peer.wire,maker);
  assert.equal(await govern('configure',bytes(a.id),a.fee,3n,bytes(sender)),0);
  for(const t of tokens) assert.equal(await govern('set_token',bytes(t.id),t.fee,true),0);
  assert.equal(await govern('set_policy',3n,true,true,bytes(named('history-operator'))),0);
  assert.equal(await ctx.call(baseline,'authorize_registry',bytes(registry)),true);
  await pic.updateCanisterSettings({canisterId:pool,sender,controllers:[sender,registry]});
  assert.equal(await govern('approve_hash',[...Buffer.from(C13,'hex')]),0);
  assert.equal(await govern('queue_pool',bytes(pool)),0);
  await a.approve(maker,registry,3n);
  assert.equal((await creator('move_funds',1n,2,3n,a.fee,fees.expires)).state,2);
  const pass=await creator('issue',2n,bytes(a.id),bytes(b.id),3000,3n,fees.expires);
  assert.equal(pass.state,4);
  const made=await creator('create_pool',3n,pass.ticket,[0n,1n<<32n,0n],fees.expires);
  assert.equal(made.state,2);
  const found=(await govern('pool_by_creation',made.creation)).some;
  assert.deepEqual([found.id,found.phase,found.creator],[bytes(pool),3,bytes(maker)]);
  assert.equal(await ctx.call(baseline,'set_mode',0),true);
  return {registry,creation:made.creation,govern,tokens,fees};
}

// Keep Alice's sparse history small enough to cross-check every item.
// As in continued.mjs, submit one real ingress per owner per round.
async function pressure(ctx,{tokens,fees}) {
  const {pic,canisterId,baseline}=ctx;
  const deposit=async(who,id,side,gross)=>{
    const t=tokens[side], read=desk(ctx,baseline,who);
    const block=await t.approve(who,canisterId,gross);
    const q=intent(id,4,gross,{...fees,zero_for_one:side===0});
    assert.equal(await read('submit',q),0);
    assert.equal((await waitFor(pic,read,q.id)).funding.block.some,block);
    assert.equal(await t.balance(who),0n);
  };
  await deposit(alice,1,0,GROSS);
  await deposit(alice,42,1,GROSS);
  await deposit(bob,1,0,HELD);
  for (const i of [0,1]) await deposit(maker,i+1,i,96000n);
  const owners=Array.from({length:32},(_,i)=>named('history-lp-'+i));
  const lp=desk(ctx,baseline,maker);
  const base={...fees,position:0n,lower:0,upper:0,desired0:0n,desired1:0n,liquidity:[],
    minimum0:0n,minimum1:0n,other:bytes(anonymous),limit:0,order:0n,subaccount:[]};
  for(const [i,owner] of owners.entries()) {
    const id=3n+2n*BigInt(i);
    assert.equal(await lp('liquidity',{...base,id,op:1,lower:-60,upper:60,desired0:3000n,desired1:3000n}),0);
    assert.equal(await lp('liquidity',{...base,id:id+1n,op:6,position:BigInt(i+1),other:bytes(owner)}),0);
  }
  const method=baseline.wire.liquidity, service=Buffer.from(bytes(canisterId)).toString('base64');
  let total=5+2*owners.length;
  for(let id=1n;total<32767;id++) {
    const tickets=[];
    for(let i=0;i<owners.length && total+tickets.length<32767;i++) {
      const args={...base,id,op:5,position:BigInt(i+1),other:bytes(id%2n ? bob : anonymous)};
      tickets.push(await pic.client.submitCall({canisterId,sender:owners[i],method:method.methodName,
        payload:method.encodeRequest([args])}));
    }
    const last=await pic.client.awaitCall(tickets.at(-1));
    for(const [i,t] of tickets.entries()) {
      const r=i===tickets.length-1 ? last : await pic.client.ingressStatus({
        messageId:{effective_principal:{CanisterId:service},message_id:t.messageId},
      }) ?? await pic.client.awaitCall(t);
      assert.equal(method.decodeResponse(new Uint8Array(r.body)),0);
    }
    total+=tickets.length;
    if(id===1n || id%256n===0n || total===32767) console.log('OWNER_PREFIX',total);
  }
  // Hold a different owner's payout at the real boundary. The registry
  // record remains active while the original ledger fee is restored.
  const guest=desk(ctx,baseline,bob), [a]=tokens;
  await a.actor.set_fee(a.fee+1n);
  assert.equal(await guest('submit',intent(2,5,HELD,fees)),0);
  const held=await waitFor(pic,guest,2,s=>s.output.state===7);
  assert.equal(held.settled,false);
  await a.actor.set_fee(a.fee);
  assert.equal((await guest('admission_capacity')).admissions,32768);
}

async function renewal(ctx,image,token,zero_for_one,fault) {
  const read=desk(ctx,image,alice);
  const q=await read('renewal_capacity',zero_for_one);
  assert.deepEqual([q.reason,q.next,q.available,q.ledger],['ready',1n,GROSS,bytes(token.id)]);
  const request={id:1n,zero_for_one,ledger:q.ledger,amount:GROSS,fee0:q.fee0,fee1:q.fee1,
    epoch:q.epoch,expires:await clock(ctx.pic)+180000000000n};
  const block=await token.length();
  if(fault) await token.actor.set_fault(2);
  assert.equal((await read('renew_withdrawal',request)).code,0);
  const status=await settled(ctx.pic,read,zero_for_one,fault ? 3 : 4);
  assert.equal(await token.length(),block+1n);
  assert.equal(await token.balance(alice),GROSS-token.fee);
  return {request,block,status};
}

async function settled(pic,read,zero,state) {
  for(let turn=0;turn<80;turn++) {
    const s=await read('renewal_status',zero,1n);
    if(s.output.state===state) return s;
    await pic.tick(2);
  }
  assert.fail('Renewal did not reach leg state '+state);
}

export async function seed(ctx) {
  const {baseline,pic}=ctx;
  assert.equal(baseline.wire.owner_activity,undefined);
  const f=await setup(ctx);
  await pressure(ctx,f);
  const read=desk(ctx,baseline,alice), admin=desk(ctx,baseline,ctx.sender);
  for(let i=0;i<16;i++) {
    const zero=i<8;
    await f.tokens[zero ? 0 : 1].actor.set_fault(1);
    const q=intent(MAX-15n+BigInt(i),5,GROSS,{...f.fees,zero_for_one:zero});
    assert.equal(await read('submit',q),0);
    assert.equal((await waitFor(pic,read,q.id)).output.state,5);
  }
  const a=await read('admission_capacity');
  assert.deepEqual([a.admissions,a.exit_attempts0,a.exit_attempts1],[32784,0,0]);
  const left=await renewal(ctx,baseline,f.tokens[0],true,false);
  assert.equal(left.status.output.block.some,left.block);
  assert.equal(await admin('set_mode',1),true);
  await pic.tick(6);
  const pause=await admin('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  const h=await admin('operator_health');
  assert.deepEqual([h.admissions,h.pending_operations,h.workflow_pending,h.logical_calls,h.physical_calls],
    [32785,1,0,0,0]);
  const ordinary=await read('operation_page',0n,32);
  assert.equal(ordinary.rows.length,18);
  const held=await desk(ctx,baseline,bob)('operation_page',0n,32);
  assert.equal(held.rows.length,2);
  const balances=await read('balances');
  assert.deepEqual([balances.high,balances.available0,balances.available1],[MAX,0n,GROSS]);
  console.log('OWNER_KEEP',JSON.stringify({admissions:h.admissions,records:String(h.records),
    creation:String(f.creation),leftBlock:String(left.block),heldTransaction:32768}));
  return {...f,left,ordinary,held,balances,records:h.records};
}

function feed(ctx,owner) {
  const {tokens,registry,creation}=ctx.state;
  const read=desk(ctx,ctx.current,owner);
  return {owner,pool:ctx.canisterId,registry,creation,ledgers:tokens.map(t=>t.id),wire:ctx.current.wire,
    query(method,...args) {
      assert.equal(ctx.current.wire[method].mode,'query');
      return read(method,...args);
    }};
}

async function page(f,through=[],limit=32,pending=false) {
  const r=await f.query('owner_activity',through,limit,pending);
  assert.ok(r?.some,'Missing valid owner page');
  return r.some;
}
async function header(f,p,paused=false) {
  const terms=await f.query('pool_terms'), meta=await f.query('metadata');
  assert.deepEqual([p.owner,p.pool,p.registry,p.creation,p.ledger0,p.ledger1],
    [bytes(f.owner),bytes(f.pool),bytes(f.registry),f.creation,...f.ledgers.map(bytes)]);
  assert.deepEqual([p.records,p.mode,p.can_exit,p.paused,p.retired,p.balances,p.pending_funding],
    [meta.records,meta.mode,terms.can_exit,paused,terms.retired,await f.query('balances'),
      (await f.query('admission_capacity')).pending]);
}
const ids=p=>p.rows.map(r=>r.transaction);

async function guards(ctx,f) {
  for (const [cursor,limit] of [[[],0],[[],33],[[],255],[[1n],1],[[1n,1n],1],[[1n,1n,1n,1n],32]]) {
    assert.equal(await f.query('owner_activity',cursor,limit,false),null);
  }
  assert.equal(await feed(ctx,anonymous).query('owner_activity',[],1,false),null);
  const none=await page(f,[0n,0n,0n]);
  assert.deepEqual([none.examined,none.rows,none.next],[0,[],[]]);
  const visitor=feed(ctx,named('history-visitor'));
  const empty=await page(visitor,[MAX,MAX,MAX]);
  await header(visitor,empty);
  assert.deepEqual([empty.balances.high,empty.examined,empty.rows,empty.next],[0n,0,[],[]]);
  const lp=feed(ctx,maker);
  const last=await page(lp,[],32);
  const recent=(await lp.query('operation_page',34n,32)).rows.reverse();
  assert.deepEqual([last.examined,last.next],[32,[34n,0n,0n]]);
  assert.deepEqual(last.rows.map(r=>r.operation),recent);
  assert.deepEqual(ids(last),Array.from({length:32},(_,i)=>69-i));
  const pending=await page(lp,[],32,true);
  assert.deepEqual([pending.examined,pending.rows,pending.next],[32,[],last.next]);
}

async function compare(ctx,f,expectedRight) {
  const {ordinary,left}=ctx.state;
  const all=await page(f);
  await header(f,all);
  const extra=expectedRight ? 2 : 1;
  assert.deepEqual([all.examined,all.next],[18+extra,[]]);
  const ordinaryTx=[...Array.from({length:16},(_,i)=>32784-i),2,1];
  assert.deepEqual(ids(all),[...(expectedRight ? [32786] : []),32785,...ordinaryTx]);
  assert.deepEqual(all.rows.slice(extra).map(r=>r.operation),[...ordinary.rows].reverse());
  for(const [i,s] of (expectedRight ? [expectedRight,left.status] : [left.status]).entries()) {
    const row=all.rows[i].operation;
    assert.deepEqual(row.status,s);
    assert.deepEqual([row.op,row.position,row.order,row.order_state,row.automatic,row.other,row.limit],
      [0,0n,0n,0,false,null,null]);
    assert.ok(row.created>0n);
  }
  // Descending, inclusive bounds in each namespace. MAX and 42 have a
  // large gap after the terminal ordinary attempts. Return actual heads.
  const scan=await page(f,[],extra+16);
  assert.deepEqual([scan.examined,scan.next,scan.rows],[extra+16,[42n,0n,0n],all.rows.slice(0,-2)]);
  const gap=await page(f,[41n,0n,0n],1);
  assert.deepEqual([gap.examined,gap.next,gap.rows],[1,[],all.rows.slice(-1)]);
  const filtered=await page(f,scan.next,1,true);
  assert.deepEqual([filtered.rows,filtered.examined,filtered.next],[[],1,[1n,0n,0n]]);
  const older=await page(f,filtered.next,1,true);
  assert.deepEqual([older.rows,older.examined,older.next],[[],1,[]]);
  if(expectedRight) {
    const first=await page(f,[],1);
    assert.deepEqual([first.examined,first.next,first.rows],[1,[MAX,1n,0n],all.rows.slice(0,1)]);
    const second=await page(f,first.next,1);
    assert.deepEqual([second.next,second.rows],[[MAX,0n,0n],all.rows.slice(1,2)]);
    const same=await page(f,[1n,1n,1n],3);
    assert.deepEqual([same.examined,same.next,ids(same)],[3,[],[32786,32785,1]]);
    assert.deepEqual(same.rows.map(r=>[r.operation.status.id,r.operation.status.route,
      r.operation.status.zero_for_one]),[[1n,7,false],[1n,7,true],[1n,4,true]]);
    assert.deepEqual(ids(await page(f,[0n,1n,0n])),[32785]);
    assert.deepEqual(ids(await page(f,[0n,0n,1n])),[32786]);
  }
  const visible=await page(f,[],32,true);
  assert.equal(visible.examined,all.examined);
  assert.deepEqual(visible.rows,all.rows.filter(r=>!r.operation.status.settled));
  assert.deepEqual(visible.next,[]);
  assert.deepEqual(await page(f,[MAX,MAX,MAX]),all);
  return all;
}

export async function verifyWith(ctx,hook=async()=>{}) {
  const {baseline,current,pic,state}=ctx;
  const {tokens:[a,b],registry,creation,ordinary,held,left,balances,records}=state;
  assert.equal(current.wire.owner_activity.mode,'query');
  const admin=desk(ctx,current,ctx.sender), old=desk(ctx,baseline,alice);
  const read=desk(ctx,current,alice), other=desk(ctx,current,bob);
  for(const image of [baseline,current]) {
    const owner=desk(ctx,image,alice);
    assert.deepEqual(await owner('operation_page',0n,32),ordinary);
    assert.deepEqual(await owner('renewal_status',true,1n),left.status);
    assert.deepEqual(await owner('balances'),balances);
    assert.deepEqual(await desk(ctx,image,bob)('operation_page',0n,32),held);
    assert.equal((await owner('metadata')).records,records);
  }
  assert.deepEqual((await state.govern('pool_by_creation',creation)).some.id,bytes(ctx.canisterId));
  const first=feed(ctx,alice), guest=feed(ctx,bob);
  await guards(ctx,first);
  const before=await compare(ctx,first);
  assert.deepEqual([before.mode,before.can_exit,before.retired],[1,true,false]);
  const cursor=await page(first,[],1,true);
  assert.deepEqual([cursor.rows,cursor.examined,cursor.next],[[],1,[MAX,0n,0n]]);
  const bobPage=await page(guest,[MAX,MAX,MAX]);
  await header(guest,bobPage);
  assert.deepEqual(ids(bobPage),[32768,3]);
  assert.deepEqual(bobPage.rows.map(r=>r.operation),[...held.rows].reverse());
  assert.deepEqual(ids(await page(guest,[],32,true)),[32768]);
  assert.deepEqual(ids(await page(guest,[1n,1n,1n])),[3]);
  assert.equal(bobPage.balances.reserved0,HELD);
  await hook(guest,'held');

  // A new token1 lane opens after the stale continuation was issued.
  // Its first ID now collides with the earlier deposit and paid token0 exit.
  const right=await renewal(ctx,current,b,false,true);
  assert.deepEqual([right.status.output.block,right.status.settled],[null,false]);
  const unknown=await compare(ctx,first,right.status);
  assert.deepEqual([unknown.balances.high,unknown.balances.reserved1],[MAX,GROSS]);
  const cut=await page(first,cursor.next,32);
  assert.deepEqual(cut.rows,before.rows.slice(1));
  assert.ok(cut.records>cursor.records);
  assert.deepEqual(ids(await page(first,[],1,true)),[32786]);
  await hook(first,'unknown');

  // A real block for a different operation is insufficient. Neither the
  // other caller nor the ordinary namespace may recover this reservation.
  const block=right.block;
  assert.equal(await other('reconcile_renewal_at',false,1n,block),false);
  assert.equal(await old('reconcile_at',1n,1,block),false);
  assert.equal(await read('reconcile_renewal_at',true,1n,block),false);
  assert.equal(await read('reconcile_renewal_at',false,1n,ordinary.rows[1].status.funding.block.some),false);
  assert.equal(await read('verify_renewal_receipt',false,1n,block),true);
  assert.deepEqual(await page(first),unknown);
  assert.equal(await old('reconcile_renewal_at',false,1n,block),true);
  const paid=await settled(pic,read,false,4);
  assert.equal(paid.output.block.some,block);
  assert.equal(await read('reconcile_renewal_at',false,1n,block),false);
  assert.equal((await read('renew_withdrawal',right.request)).code,0);
  const closed=await compare(ctx,first,paid);
  assert.ok(closed.records>unknown.records);
  assert.deepEqual(closed.rows.slice(1),unknown.rows.slice(1));
  assert.equal(closed.balances.reserved1,0n);
  assert.equal(await b.length(),block+1n);
  await hook(first,'settled');

  const bobBlock=await a.length();
  assert.equal(await other('resume',2n),true);
  const released=await waitFor(pic,other,2n);
  assert.equal(released.output.block.some,bobBlock);
  assert.equal(await other('resume',2n),false);
  assert.deepEqual(ids(await page(guest,[],32,true)),[]);
  assert.equal(await a.length(),bobBlock+1n);
  assert.equal(await a.balance(bob),HELD-a.fee);
  for(const t of [a,b]) {
    assert.equal(await t.balance(alice),GROSS-t.fee);
    assert.equal(await t.balance(ctx.canisterId),96000n);
  }
  assert.deepEqual(await old('operation_page',0n,32),ordinary);
  const health=await admin('operator_health');
  assert.deepEqual([health.admissions,health.pending_operations],[32786,0]);
  console.log('OWNER_COLLISIONS',JSON.stringify({registry:registry.toText(),creation:String(creation),
    transactions:[32786,32785,1],blocks:[String(block),String(left.block)],held:String(bobBlock)}));
  return 'Verified 32,786 admissions, three owner request IDs of 1, empty filtered pages, caller isolation, a retained fee hold and one lost payment reconciled once.';
}

export async function verify(ctx) {
  return verifyWith(ctx);
}
