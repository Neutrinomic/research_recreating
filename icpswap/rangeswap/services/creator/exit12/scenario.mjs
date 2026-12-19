import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {adapter} from '../../registry/test/consent.mjs';
import {client, digest, seed as wallet} from '../../registry/test/wallet.mjs';
import {creatorClient} from '../growth/client.mjs';
import {exitClient} from './client.mjs';
export {args} from '../../registry/test/wallet.mjs';

const MAX = (1n<<64n)-1n, SECOND = 1_000_000_000n;
const LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
// The ordinary client requires a pinned pool digest. No pool is created during an exit.
const C12 = '14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a';
const IMAGES = [
  '617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb',
];

export async function seed(ctx) {
  const {pic,canisterId:registry,baseline} = ctx;
  assert.ok(IMAGES.includes(baseline.wasmSha256),'Unapproved exit registry image');
  const fixture = new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',
    import.meta.url);
  assert.equal(digest(await readFile(fixture)),LEDGER);
  const {bank,token,govern,a,b,alice,bob,x,y,expires} = await wallet(ctx);
  const {preview} = adapter(ctx);
  const now = async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n;
  const wait = async seconds=>{await pic.advanceTime(seconds*1000+100);await pic.tick(1);};
  const withdraw = async()=>({action:'withdraw',expires:await now()+120n*SECOND});
  const height = async()=> (await bank.admin.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const entries = new Map(), writes = [];
  let connected=bob, drop=false;
  const journal = {
    read:async k=>structuredClone(entries.get(k)),
    async insert(k,v) {
      if (entries.has(k)) return false;
      entries.set(k,structuredClone(v));
      return true;
    },
    async discard(k,v) {
      assert.deepEqual(entries.get(k),v);
      entries.delete(k);
    },
  };
  const connect = ()=>exitClient({
    owner:bob,registry,manager:bank.id,registryWire:baseline.wire,journal,connected:()=>connected,now,
    ledger(id,actor) {
      assert.deepEqual([id.toText(),actor.toText()],[bank.id.toText(),bob.toText()]);
      const bankActor=bank.as(actor);
      return {icrc1_fee:()=>bankActor.icrc1_fee()};
    },
    registryCall(id,actor) {
      assert.deepEqual([id.toText(),actor.toText()],[registry.toText(),bob.toText()]);
      const invoke=client(pic,id,baseline.wire,actor);
      return async(method,...args)=>{
        const m=baseline.wire[method], update=m.mode==='update';
        if (update) writes.push({method,arg:[...m.encodeRequest(args)]});
        const receipt=await invoke(method,...args);
        if (update && drop) {drop=false; throw new Error('Dropped ingress response');}
        return receipt;
      };
    },
  });
  async function consent(plan) {
    const payload=Uint8Array.from(plan.arg);
    const display=await preview(bob,plan.method,payload,[{GenericDisplay:null}]);
    assert.ok(display.Ok?.consent_message.GenericDisplayMessage,JSON.stringify(display.Err));
    const response=await preview(bob,plan.method,payload,[{FieldsDisplay:null}]);
    const fields=response.Ok.consent_message.FieldsDisplayMessage.fields;
    const values=Object.fromEntries(fields.map(([key,value])=>[key,value.Text.content]));
    const original=plan.receipt ?? plan;
    const expected={Owner:original.owner,Ledger:original.ledger,Registry:original.registry,
      'Recovery sequence':String(plan.sequence),'Gross debit':original.gross+' atoms',
      'Ledger fee':original.fee+' atoms','Net to your default account':original.net+' atoms',
      'Policy revision':String(original.revision),'Prior refusal anchor (ns)':String(original.anchor),
      'Expires (ns)':String(original.expires),Method:plan.method};
    for (const [key,value] of Object.entries(expected)) assert.equal(values[key],value,key);
    if (plan.receipt) assert.equal(values['Ledger block'],String(plan.block));
    else assert.match(values.Capacity,plan.quota.protected ? /protected/ : /shared/);
    const wrong=await preview(alice,plan.method,payload);
    assert.ok(wrong.Err,'Foreign owner cannot review this exit');
  }
  async function commit(c,plan) {
    const before=writes.length;
    const result=await c.confirm(plan);
    assert.equal(writes.length,before+1);
    assert.deepEqual(writes.at(-1),{method:plan.method,arg:plan.arg});
    return result;
  }

  const c=connect();
  // Both clients use the same persistent-store contract. Use public ingress
  // once to jump near MAX, then use the existing creator client for the return
  // and all four ordinary attempts before handing off to the recovery client.
  const ordinaryWallet=creatorClient({
    owner:bob,registry,manager:bank.id,registryWire:baseline.wire,journal,connected:()=>connected,now,
    base:{ledger:bank.id,decimals:8},quote:{ledger:token.id,decimals:8},
    feePpm:3000,quotePerBase:'1',poolHash:C12,
    ledger:(id,who)=>bank.as(who),
    registryCall:(id,who)=>client(pic,id,baseline.wire,who),
    poolCall:()=>assert.fail('Unexpected pool call'),
  });
  const promise=await b('issue',MAX-5n,x,y,3000,3n,expires);
  assert.equal(promise.state,4);
  await assert.rejects(c.review(await withdraw()));
  const give=await ordinaryWallet.review({action:'return',issuance:MAX-5n,expires});
  assert.equal(give.link,promise.ticket);
  assert.equal((await ordinaryWallet.confirm(give)).id,MAX-4n);
  const draw={action:'withdraw',gross:8n,expires};
  for (let k=3n;k>=0n;k--) {
    await assert.rejects(c.review(await withdraw()));
    const terms=await ordinaryWallet.review(draw);
    assert.deepEqual([terms.id,terms.ownerReview.exitAttempts],[MAX-k,Number(k)+1]);
    await bank.admin.set_fault(1);
    assert.equal((await ordinaryWallet.confirm(terms)).status,'refused');
  }
  await assert.rejects(ordinaryWallet.review(draw),/request capacity/);
  const oldJournal=structuredClone(entries);
  assert.equal(oldJournal.size,5);
  const unchanged=()=>{
    for (const [k,v] of oldJournal) assert.deepEqual(entries.get(k),v);
  };
  const ordinary=async()=>{
    const ids=await b('operations',0n,32);
    return Promise.all(ids.map(id=>b('operation',id)));
  };
  const before=await ordinary(), block=await height();
  assert.equal(before.at(-1).id,MAX);
  assert.equal((await b('wallet')).available,8n);
  assert.equal((await c.inspect()).code,11);
  await assert.rejects(c.review(await withdraw()));
  await wait(61);

  const first=await c.review(await withdraw());
  assert.deepEqual([first.high,first.sequence,first.gross,first.fee,first.net],[MAX,1,8n,2n,6n]);
  await consent(first);
  connected=alice;
  await assert.rejects(c.confirm(first),/Wallet/);
  connected=bob;
  const stale=await c.review(await withdraw());
  await bank.admin.set_fee(3n);
  await assert.rejects(c.confirm(stale),/fee changed/);
  assert.equal(await govern('refresh_manager_fee'),0);
  assert.equal(writes.length,0);
  assert.deepEqual(entries,oldJournal);

  // The protected quota is owner-specific. A stale refusal never grants
  // consent for a later sequence, even with the same balance and fee.
  for (let seq=1;seq<=16;seq++) {
    const plan=await c.review(await withdraw());
    assert.deepEqual([plan.sequence,plan.net,plan.quota.protected],[seq,5n,17-seq]);
    if (seq===1) await consent(plan);
    await bank.admin.set_fault(1);
    const refused=await commit(c,plan);
    assert.deepEqual([refused.sequence,refused.status,refused.block],[seq,'refused',null]);
    await assert.rejects(c.confirm(plan),/unmodified/);
    const status=await c.inspect();
    assert.deepEqual([status.gross,status.code,status.quota.protected],[8n,11,16-seq]);
    assert.equal(status.retryAfter-status.anchor,(seq===16 ? 86400n : 900n)*SECOND);
    await assert.rejects(c.review(await withdraw()));
    assert.equal((await a('exit_receipt',seq)).code,8);
    await wait(seq===16 ? 86401 : 901);
  }
  assert.equal(await height(),block);
  assert.deepEqual(await ordinary(),before);
  const shared=await c.review(await withdraw());
  assert.deepEqual([shared.sequence,shared.quota.protected,shared.quota.shared],[17,0,5600]);
  await consent(shared);
  await bank.admin.set_fault(2);
  drop=true;
  const lost=await commit(c,shared);
  assert.equal(lost.status,'unknown');
  assert.equal(await bank.balance(bob),5n);
  const recovered=connect();
  const status=await recovered.inspect();
  assert.equal(status.latestExit,17);
  assert.match(status.hint,/Resume recovery sequence 17/);
  assert.equal((await recovered.resume(status.latestExit)).status,'pending');
  await assert.rejects(recovered.review(await withdraw()));
  assert.deepEqual(await ordinary(),before);
  // Expiry and a subsequent fee change cannot let an ambiguous payment
  // be reissued or rewrite its original receipt and signed consent.
  await wait(301);
  await bank.admin.set_fee(2n);
  assert.equal(await govern('refresh_manager_fee'),0);
  await assert.rejects(recovered.review(await withdraw()));
  const verify=block=>({action:'reconcile',sequence:17,block});
  const wrong=await commit(recovered,await recovered.review(verify(0n)));
  assert.deepEqual([wrong.status,wrong.evidenceAccepted],['pending',false]);
  const check=await recovered.review(verify(block));
  await consent(check);
  const paid=await commit(recovered,check);
  assert.deepEqual([paid.sequence,paid.block,paid.status,paid.net,paid.evidenceAccepted],
    [17,block,'paid',5n,true]);
  assert.equal((await connect().resume(17)).status,'paid');
  await assert.rejects(recovered.review(verify(block)),/pending/);
  await assert.rejects(recovered.review(await withdraw()));
  assert.equal((await b('wallet')).available,0n);
  assert.equal(await bank.balance(bob),5n);
  assert.equal(await bank.balance(registry),0n);
  assert.equal(await height(),block+1n);
  assert.equal(writes.filter(w=>w.method==='withdraw_exit').length,17);
  assert.deepEqual(await ordinary(),before);
  unchanged();
  assert.equal((await ordinaryWallet.resume(MAX)).status,'refused');
  assert.equal(entries.size,oldJournal.size+17);
  console.log('Verified creator client handoff, four ordinary refusals, sixteen protected refusals, one shared exit, exact ICRC-21 payloads, recovery after two lost replies and one net payout.');
}
