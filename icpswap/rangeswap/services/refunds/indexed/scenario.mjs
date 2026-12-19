// Fresh local unseeded ledger and pool canisters only.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,named,intent,waitFor} from '../../../test/rehearse.mjs';
import {withPool} from '../../exit-capacity/scenario.mjs';
import {bytes,text,staging} from '../inventory.mjs';
import {inspectOwner} from './inventory.mjs';
import {indexedRefund} from './client.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  const {sender,baseline}=ctx;
  await withPool(ctx,async({pic,pool,wallet,terms,left,right,factory,wire})=>{
    const location=fileURLToPath(new URL('./target/',import.meta.url));
    await mkdir(location,{recursive:true});
    const base=await mkdtemp(join(location,'installed-'));
    const networkId=await pic.getCanisterSubnetId(pool);
    const network=createHash('sha256').update(new Uint8Array(await pic.getPubKey(networkId))).digest('hex');
    const wasm=baseline.wasmSha256,account=owner=>({owner,subaccount:[]});
    const lp=named('indexed-retained-lp'),admin=wallet(sender).desk;
    const bank=[left,right],ledgers=bank.map(b=>text(b.id)),expires=terms.expires;
    const identity={network,wasm,pool:text(pool),registry:text(named('exit-registry')),creation:1n,ledgers,
      creator:text(alice),controller:text(sender),controllers:[text(sender)],tier:3000,spacing:60};
    const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
    const controller={network,wasm,principal:text(sender),canisterId:text(pool),
      async status() {
        const arg=IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:pool}]);
        const reply=await pic.updateCall({sender,targetSubnetId:networkId,
          canisterId:Principal.managementCanister(),method:'canister_status',arg});
        const [s]=IDL.decode([IDL.Record({version:IDL.Nat64,module_hash:IDL.Opt(IDL.Vec(IDL.Nat8)),
          settings:IDL.Record({controllers:IDL.Vec(IDL.Principal)}),
          status:IDL.Variant({running:IDL.Null,stopping:IDL.Null,stopped:IDL.Null})})],reply);
        return {pool:text(pool),version:s.version,running:'running' in s.status,
          wasm:Buffer.from(s.module_hash[0]).toString('hex'),controllers:s.settings.controllers.map(text)};
      },
      async query(method,...args) {
        assert.equal(wire[method].mode,'query');
        return {pool:text(pool),value:await admin(method,...args)};
      }};
    async function scan(owner) {
      await pic.tick(8);
      const h=await admin('operator_health');
      return inspectOwner({...identity,version:h.version,revision:h.records},controller,owner,{maxPages:3});
    }
    const a=wallet(alice),b=wallet(bob),p=wallet(lp);
    async function deposit(owner,id,i,gross) {
      const t=bank[i],{desk}=wallet(owner);
      await t.admin.mint(account(owner),gross+2n*t.fee);
      const grant=await t.actor(owner).icrc2_approve({spender:account(pool),amount:gross+t.fee,fee:[t.fee],
        expected_allowance:[0n],expires_at:[expires],from_subaccount:[],memo:[],created_at_time:[]});
      assert.equal(grant.Err,undefined);
      assert.equal(await desk('submit',intent(id,4,gross,{...terms,zero_for_one:i===0})),0);
      assert.equal((await waitFor(pic,desk,id)).funding.state,4);
      assert.equal(await t.balance(owner),0n);
    }
    function ownerClient(owner,hook={}) {
      const {desk}=wallet(owner);
      const actor={network,wasm,wire,principal:owner,canisterId:pool,
        async call(name,...args) {
          if(wire[name].mode==='update') {
            assert.ok(['withdraw_guarded','verify_receipt','reconcile_at'].includes(name));
            if(name==='withdraw_guarded') {
              hook.sends=(hook.sends??0)+1;
              hook.latest=structuredClone(args[0]);
              if(hook.before) await hook.before();
            }
          }
          const result=await desk(name,...args);
          if(hook.lost && name==='withdraw_guarded') throw Error('Lost admission reply');
          if(hook.bad && name==='operation') result.expires++;
          return result;
        }};
      const runner=indexedRefund({identity,owner,actor,now,directory:join(base,text(owner)),
        ledger:id=>bank[ledgers.indexOf(text(id))].actor(owner)});
      return {...runner,actor};
    }

    const offline={canisterId:right.id,sender};
    await pic.startCanister(offline);
    assert.deepEqual(await Promise.all(bank.map(t=>t.balance(pool))),[0n,0n]);
    await deposit(alice,1n,0,1000n);
    await deposit(bob,1n,0,300n);
    await deposit(bob,2n,1,420n);
    // Staged gross is exactly twice the fee, so the resulting credit is dust.
    await right.admin.mint(account(alice),3n*right.fee);
    const tx=await right.actor(alice).icrc1_transfer({to:{owner:pool,subaccount:[staging(alice)]},
      amount:2n*right.fee,fee:[right.fee],from_subaccount:[],memo:[],created_at_time:[]});
    assert.equal(tx.Err,undefined);
    assert.equal(await a.desk('submit',intent(2,3,2n*right.fee,{...terms,zero_for_one:false})),0);
    await waitFor(pic,a.desk,2n);
    await pic.stopCanister(offline);
    // Force the indexed position projection past the old 64-position limit.
    await deposit(lp,1n,0,81n*3000n);
    for(let id=2n;id<=82n;id++) {
      const op={...terms,id,op:1,position:0n,lower:60,upper:180,desired0:3000n,
        desired1:0n,minimum0:0n,minimum1:0n,liquidity:[],limit:0,order:0n,
        other:bytes(Principal.anonymous()),subaccount:[]};
      assert.equal(await p.desk('liquidity',op),0);
    }
    assert.equal(await factory('retire_pool',1n),true);
    await assert.rejects(a.desk('retirement_inventory',1n,0n,0n,16),/controller required/);
    const lpSlip=await scan(lp);
    assert.equal(lpSlip.positions,81);
    await assert.rejects(ownerClient(lp).preview(lpSlip,expires),/held/);
    const first=await scan(alice);
    assert.deepEqual([first.high,first.available,first.dust,first.held],[2n,[1000n,right.fee],[0n,right.fee],false]);
    const hooks={},job=ownerClient(alice,hooks);
    const plan=await job.preview(first,expires);
    assert.deepEqual([plan.method,plan.ledger,plan.destination,plan.net,plan.request.id],
      ['withdraw_guarded',ledgers[0],text(alice),1000n-left.fee,3n]);
    for(const override of [{creation:2n},{pool:text(named('replacement'))},{owner:text(bob)},
        {ledgers:[...ledgers].reverse()},{network:'0'.repeat(64)},{complete:false}]) {
      await assert.rejects(job.preview({...first,...override},expires));
    }
    assert.equal(await job.authorize(first,expires,()=>1),null);
    assert.equal(await job.authorize(first,expires,()=>false),null);
    for(const alter of [r=>r.request.attempts--,r=>r.request.ledger.fill(0),r=>r.destination=text(bob)]) {
      await assert.rejects(job.authorize(first,expires,r=>{alter(r);return true;}),/consent changed/);
    }
    await assert.rejects(job.authorize(first,expires,async()=>{
      await b.withdraw(3n,10n);
      return true;
    }),/Stale inventory/);
    assert.equal(hooks.sends,undefined);
    assert.equal((await job.history()).events.length,0);

    const refreshed=await scan(alice);
    hooks.before=async()=>{
      assert.equal(await admin('set_mode',2),true);
      assert.equal(await admin('set_mode',1),true);
    };
    const stale=await job.authorize(refreshed,expires,()=>true);
    assert.deepEqual([stale.state,stale.admission.reason],['declined','stale_exit_terms']);
    assert.equal((await a.desk('balances')).high,2n);
    hooks.before=null;
    hooks.lost=true;
    const current=await scan(alice);
    const prior=await left.length();
    await left.admin.set_fault(2);
    await assert.rejects(job.authorize(current,expires,()=>true),/Lost admission reply/);
    await waitFor(pic,a.desk,3n,r=>r.output.state===3);
    const after=await scan(alice);
    assert.deepEqual([after.held,after.reserved,after.unsettled],[true,[1000n,0n],1]);
    const restored=ownerClient(alice);
    await assert.rejects(restored.preview(after,expires),/held/);
    await assert.rejects(restored.authorize(current,expires,()=>true),/Reconcile/);
    assert.equal((await restored.recover(0)).state,'unknown');
    await assert.rejects(ownerClient(alice,{bad:true}).recover(0),/Conflicting withdrawal/);
    assert.equal((await restored.recover(0,0n)).state,'unknown');
    assert.equal((await a.desk('withdraw_guarded',hooks.latest)).code,0);
    assert.equal((await a.desk('withdraw_guarded',{...hooks.latest,expires:expires-1n})).code,2);
    assert.ok(['pending','paid'].includes((await restored.recover(0,prior)).state));
    await waitFor(pic,a.desk,3n);
    assert.equal((await restored.recover(0)).state,'paid');
    assert.equal((await ownerClient(alice).recover(0,prior)).state,'paid');
    assert.equal(await left.length(),prior+1n);
    assert.equal(await left.balance(alice),1000n-left.fee);
    const finished=await scan(alice);
    assert.deepEqual([finished.available,finished.dust,finished.held],[[0n,right.fee],[0n,right.fee],false]);
    assert.equal(await restored.authorize(finished,expires,()=>assert.fail('Dust cannot be signed')),null);
    assert.equal(hooks.sends,2);

    await pic.startCanister(offline);
    const bb=ownerClient(bob);
    await left.admin.set_fault(1);
    const attempt=await bb.authorize(await scan(bob),expires,()=>true);
    await waitFor(pic,b.desk,attempt.request.id);
    assert.equal((await bb.recover(0)).state,'refused');
    for(const asset of [0,1]) {
      const admitted=await bb.authorize(await scan(bob),expires,r=>r.asset===asset);
      assert.equal(admitted.state,'pending');
      await waitFor(pic,b.desk,admitted.request.id);
      assert.equal((await bb.recover(asset)).state,'paid');
    }
    assert.deepEqual((await scan(bob)).available,[0n,0n]);
    assert.equal(await left.balance(bob),300n-2n*left.fee);
    assert.equal(await right.balance(bob),420n-right.fee);
    assert.equal(await right.balance(pool),right.fee);
    await pic.stopCanister(offline);
    console.log('Indexed owner retirement passed',first.pages.inventory,'inventory pages, 81 positions,',
      'stale rejection, ambiguous 1000 gross recovered once, dust',right.fee,'retry and both assets paid');
  });
}
