// Same-image V2 KEEP on a disposable PocketIC registry. Every row enters
// through the public Wire service and each transfer reaches the fixture ledger.
// No synthetic state, injected indexes, fixture registry or shortened limits.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client,seed as wallet} from './wallet.mjs';
export {args} from './wallet.mjs';

const MAX = 2n**64n-1n;
const MEMBERS = 1024, WIDTH = 32, LIMIT = 32768;
const name = i => Principal.selfAuthenticating(new TextEncoder().encode('growth/owner/'+i));
const user = (ctx, image, who) => client(ctx.pic,ctx.canisterId,image.wire,who);
const logLength = async bank => (await bank.admin.icrc3_get_blocks([])).log_length;

async function usage({pic,sender,canisterId}) {
  const request = IDL.Record({canister_id:IDL.Principal});
  const memory = IDL.Record({wasm_memory_size:IDL.Nat, stable_memory_size:IDL.Nat});
  const response = IDL.Record({cycles:IDL.Nat,memory_metrics:memory,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))});
  const data = await pic.updateCall({canisterId:Principal.managementCanister(),sender,
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg:IDL.encode([request],[{canister_id:canisterId}])});
  const [{cycles,memory_metrics:m,module_hash:[hash]}] = IDL.decode([response],data);
  return {cycles,heap:m.wasm_memory_size,stable:m.stable_memory_size,
    wasm:Buffer.from(hash).toString('hex')};
}

function report(step,data) {
  console.log('REGISTRY_SCALE '+JSON.stringify({step,...data},(_,v)=>typeof v==='bigint'?String(v):v));
}

// One request per principal per wave. Cross-owner execution order is free.
// Poll completed ingress messages before asking the replica for another tick.
async function batch(ctx,image,group,method,terms,verify) {
  const {pic,canisterId} = ctx, m = image.wire[method];
  assert.equal(m.mode,'update');
  const effective = {CanisterId: Buffer.from(bytes(canisterId)).toString('base64')};
  for (let first=0; first<group.length; first+=WIDTH) {
    const slice = group.slice(first,first+WIDTH), ingress = [];
    for (const owner of slice) {
      const payload = m.encodeRequest(terms(owner));
      ingress.push(await pic.client.submitCall({canisterId,sender:owner.who,method:m.methodName,payload}));
    }
    const last = await pic.client.awaitCall(ingress.at(-1));
    for (const [i,t] of ingress.entries()) {
      const result = i+1===ingress.length ? last : await pic.client.ingressStatus({
        messageId:{effective_principal:effective,message_id:t.messageId},
      }) ?? await pic.client.awaitCall(t);
      const receipt = m.decodeResponse(new Uint8Array(result.body)), owner = slice[i];
      assert.equal(receipt.code,0,method+' for '+owner.who.toText());
      assert.equal(receipt.id,owner.id);
      verify(owner,receipt);
    }
  }
}

async function grant(ctx,image,owners,{x,y,expires}) {
  await batch(ctx,image,owners,'issue',o=>[++o.id,x,y,500,3n,expires],(o,r)=>{
    assert.equal(r.state,4);
    assert.equal(o.ticket,undefined);
    o.ticket = r.ticket;
  });
}
async function giveBack(ctx,image,owners,{expires}) {
  await batch(ctx,image,owners,'return_code',o=>[++o.id,o.ticket,expires],(o,r)=>{
    assert.deepEqual([r.state,r.link,r.amount],[2,o.ticket,3n]);
    delete o.ticket;
  });
}

async function holdings(ctx,image,{gov,owners},settled) {
  const m = image.wire.balances;
  const raw = await ctx.pic.queryCall({canisterId:ctx.canisterId,sender:gov,
    method:m.methodName,arg:m.encodeRequest([])});
  const wallets = m.decodeResponse(raw);
  assert.equal(wallets.length,MEMBERS);
  const expected = new Map(owners.map(o=>[o.who.toText(),o]));
  for (const {owner,high,free} of wallets) {
    const key = Principal.fromUint8Array(owner).toText(), saved = expected.get(key);
    assert.ok(saved && expected.delete(key));
    assert.deepEqual([high,free],[saved.id,settled?0n:saved.gross-3n]);
  }
  assert.equal(expected.size,0);
  assert.deepEqual(await user(ctx,image,owners[0].who)('balances'),[]);
  return {bytes:raw.byteLength,sha256:createHash('sha256').update(raw).digest('hex')};
}

async function history(ctx,image,{gov,owners},settled) {
  const govern = user(ctx,image,gov);
  const needed = new Map(owners.filter(o=>o.ticket!==undefined).map(o=>[o.ticket,o.who.toText()]));
  const hash = createHash('sha256');
  let after = 0n, rows = 0, pages = 0;
  const m = image.wire.passcodes;
  for (;;) {
    const raw = await ctx.pic.queryCall({canisterId:ctx.canisterId,sender:gov,
      method:m.methodName,arg:m.encodeRequest([bytes(Principal.anonymous()),after,255])});
    const page = m.decodeResponse(raw);
    assert.ok(page.length <= 32);
    if (!page.length) break;
    hash.update(raw);
    pages++;
    for (const {owner,receipt:r} of page) {
      assert.ok(r.ticket > after);
      after = r.ticket;
      assert.deepEqual([r.kind,r.amount],[4,3n]);
      if (r.state === 4) {
        assert.equal(needed.get(r.ticket),Principal.fromUint8Array(owner).toText());
        assert.ok(needed.delete(r.ticket));
      } else {
        assert.equal(r.state,7);
      }
      assert.ok(++rows <= 16382);
    }
  }
  assert.equal(needed.size,0);
  assert.equal(rows,16382);
  assert.equal(pages,512);
  assert.deepEqual(await govern('passcodes',bytes(Principal.anonymous()),MAX,32),[]);
  const high = user(ctx,image,owners[0].who);
  const ids = await high('operations',0n,255);
  assert.equal(ids.length,32);
  const more = await high('operations',ids.at(-1),255);
  assert.equal(more.at(-1),owners[0].id);
  assert.deepEqual([...ids,...more],
    Array.from({length:settled?39:34},(_,i)=>MAX-38n+BigInt(i)));
  assert.deepEqual(await high('operations',MAX,255),[]);
  return {pages,rows,sha256:hash.digest('hex')};
}

export async function seed(ctx) {
  const {pic,canisterId,sender,baseline} = ctx;
  const {alice,bob,gov,govern,bank,x,y} = await wallet(ctx);
  assert.equal(bank.hash,'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b');
  const expires = (BigInt(Math.floor(await pic.getTime())) + 3540000n)*1000000n;
  const owners = Array.from({length:MEMBERS},(_,i)=>({
    who:i===1022?alice:i===1023?bob:name(i),
    id:i===0?MAX-39n:i===1022?5n:i===1023?1n:2n**50n,
    gross:i===1023?16n:8n,
  }));
  const state = {owners,bank,gov,x,y,expires};
  const participant = user(ctx,baseline,owners[1].who);
  const capacity = () => participant('growth_capacity');
  const initial = await capacity();
  assert.deepEqual([initial.ordinary_limit,initial.owner_limit,initial.rights_limit,initial.exit_limit],
    [LIMIT,MEMBERS,MEMBERS,4]);
  const start = performance.now(), before = await usage(ctx);
  assert.equal(before.wasm,baseline.wasmSha256);
  const extra = name(MEMBERS);
  for (const who of [...owners.map(o=>o.who),extra]) {
    await bank.mint(who,12n);
    await bank.approve(who,10n);
  }
  await batch(ctx,baseline,owners,'move_funds',o=>[++o.id,2,8n,2n,expires],(_,r)=>{
    assert.equal(r.state,2);
    assert.ok(r.block.some>0n);
  });
  const denied = user(ctx,baseline,extra);
  assert.equal((await denied('move_funds',1n,2,8n,2n,expires)).code,6);
  assert.equal(await bank.balance(extra),10n);
  assert.equal((await denied('wallet')).high,0n);
  assert.equal((await denied('growth_capacity')).ordinary_remaining,0);
  const funded = await capacity();
  assert.deepEqual([funded.owners,funded.rights,funded.records],[MEMBERS,0,initial.records+2048n]);
  const afterFunding = await usage(ctx);
  report('funded',{seconds:(performance.now()-start)/1000,records:funded.records,
    admissions:(await govern('metadata')).admissions,...afterFunding,registryCycles:before.cycles-afterFunding.cycles});

  // Six initial requests in wallet(), 1,024 actual pulls and 15,325
  // issue/return pairs leave 1,088 requests before ordinary saturation.
  const waveStart = performance.now();
  let total = 0;
  for (let i=0; i<15; i++) {
    const wave = owners.slice(0,i===14?989:MEMBERS);
    await grant(ctx,baseline,wave,state);
    await giveBack(ctx,baseline,wave,state);
    total += wave.length;
    const c = await capacity();
    assert.deepEqual([c.rights,c.records],[0,funded.records+2n*BigInt(total)]);
    report('pairs',{wave:i+1,pairs:total,seconds:(performance.now()-waveStart)/1000,records:c.records});
  }
  assert.equal(total,15325);
  await grant(ctx,baseline,owners,state);
  const atRights = await capacity();
  assert.deepEqual([atRights.rights,atRights.ordinary_remaining],[MEMBERS,64]);
  const otherTerms = ['issue',owners[1].id+1n,x,y,10000,3n,expires];
  assert.equal((await participant(...otherTerms)).code,6);
  assert.deepEqual(await capacity(),atRights);
  await giveBack(ctx,baseline,owners.slice(0,32),state);
  await grant(ctx,baseline,owners.slice(0,32),state);
  const full = await capacity();
  assert.deepEqual([full.owners,full.rights,full.ordinary_remaining],[MEMBERS,MEMBERS,0]);
  assert.equal(full.records,funded.records+BigInt(LIMIT-1030));
  assert.equal(owners[0].id,MAX-5n);
  assert.equal((await participant('issue',owners[1].id+1n,x,y,10000,3n,expires)).code,6);
  assert.equal((await participant('move_funds',owners[1].id+1n,3,5n,2n,expires)).code,6);
  assert.deepEqual(await capacity(),full);
  assert.equal((await govern('metadata')).admissions,LIMIT);
  assert.deepEqual({...((await govern('revenue')).some)},
    {free:5128n,refundable:3072n,earned:0n,paid:0n,pending:false,revision:LIMIT});
  assert.equal(await bank.balance(canisterId),8200n);
  const atLimit = await usage(ctx);
  const list = await holdings(ctx,baseline,state,false);
  const codes = await history(ctx,baseline,state,false);
  const ledger = await logLength(bank);
  report('saturated',{seconds:(performance.now()-waveStart)/1000,records:full.records,...atLimit,
    registryCycles:afterFunding.cycles-atLimit.cycles,ledger,list,codes});
  const paused = await user(ctx,baseline,sender)('set_dispatch_paused',true);
  assert.deepEqual([paused.paused,paused.pending_call_callbacks,paused.pending_timer_callbacks],[true,0n,0]);
  return {...state,full,list,codes,ledger};
}

export async function verify(ctx) {
  assert.equal(ctx.current.wasmSha256,ctx.baseline.wasmSha256);
  return settle(ctx);
}

export async function settle(ctx, inspectPending) {
  const {current,canisterId,state} = ctx;
  const {bank,gov,owners,full,list,codes,expires,ledger} = state;
  const govern = user(ctx,current,gov);
  const high = user(ctx,current,owners[0].who);
  const capacity = () => high('growth_capacity');
  assert.deepEqual(await capacity(),full);
  assert.deepEqual(await holdings(ctx,current,state,false),list);
  assert.deepEqual(await history(ctx,current,state,false),codes);
  assert.equal(await logLength(bank),ledger);
  const before = await usage(ctx), start = performance.now();

  // Release all escrow after KEEP, preserving each owner's payment ticket.
  await giveBack(ctx,current,owners,state);
  assert.equal((await capacity()).rights,0);
  assert.equal((await govern('revenue')).some.free,8200n);
  assert.equal(owners[0].id,MAX-4n);
  const draw = id => ['move_funds',id,3,8n,2n,expires];
  for (let i=0; i<3; i++) {
    await bank.admin.set_fault(1);
    const cmd = draw(++owners[0].id);
    const result = await high(...cmd);
    assert.deepEqual([result.code,result.state],[0,3]);
    assert.deepEqual(await high(...cmd),result);
    assert.equal((await high('wallet')).available,8n);
    assert.equal((await capacity()).exit_attempts,3-i);
    assert.equal(await logLength(bank),ledger);
  }
  assert.equal((await high('move_funds',MAX,3,7n,2n,expires)).code,6);
  assert.equal((await capacity()).exit_attempts,1);
  await bank.admin.set_fault(2);
  assert.equal(++owners[0].id,MAX);
  const unknown = await high(...draw(MAX));
  assert.deepEqual([unknown.code,unknown.state],[0,1]);
  assert.deepEqual(await high(...draw(MAX)),unknown);
  assert.equal((await high('wallet')).available,0n);
  assert.equal((await capacity()).exit_attempts,0);
  assert.equal((await govern('revenue')).some.pending,true);
  assert.equal(await logLength(bank),ledger+1n);
  if (inspectPending) await inspectPending(unknown);
  assert.equal(await high('reconcile_at',MAX,0n),false);
  assert.equal(await high('reconcile_at',MAX,ledger),true);
  assert.equal(await high('reconcile_at',MAX,ledger),false);
  assert.equal((await high(...draw(MAX))).block.some,ledger);
  assert.equal(await logLength(bank),ledger+1n);
  const blocks = new Set([ledger]);
  await batch(ctx,current,owners.slice(1),'move_funds',o=>[++o.id,3,o.gross,2n,expires],(_,r)=>{
    assert.equal(r.state,2);
    assert.ok(r.block.some>ledger && !blocks.has(r.block.some));
    blocks.add(r.block.some);
  });
  assert.equal(blocks.size,MEMBERS);
  assert.equal(await logLength(bank),ledger+BigInt(MEMBERS));
  const settled = await capacity();
  assert.deepEqual([settled.rights,settled.ordinary_remaining,settled.owners],[0,0,MEMBERS]);
  assert.equal(settled.records,full.records+3078n);
  assert.equal((await govern('metadata')).admissions,34819);
  assert.deepEqual({...((await govern('revenue')).some)},
    {free:0n,refundable:0n,earned:0n,paid:0n,pending:false,revision:34819});
  assert.equal(await bank.balance(canisterId),0n);
  const end = await usage(ctx);
  const finalWallets = await holdings(ctx,current,state,true);
  const finalHistory = await history(ctx,current,state,true);
  let paid = 0n;
  for (const [i,o] of owners.entries()) {
    // Alice received six atoms in wallet() before the load began.
    const delta = (await bank.balance(o.who)) - (i===1022?6n:0n);
    assert.equal(delta,o.gross-2n);
    paid += delta;
  }
  assert.equal(paid,6152n);
  report('settled',{seconds:(performance.now()-start)/1000,records:settled.records,
    admissions:34819,exits:blocks.size,paid,registryCycles:before.cycles-end.cycles,...end,finalWallets,finalHistory});
  return 'Retained 32,768 ordinary admissions, 1,024 funded owners and 1,024 simultaneous rights. Returned all rights and paid all owners exactly once after KEEP. Reconciled the final u64 request after three refusals and a lost reply. Final admissions 34,819 and physical balance zero.';
}
