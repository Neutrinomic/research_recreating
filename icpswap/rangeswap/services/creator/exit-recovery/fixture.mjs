// All state comes from public calls in a fresh local PocketIC. The ledger
// keeps its published module and balances across both fee-only upgrades.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, named, deadline} from '../../../test/rehearse.mjs';
import {verified, releases} from '../../../test/official/release.mjs';
import {bytes, client} from '../../registry/test/wallet.mjs';
import {adapter} from '../../registry/test/consent.mjs';
import {MAX, advance, status, withdrawal, ordinary, checkReceipt} from '../../registry/test/exit.mjs';
import {deploy, readTransfer, checkTransfer} from '../../receipts/registered12v3/official.mjs';
import {icrc3Reader} from '../../receipts/certified.mjs';
export {args} from '../../../test/chunked.mjs';

const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const SECOND = 1_000_000_000n, gross = 12n, fee = 3n, net = gross-fee, block = 5n;
const gov = named('creator-governance'), operator = named('creator-operator');
const account = owner => ({owner,subaccount:[]});

function localReader(pic) {
  const anonymous = Principal.anonymous();
  return icrc3Reader({
    getPrincipal: async () => anonymous,
    async query(canisterId,{methodName,arg}) {
      assert.ok(['icrc3_get_tip_certificate','icrc3_get_blocks'].includes(methodName));
      const reply = await pic.queryCall({canisterId,sender:anonymous,method:methodName,arg});
      return {status:'replied',reply:{arg:new Uint8Array(reply)}};
    },
  });
}

async function setFee({pic,sender}, bank, amount) {
  const {wasm} = await verified(releases[1]);
  const Upgrade = IDL.Variant({Upgrade:IDL.Opt(IDL.Record({transfer_fee:IDL.Opt(IDL.Nat)}))});
  const arg = IDL.encode([Upgrade],[{Upgrade:[{transfer_fee:[amount]}]}]);
  await pic.upgradeCanister({canisterId:bank.id,sender,wasm,arg});
  assert.equal(await bank.actor.icrc1_fee(),amount);
}

async function ordinaryRefusals(call,expires) {
  for (let n=3; n>=0; --n) {
    const id = MAX-BigInt(n);
    const row = await call('move_funds',id,3,gross,fee,expires);
    assert.deepEqual([row.id,row.state,row.amount,row.fee,row.block],[id,3,gross,fee,null]);
    const s = await status(call);
    assert.deepEqual([s.high,s.available,s.pending,s.remaining],[id,gross,0,n]);
  }
  const s = await status(call);
  assert.equal(s.code,11);
  assert.equal(s.retry_after,s.anchor+60n*SECOND);
  assert.equal((await call(...withdrawal(s))).code,11);
}

async function refuseProtected(call,sequence) {
  const before = await status(call), tx = withdrawal(before);
  assert.deepEqual([before.code,before.next_sequence,before.protected],[0,sequence,17-sequence]);
  const row = await call(...tx);
  checkReceipt(row,tx,3);
  const s = await status(call), seconds = sequence===16 ? 86400 : 900;
  assert.deepEqual([s.code,s.available,s.anchor,s.retry_after],
    [11,gross,row.resolved,row.resolved+BigInt(seconds)*SECOND]);
  assert.equal((await call(...withdrawal(s))).code,11);
  return {row,seconds};
}

export async function setup(ctx,route) {
  assert.ok(['protected','shared'].includes(route));
  const {pic,canisterId:registry,sender,baseline:{wire,wasmSha256}} = ctx;
  assert.equal(wasmSha256,REGISTRY);
  const shared = route==='shared', sequence = shared ? 17 : 1;
  // Start far enough back to exercise every actual cooldown. By the time
  // the user enrolls, the local tip is fresh under the normal SDK checks.
  const elapsed = 61 + (shared ? 15*901 + 86401 : 0);
  await pic.setCertifiedTime(Date.now()-(elapsed+70)*1000);
  const bank = await deploy(ctx,1), token = await deploy(ctx,0);
  const {actor,id:manager} = bank;
  const roles = [registry,sender,gov,operator,alice,bob,manager,token.id];
  assert.equal(new Set(roles.map(p=>p.toText())).size,roles.length);
  const as = who => client(pic,registry,wire,who);
  const creator = as(alice), stranger = as(bob), govern = as(gov);
  assert.equal(await as(sender)('configure',bytes(manager),fee,gross,bytes(gov)),0);
  assert.equal(await govern('set_token',bytes(token.id),2n,true),0);
  assert.equal(await govern('set_token',bytes(manager),fee,true),0);
  assert.equal(await govern('set_policy',gross,true,true,bytes(operator)),0);

  const wallet = account(alice), vault = account(registry);
  const height = async () => (await actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const approve = async (amount,expected,id) => {
    assert.deepEqual(await actor.icrc2_approve({spender:vault,amount,expected_allowance:[expected],
      fee:[fee],from_subaccount:[],expires_at:[],memo:[],created_at_time:[]}),{Ok:id});
  };
  const expires = await deadline(pic);
  if (shared) {
    // Bob's earlier admission consumes registry ordinal 1. His full balance
    // must stay backed even after Alice's owner-local sequence 17 settles.
    const to = {owner:registry,subaccount:[Uint8Array.from((await stranger('wallet')).subaccount)]};
    assert.deepEqual(await actor.icrc1_transfer({to,amount:gross+fee,fee:[fee],
      from_subaccount:[],memo:[],created_at_time:[]}),{Ok:1n});
    const staged = await stranger('move_funds',MAX-4n,1,gross+fee,fee,expires);
    assert.deepEqual([staged.state,staged.block.some],[2,2n]);
    assert.equal(await actor.icrc1_balance_of(to),0n);
  } else {
    await approve(1n,0n,1n);
    await approve(0n,1n,2n);
  }
  await approve(gross+fee,0n,3n);
  const deposit = await creator('move_funds',1n,2,gross,fee,expires);
  assert.deepEqual([deposit.id,deposit.state,deposit.block.some],[1n,2,4n]);
  const pass = await creator('issue',MAX-5n,bytes(token.id),bytes(manager),3000,gross,expires);
  assert.deepEqual([pass.state,(await creator('wallet')).available],[4,0n]);
  assert.equal(await govern('set_policy',17n,false,false,bytes(operator)),0);
  const refund = await creator('return_code',MAX-4n,pass.ticket,expires);
  assert.deepEqual([refund.state,refund.amount,refund.link,(await creator('wallet')).available],
    [2,gross,pass.ticket,gross]);
  assert.equal((await creator('operation',MAX-5n)).state,7);

  // Each BadFee is a definitive refusal. No transfer or retry is assumed.
  await setFee(ctx,bank,4n);
  await ordinaryRefusals(creator,expires);
  if (shared) await ordinaryRefusals(stranger,expires);
  await advance(pic,61);
  const history = await ordinary(creator), refused = [];
  const peer = shared ? (await refuseProtected(stranger,1)).row : null;
  for (let i=1; i<sequence; ++i) {
    const {row,seconds} = await refuseProtected(creator,i);
    refused.push(row);
    await advance(pic,seconds+1);
  }
  await setFee(ctx,bank,fee);
  const s = await status(creator);
  assert.deepEqual([s.code,s.remaining,s.next_sequence,s.protected,s.shared,s.available],
    [0,0,sequence,17-sequence,5600,gross]);
  const other = shared ? gross : 0n;
  const initial = 13_002n - 4n*fee - gross - other;
  async function balances(available,held,length) {
    assert.equal(await height(),length);
    assert.equal(await actor.icrc1_balance_of(wallet),available);
    assert.equal(await actor.icrc1_balance_of(vault),held);
    assert.equal(await actor.icrc1_total_supply(),available+held);
    assert.equal((await actor.icrc2_allowance({account:wallet,spender:vault})).allowance,0n);
    assert.equal((await stranger('wallet')).available,other);
    if (peer) assert.deepEqual(await stranger('exit_receipt',1),peer);
  }
  await balances(initial,gross+other,block);

  // Drive a single ingress until the target payment commits. The ledger
  // installs its first archive while the registry's bounded wait expires.
  async function submit(arg) {
    const m = wire.withdraw_exit;
    assert.equal(await height(),block);
    const ticket = await pic.client.submitCall({canisterId:registry,sender:alice,
      method:m.methodName,payload:arg});
    for (let i=0; i<20 && await height()===block; ++i) await pic.tick();
    assert.equal(await height(),block+1n);
    const pending = await creator('exit_receipt',sequence);
    assert.deepEqual([pending.state,pending.block,pending.gross,pending.fee],[1,null,gross,fee]);
    await pic.advanceTime(65_000);
    await pic.tick(20);
    const result = m.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
    assert.deepEqual(result,pending);
    assert.deepEqual(await creator('exit_receipt',sequence),pending);
    await balances(initial+net,other,block+1n);
    return result;
  }
  async function audit() {
    const available = initial+net-5n*fee;
    await balances(available,other,11n);
    assert.deepEqual(await ordinary(creator),history);
    for (const old of refused) assert.deepEqual(await creator('exit_receipt',old.sequence),old);
    const row = await creator('exit_receipt',sequence);
    assert.ok([1,2].includes(row.state));
    const totals = (await govern('revenue')).some;
    assert.deepEqual([totals.free,totals.pending,totals.refundable,totals.earned],
      [other,row.state===1,0n,0n]);
    assert.equal((await creator('wallet')).available,0n);
    return {wallet:available,vault:other,height:11n};
  }
  async function archive() {
    const row = await creator('exit_receipt',sequence);
    assert.equal(row.state,1);
    // The fifth approval revokes the grant and archives the target block.
    for (let i=0n; i<5n; ++i) await approve(i===4n ? 0n : i+1n,i,6n+i);
    await pic.tick(20);
    const tx = await readTransfer(ctx,bank,block,true);
    checkTransfer(tx,vault,wallet,gross,fee);
    const memo = Buffer.from(tx.memo.Blob), ordinal = memo.readBigUInt64BE(8);
    assert.equal(memo.subarray(0,8).toString(),'rsxext01');
    assert.deepEqual([ordinal,memo.readBigUInt64BE(16),tx.ts.Nat],
      [shared ? 18n : 1n,BigInt(sequence),row.created]);
    await audit();
    return {ordinal,block,archive:bank.archiveHash};
  }
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(manager)));
  const options = {registry,owner:alice,manager,registryWire:wire,connected:()=>alice,
    now:async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n,
    ledger(id,owner) {
      assert.deepEqual([id.toText(),owner.toText()],[manager.toText(),alice.toText()]);
      return {icrc1_fee:()=>actor.icrc1_fee()};
    },
  };
  const pins = {route,registry:REGISTRY,ledgers:releases.map(r=>r.ledger),archive:bank.archiveHash,manager:1};
  return {pic,sender,bank,increaseFee:()=>setFee(ctx,bank,4n),
    registry,wire,creator,stranger,govern,options,rootKey,reader:localReader(pic),
    pins,sequence,fee,gross,submit,archive,audit,consent:adapter(ctx)};
}

export async function preview(f,plan,owner=alice,charge=fee) {
  const payload = Uint8Array.from(plan.arg), {method} = plan;
  const response = await f.consent.preview(owner,method,payload,[{FieldsDisplay:null}]);
  assert.ok(response.Ok,JSON.stringify(response.Err));
  const fields = response.Ok.consent_message.FieldsDisplayMessage.fields;
  const values = Object.fromEntries(fields.map(([k,v])=>[k,v.Text.content]));
  const original = plan.receipt ?? plan;
  const expected = {Owner:owner.toText(),Ledger:f.options.manager.toText(),Registry:f.registry.toText(),
    'Recovery sequence':String(f.sequence),'Gross debit':gross+' atoms','Ledger fee':charge+' atoms',
    'Net to your default account':(gross-charge)+' atoms','Policy revision':String(original.revision),
    'Prior refusal anchor (ns)':String(original.anchor),'Expires (ns)':String(original.expires),Method:method};
  for (const [k,v] of Object.entries(expected)) assert.equal(values[k],v,k);
  if (method==='reconcile_exit') {
    assert.equal(values['Ledger block'],String(plan.block));
    assert.match(values.Recovery,/No payment is sent/);
  } else {
    assert.equal(method,'withdraw_exit');
    assert.match(values.Capacity,f.sequence<=16 ? /protected/ : /shared/);
  }
  assert.ok((await f.consent.preview(owner===bob?alice:bob,method,payload)).Err);
}
