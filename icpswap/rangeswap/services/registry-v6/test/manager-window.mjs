// Passcode manager's 5000-record default, exercised through ordinary
// owner admissions. No injected receipts, replacement code or ledger debits.
import {Assert} from 'node:assert';
import {bytes,client,seed as wallet} from '../../registry/test/wallet.mjs';
import {scan} from './manager-pages.mjs';
export {args} from '../../registry/test/wallet.mjs';

const assert = new Assert({strict:true,skipPrototype:true});

export async function seed(ctx) {
  const {baseline,pic,canisterId,sender} = ctx;
  const wire = baseline.wire.manager_log;
  assert.equal(wire.mode,'query');
  assert.equal((await client(pic,canisterId,baseline.wire,sender)('manager_log',null,null,1)).err.tag,'Unauthorized');
  const {bank,b,bob,gov,govern,x,y} = await wallet(ctx);
  const start = await scan(govern,131072);
  const base = (await govern('metadata')).admissions;
  assert.equal((await b('wallet')).available,8n);
  const free = (await govern('revenue')).some;
  const held = await bank.balance(canisterId);
  let id = 1n, expires;
  for (let i=0;i<2500;i++) {
    if (i%50===0) expires = (BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
    const grant = await b('issue',++id,x,y,3000,3n,expires);
    assert.deepEqual([grant.state,grant.ticket],[4,BigInt(base+2*i+1)]);
    const returned = await b('return_code',++id,grant.ticket,expires);
    assert.deepEqual([returned.state,returned.link,returned.amount],[2,grant.ticket,3n]);
    if ((i+1)%500===0) console.log('Round trips',i+1);
  }
  const end = (await govern('growth_capacity')).records;
  assert.equal(end,start.revision+5000n);
  let calls=0,maxBytes=0;
  const measure = async (method,...args)=>{
    assert.equal(method,'manager_log');
    const raw = await pic.queryCall({canisterId,sender:gov,method,arg:wire.encodeRequest(args)});
    calls++;
    maxBytes=Math.max(maxBytes,raw.byteLength);
    assert.ok(raw.byteLength<32768);
    return wire.decodeResponse(raw);
  };
  const page = await scan(measure);
  assert.deepEqual([calls,page.entries.length,page.window,page.revision],[625,5000,5000,end]);
  assert.deepEqual(page.entries[0].parent,start.tip);
  for (const [i,row] of page.entries.entries()) {
    const issue = i%2===0;
    assert.deepEqual([row.tag,row.owner.some,row.request.some,row.ticket.some,row.amount.some,
      row.link,row.reply,row.ledger_block,row.state_at_revision.some],
      [issue?'issue':'return',bytes(bob),BigInt(i+2),BigInt(base+i+1),3n,
        issue?null:{some:BigInt(base+i)},null,null,issue?7:2]);
  }
  // The earlier wallet events are still available at an explicit size.
  const all = await scan(govern,131072);
  assert.deepEqual(all.entries.slice(0,start.entries.length),start.entries);
  assert.deepEqual(all.entries.slice(start.entries.length),page.entries);
  assert.deepEqual(await scan(govern,0),{...page,window:0,entries:[]});
  assert.equal((await b('wallet')).available,8n);
  assert.equal(await bank.balance(canisterId),held);
  assert.equal((await govern('growth_capacity')).records,end);
  const revenue = (await govern('revenue')).some;
  for (const field of ['free','refundable','earned','paid','pending']) assert.equal(revenue[field],free[field]);
  console.log('MANAGER_WINDOW '+JSON.stringify({wasm:baseline.wasmSha256,
    first:String(start.revision),end:String(end),recent:page.window,calls,maxBytes,
    retained:all.window,free:String(revenue.free),unchanged:String(held)}));
}
