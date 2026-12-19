// Installed local inventory controls. Fault cases alter decoded replies in
// memory only. Business mode and dispatch changes use the real local pool.
import assert from 'node:assert/strict';
import {releases,V5} from './images.mjs';
import {fixture} from './fixture.mjs';
import {observe} from './observe.mjs';
import {client} from '../registry/test/wallet.mjs';
export {args} from './fixture.mjs';

function changed(wire,name,project) {
  const method=wire[name];
  return {...wire,[name]:{...method,decodeResponse:raw=>project(method.decodeResponse(raw))}};
}

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,V5);
  const {pic}=ctx;
  const images=await releases();
  const {source:{wire}}=images;
  const {targets,gov}=await fixture(ctx,images);
  for(const {id:pool,owners,ledgers,mode,creation,hold} of targets) {
    const snapshot=(opts={})=>observe({pic,wire,pool,gov,owners,ledgers,...opts});
    const admin=client(pic,pool,wire,gov);
    const before=await snapshot();
    assert.deepEqual(before,JSON.parse(JSON.stringify(before)));
    assert.equal(before.business.terms.creation,String(creation));
    assert.equal(before.business.receipts.open.length,hold?1:0);
    assert.equal(before.access.length,3);
    assert.ok(before.access.every(r=>r.can_exit && r.can_deposit===(mode===0)));
    assert.equal(before.mode,mode);
    assert.equal(before.paused,false);
    assert.equal(before.canRestore,true);
    if(hold) {
      const bad=(name,project,reason)=>assert.rejects(snapshot({wire:changed(wire,name,project)}),reason);
      await assert.rejects(snapshot({owners:owners.slice(0,1)}),/missing request owner/);
      await assert.rejects(snapshot({ledgers:[...ledgers].reverse()}),/pinned ledger pair/);
      await bad('operator_limits',r=>({...r,policy_changes:1}),/unaccounted role/);
      await bad('operator_health',r=>({...r,logical_calls:1}),/drain work/);
      await bad('operator_limits',r=>({...r,foreign_used:1}),/empty recovery/);
      await bad('operator_limits',r=>({...r,version:r.version+1n}),/canister changed/);
      await bad('pool_terms',r=>({...r,can_exit:false}),/role permissions/);
      await bad('position',r=>({...r,principal1:r.principal1+1n}),/position.principal1/);
      await bad('balances',r=>r.reserved1?{...r,reserved1:r.reserved1-1n,
        available1:r.available1+1n}:r,/owner reserves/);
      await bad('operator_health',r=>({...r,totals:[]}),/operator obligations/);
      await bad('open_obligations',rows=>rows.map(r=>({...r,output:{...r.output,gross:99n}})),/receipt output/);
      const [left,right]=ledgers;
      const wrongVault={...right,balance:async (owner,sub)=>
        await right.balance(owner,sub)+(owner===pool && !sub?1n:0n)};
      await assert.rejects(snapshot({ledgers:[left,wrongVault]}),/vault differs/);
      const ledgerWith=project=>({...left,admin:{
        icrc1_fee:()=>left.admin.icrc1_fee(),
        icrc2_allowance:args=>left.admin.icrc2_allowance(args),
        icrc1_total_supply:()=>left.admin.icrc1_total_supply(),
        async icrc3_get_blocks(args) {
          const page=await left.admin.icrc3_get_blocks(args);
          return args.length ? project(page) : page;
        },
      }});
      const incomplete=ledgerWith(page=>({...page,blocks:[]}));
      await assert.rejects(snapshot({ledgers:[incomplete,right]}),/missing ledger history/);
      const wrongAmount=ledgerWith(page=>{
        const id=before.business.receipts.rows[0].record.funding.block.some;
        const tx=Object.fromEntries(page.blocks[Number(id)].block.Map).tx;
        Object.fromEntries(tx.Map).amt.Nat+=1n;
        return page;
      });
      await assert.rejects(snapshot({ledgers:[wrongAmount,right]}),/ICRC-3 transfer/);
      assert.deepEqual(await snapshot(),before);
    }

    assert.equal(await admin('set_mode',2),true);
    assert.equal((await admin('set_dispatch_paused',true)).paused,true);
    const frozen=await snapshot();
    assert.equal(frozen.mode,2);
    assert.equal(frozen.paused,true);
    assert.equal(frozen.lastTag,'mode');
    assert.equal(frozen.parentTip,before.tip);
    assert.equal(frozen.modes,before.modes+1);
    assert.equal(frozen.epoch,String(BigInt(before.epoch)+1n));
    assert.equal(frozen.records,String(BigInt(before.records)+1n));
    assert.ok(frozen.access.every(r=>!r.can_exit && !r.can_deposit));
    assert.deepEqual(frozen.business,before.business);
    assert.deepEqual(frozen.custody,before.custody);
    assert.equal((await admin('set_dispatch_paused',false)).paused,false);
    assert.equal(await admin('set_mode',mode),true);
    const final=await snapshot();
    assert.equal(final.paused,false);
    assert.equal(final.mode,mode);
    assert.equal(final.parentTip,frozen.tip);
    assert.equal(final.lastTag,'mode');
    assert.deepEqual(final.access,before.access);
    assert.deepEqual(final.business,before.business);
    assert.deepEqual(final.custody,before.custody);
  }
  return 'Verified 14 inventory controls, one held withdrawal and both mode restorations.';
}
