// Bind the reviewed six requests, foreign fixture and all three ledger
// authorities to the same registered pool. Never discover owners from hints.
import {Assert} from 'node:assert';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory} from '../../peers/ledger/idl.mjs';
import {bytes,client} from '../registry/test/wallet.mjs';
import {pocket} from '../upgrades/pocket.mjs';
import {describePair,V5} from './images.mjs';

const assert=new Assert({strict:true,skipPrototype:true});
const LEDGER='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const issued=new WeakMap();
const names=ids=>ids.map(id=>id.toText());
const hex=raw=>Buffer.from(raw).toString('hex');

function identity(ctx,f,t,foreign) {
  const {lp,trader}=t;
  const [registry,pool,...ledgers]=names([ctx.canisterId,t.id,...t.ledgers.map(l=>l.id),foreign]);
  assert.equal(new Set([registry,pool,...ledgers]).size,5,'overlapping return services');
  assert.equal(t.ledgers.length,2);
  assert.deepEqual(names(t.owners),names([lp,trader]));
  assert.notEqual(lp.toText(),trader.toText());
  return {registry,pool,creation:t.creation,ledgers,owners:names(t.owners),
    controller:ctx.sender.toText(),governance:f.gov.toText(),
    instance:ctx.pic.client.instancePath,server:ctx.pic.client.serverClient.baseUrl};
}

async function ledgerPins(ctx,binding) {
  const management=pocket(ctx);
  const pins=[];
  for(const id of binding.ledgers) {
    const status=await management.status(id);
    assert.deepEqual(status,{version:status.version,controllers:[binding.controller],digest:LEDGER,
      state:'running'},'unexpected recovery ledger');
    pins.push({id,...status});
  }
  return pins;
}

function copy(p) {
  return Principal.fromText(p.toText());
}

export async function bindReturns(ctx,images,f,t,foreign,entries) {
  pocket(ctx);
  assert.equal(ctx.baseline.wasmSha256,V5);
  const pkg=describePair(images);
  assert.equal(pkg.path,'direct','unsupported registered return history');
  assert.ok(f.targets.includes(t) && !('returns' in t) && !t.connection,'fresh return rehearsal required');
  const binding=identity(ctx,f,t,foreign.id);
  const row=await client(ctx.pic,ctx.canisterId,ctx.baseline.wire,f.gov)('pool_by_creation',t.creation);
  assert.deepEqual(row?.some,t.entry,'return generation changed');
  assert.equal(t.entry.phase,3);
  assert.equal(hex(t.entry.hash),pkg.source.digest);
  assert.equal(hex(t.entry.id),hex(bytes(t.id)));
  const pins=await ledgerPins(ctx,binding);
  assert.equal(entries.length,6);
  const cohort=entries.map(({owner,ledger,status,slot,expires,id,gross,fee},index)=>{
    const lane=index>>1;
    assert.deepEqual([owner.toText(),ledger.toText(),slot,id,fee,gross],
      [binding.owners[index%2],binding.ledgers[lane],[128,129,130,131,0,1][index],1n,
        [3n,2n,4n][lane],index%2 ? 21n : 100n],'unexpected return enrollment');
    return {owner:copy(owner),ledger:copy(ledger),slot,id,gross,fee,expires,status:structuredClone(status)};
  });
  const token=Object.freeze({});
  issued.set(token,{t,f,binding,pins,cohort,images,ctx,pic:ctx.pic,foreign:copy(foreign.id)});
  Object.defineProperty(t,'returns',{value:token});
}

export async function returnEvidence(ctx,images,t) {
  const e=issued.get(t.returns);
  assert.ok(e && e.t===t && e.ctx===ctx && e.pic===ctx.pic && e.images===images && !t.connection,
    'missing trusted return enrollment');
  const {binding,pins}=e;
  assert.deepEqual(identity(ctx,e.f,t,e.foreign),binding,'return enrollment changed');
  const check=async()=>assert.deepEqual(await ledgerPins(ctx,binding),pins,'return ledger version changed');
  await check();
  // Recreate the foreign reader from the reviewed ID, without accepting
  // a caller-supplied balance function or a callback that can move funds.
  const id=copy(e.foreign), admin=ctx.pic.createActor(idlFactory,id);
  admin.setPrincipal(ctx.sender);
  const balance=(owner,sub)=>admin.icrc1_balance_of({owner,subaccount:sub?[sub]:[]});
  const entries=e.cohort.map(row=>({...row,owner:copy(row.owner),ledger:copy(row.ledger),
    status:structuredClone(row.status)}));
  return {entries,foreign:{id,admin,balance},authority:structuredClone({binding,pins}),check};
}

// This cohort has no staging use before these six returns. Reconstruct
// deposits and the later dust in block order from each owner's subaccount.
// A refused debit leaves its gross staged. An applied return drains the
// original gross and later top-ups remain independently spendable there.
export function checkStaging(rows,evidence,state,poolBytes,subaccount) {
  const transfers=state.blocks.map(block=>Object.fromEntries(Object.fromEntries(block.Map).tx.Map));
  const owner=raw=>({Blob:Uint8Array.from(raw)});
  for(const {slot,block} of evidence) {
    const row=rows.find(item=>item.slot===slot);
    const wallet=state.wallets.find(item=>hex(item.owner)===hex(row.owner));
    const sub=subaccount(row.owner);
    let balance=0n;
    for(const [index,tx] of transfers.entries()) {
      if(tx.op.Text!=='xfer') continue;
      if(BigInt(index)===block) {
        assert.equal(balance,row.status.gross,'return differs from staged gross');
        balance=0n;
        continue;
      }
      const to=tx.to?.Array;
      if(to?.length!==2 || hex(to[0].Blob)!==hex(poolBytes) || hex(to[1].Blob)!==hex(sub)) continue;
      assert.deepEqual(tx.from.Array,[owner(row.owner)],'unexpected staging payer');
      assert.equal(tx.spender,undefined);
      assert.equal(tx.fee.Nat,state.fee);
      balance+=tx.amt.Nat;
    }
    assert.equal(wallet.staged,balance,'unexplained staging balance');
    if(block===null) assert.equal(wallet.staged,row.status.gross,'refused return missing gross');
  }
}
