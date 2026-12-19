// Local PocketIC fixture only. The client itself never holds a private key.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {alice,named} from '../../test/rehearse.mjs';
import {renewalWallet} from './client.mjs';

export async function localOwner(ctx) {
  const {pic,current,canisterId,state:{ledgers,actors}}=ctx;
  const target=fileURLToPath(new URL('./target/',import.meta.url));
  await mkdir(target,{recursive:true});
  const path=join(await mkdtemp(join(target,'pocket-')),'owner.sqlite');
  const network=createHash('sha256').update(new Uint8Array(
    await pic.getPubKey(await pic.getCanisterSubnetId(canisterId)))).digest('hex');
  const identity={network,pool:canisterId,registry:named('continued-factory'),creation:1n,ledgers:ledgers.map(t=>t.id)};
  const now=async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const signed=[],control={};
  const query=(method,...args)=>ctx.callAs(alice,current,method,...args);
  const update=(method,arg)=>pic.updateCall({sender:alice,canisterId,method,arg});
  const actor={network,canisterId,principal:alice,wire:current.wire,query,
    icrc21:arg=>update('icrc21_canister_call_consent_message',arg),
    async sign(method,arg) {
      signed.push({method,argumentHex:Buffer.from(arg).toString('hex')});
      if(control.before) await control.before(method);
      const result=await update(method,arg);
      if(control.lose===method) throw Error('Simulated lost reply');
      return result;
    }};
  const open=(create=false)=>renewalWallet({identity,owner:alice,actor,path,create,now,
    ledger:id=>{
      const i=ledgers.findIndex(t=>t.id.toText()===id.toText());
      assert.ok(i>=0);
      return actors[i];
    }});
  return {open,control,signed,query,now,actor};
}

// Check final settled rows produced by the independent Wire-only path.
export async function inspectExternal(ctx) {
  const {open,signed}=await localOwner(ctx);
  const wallet=open(true);
  try {
    for(const [asset,count] of [[0,10],[1,1]]) {
      const ledger=ctx.state.ledgers[asset].id;
      for(let id=1n;id<=BigInt(count);id++) {
        const row=await wallet.inspect(ledger,id);
        assert.equal(row.gross,4000n);
        if(id===BigInt(count)) assert.deepEqual([row.state,row.block],['paid',2n]);
        else assert.equal(row.state,'released');
      }
    }
    assert.equal(signed.length,0);
    assert.deepEqual(wallet.history().events,[]);
  } finally {wallet.close();}
}
