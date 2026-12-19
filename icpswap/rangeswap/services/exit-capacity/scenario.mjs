import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {idlFactory,init} from '../../peers/ledger/idl.mjs';
import {alice,bob,named,install,deadline,waitFor,intent} from '../../test/rehearse.mjs';
import {capacityExit} from './client.mjs';
export {args} from '../../test/chunked.mjs';

const account=owner=>({owner,subaccount:[]});
async function token(ctx,fee) {
  const wasm=await readFile(new URL('../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  const id=await install(ctx,wasm,IDL.encode(init({IDL}),[fee]));
  const actor=owner=>{
    const a=ctx.pic.createActor(idlFactory,id);
    a.setPrincipal(owner);
    return a;
  };
  const admin=actor(ctx.sender);
  const balance=owner=>admin.icrc1_balance_of(account(owner));
  const length=async()=> (await admin.icrc3_get_blocks([{start:0n,length:100n}])).log_length;
  return {id,fee,actor,admin,balance,length};
}

export async function withPool(ctx,run) {
  const {pic,sender,canisterId:pool,baseline:{wire}}=ctx;
  const as=owner=>async(method,...args)=>{
    const m=wire[method],request={sender:owner,canisterId:pool,method:m.methodName,arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode==='query'?pic.queryCall(request):pic.updateCall(request)));
  };
  const [left,right]=[await token(ctx,2n),await token(ctx,3n)]
    .sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const registry=named('exit-registry'),govern=as(sender),factory=as(registry);
  assert.equal(await govern('authorize_registry',registry.toUint8Array()),true);
  assert.equal(await factory('activate_pool',1n,alice.toUint8Array(),left.id.toUint8Array(),
    right.id.toUint8Array(),left.fee,right.fee,3000,60,[0n,1n<<32n,0n]),true);
  assert.equal(await govern('set_mode',0),true);
  assert.equal(await left.balance(pool),0n);
  const expires=await deadline(pic);
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const req=(id,gross)=>({id,gross,expires});
  const terms={fee0:left.fee,fee1:right.fee,expires};
  const offline={canisterId:right.id,sender};
  await pic.stopCanister(offline);
  try {
    function wallet(owner) {
      const desk=as(owner);
      const flow=capacityExit({owner,pool,registry,creation:1n,input:left.id,wire,call:desk,now,
        ledger(id) {
          assert.equal(id.toText(),left.id.toText());
          return left.actor(owner);
        }});
      assert.equal(flow.kind,wire.admission_capacity?'capacity':'legacy');
      async function balances(free,held) {
        const b=await desk('balances');
        assert.deepEqual([b.available0,b.reserved0,b.available1,b.reserved1],[free,held,0n,0n]);
      }
      async function withdraw(id,gross,fault=0,expected=4) {
        const plan=await flow.review(req(id,gross));
        assert.equal(plan.action,'withdraw');
        if(fault) await left.admin.set_fault(fault);
        assert.equal((await flow.confirm(plan)).code,0);
        await assert.rejects(flow.confirm(plan),/Stale/);
        await waitFor(pic,desk,id,r=>r.output.state===expected);
        return plan;
      }
      return {desk,flow,balances,withdraw};
    }
    await run({pic,pool,wallet,terms,req,left,right,factory,wire});
  } finally { await pic.startCanister(offline); }
}

export async function seed(ctx) {
  await withPool(ctx,async({pic,pool,wallet,terms,req,left,factory,wire})=>{
    async function prepare(owner) {
      const {desk,flow,balances,withdraw}=wallet(owner);
      const {expires}=terms;
      // Fund only the owner. The pool must finish without minting any surplus.
      await left.admin.mint(account(owner),1000n+2n*left.fee);
      const approved=await left.actor(owner).icrc2_approve({spender:account(pool),amount:1000n+left.fee,
        expected_allowance:[0n],expires_at:[expires],fee:[left.fee],from_subaccount:[],memo:[],created_at_time:[]});
      assert.equal(approved.Err,undefined);
      assert.equal(await desk('submit',intent(1,4,1000,terms)),0);
      assert.equal((await waitFor(pic,desk,1n)).decision,5);
      assert.equal(await left.balance(owner),0n);
      const block=await left.length();
      await withdraw(2n,100n,2,3);
      await balances(900n,100n);
      assert.equal(await left.balance(owner),100n-left.fee);
      assert.equal((await flow.lookup(2n)).entry.legs[0].state,'unknown');
      async function reconcile() {
        const previous=await left.balance(owner);
        assert.equal(await desk('reconcile_at',2n,1,block),true);
        await waitFor(pic,desk,2n);
        const leg=(await flow.lookup(2n)).entry.legs[0];
        assert.deepEqual([leg.block,leg.confirmedNet],[block,100n-left.fee]);
        assert.equal(await left.balance(owner),previous);
      }
      return {desk,flow,balances,withdraw,reconcile};
    }

    const a=await prepare(alice),b=await prepare(bob);
    assert.equal(await factory('retire_pool',1n),true);
    const capacity=async who=>who.desk('admission_capacity');
    const room=wire.admission_capacity && await capacity(a);
    const tiny=room?.max_ordinary===5;
    if(tiny) assert.deepEqual([room.extended,room.ordinary_remaining,room.exit_only],[true,1,false]);
    else if(room) assert.equal(room.extended,false);
    const partial=await a.withdraw(3n,100n);
    if(room) assert.deepEqual([partial.extended,partial.terminal],[tiny,false]);
    await a.balances(800n,100n);
    if(tiny) {
      assert.equal((await capacity(a)).exit_only,true);
      await assert.rejects(a.flow.review(req(4n,799n)),/full available/);
      await assert.rejects(a.flow.review(req(4n,900n)),/Only available/);
    }

    // Changing the selected ledger fee invalidates the signed preview. Refresh
    // uses no withdrawal right. The other ledger remains stopped throughout.
    const stale=await a.flow.review(req(4n,800n));
    const fee=left.fee+1n;
    await left.admin.set_fee(fee);
    await assert.rejects(a.flow.confirm(stale),/details changed/);
    const refresh=await a.flow.review(req(4n,800n));
    assert.deepEqual([refresh.action,refresh.fee,refresh.net],['refreshAssetFee',fee,null]);
    assert.equal((await a.flow.confirm(refresh)).accepted,true);
    await a.balances(800n,100n);
    const full=await a.withdraw(4n,800n);
    assert.deepEqual([full.gross,full.reserved,full.net],[800n,100n,800n-fee]);
    assert.equal((await a.flow.lookup(4n)).entry.legs[0].confirmedNet,800n-fee);
    await a.balances(0n,100n);
    if(tiny) {
      assert.deepEqual([full.terminal,full.attempts,(await capacity(a)).exit_attempts0],[true,8,7]);
      // Seven separate owner confirmations, each definitively refused by the ledger.
      for(let id=3n;id<10n;id++) {
        const refused=await b.withdraw(id,900n,1,5);
        assert.deepEqual([refused.terminal,refused.attempts],[true,11-Number(id)]);
        await b.balances(900n,100n);
      }
      await assert.rejects(b.flow.review(req(10n,900n)),/Last attempt/);
      assert.equal(await b.desk('submit',intent(10,5,900,{...terms,fee0:fee})),4);
      assert.equal((await b.desk('balances')).high,9n);
      assert.equal((await capacity(b)).exit_attempts0,1);
    }
    await b.reconcile();
    await b.balances(900n,0n);
    const last=await b.withdraw(tiny?10n:3n,900n);
    if(tiny) assert.deepEqual([last.lastAttempt,(await capacity(b)).exit_attempts0],[true,0]);
    await b.balances(0n,0n);
    await a.reconcile();
    await a.balances(0n,0n);
    assert.equal(await left.balance(alice),1000n-2n*left.fee-fee);
    assert.equal(await left.balance(bob),1000n-left.fee-fee);
    assert.equal(await left.balance(pool),0n);
    console.log('Exit check passed',tiny?'protected':a.flow.kind,'old fee',left.fee,'new fee',fee,
      'alice',await left.balance(alice),'bob',await left.balance(bob),'pool',await left.balance(pool));
  });
}
