// Disposable registry V5 with two published DFINITY ledger modules. The
// independently pinned C14 pool starts empty and has never been seeded.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';
import {alice, bob, named, deadline} from '../../../test/rehearse.mjs';
import {releases} from '../../../test/official/release.mjs';
import {bytes, client, digest} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {provision} from '../../registry/test/provision.mjs';
import {adapter} from '../../registry/test/consent.mjs';
import {deploy, readTransfer, checkTransfer} from '../../receipts/registered12v3/official.mjs';
import {icrc3Reader} from '../../receipts/certified.mjs';
export {args} from '../../../test/chunked.mjs';

const POOL = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const MANIFEST = '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a';
const gov = named('creator-governance'), operator = named('creator-operator');
const account = owner => ({owner,subaccount:[]});
const atoms = n => String(n)+' atoms';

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

// The existing owner client only reads the ledgers. Apply each reviewed
// top-up or exact approval separately and check all external ledger fees.
async function paymentLedger(ctx, bank, route, fee, creator, stranger) {
  const {canisterId:registry} = ctx, {actor} = bank;
  const wallet = account(alice), vault = account(registry);
  const stage = {owner:registry,subaccount:[Uint8Array.from((await creator('wallet')).subaccount)]};
  const height = async () => (await actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const balance = target => actor.icrc1_balance_of(target);
  const approve = async (amount,expected,expires_at=[]) => actor.icrc2_approve({
    spender:vault,amount,fee:[fee],expected_allowance:[expected],
    from_subaccount:[],expires_at,memo:[],created_at_time:[],
  });
  const transfer = (to,amount) => actor.icrc1_transfer({
    to,amount,fee:[fee],from_subaccount:[],memo:[],created_at_time:[],
  });
  let available = fee === 2n ? 10000n : 13002n;
  let length = fee === 2n ? 2n : 1n, held = 0n;
  async function audit(staged=0n, allowance=0n) {
    assert.equal(await balance(wallet),available);
    assert.equal(await balance(vault),held);
    assert.equal(await balance(stage),staged);
    assert.equal((await actor.icrc2_allowance({account:wallet,spender:vault})).allowance,allowance);
    assert.equal(await height(),length);
  }
  await audit();
  // Fill the prefix with one-atom payments to a distinct wallet. The
  // selected registry transfer must be block five, where archiving starts.
  let sent = 0n;
  const peerFree = route === 'shared' ? 12n : 0n;
  if (peerFree) {
    // Same ledger, registry, route, owner-local request number and amount.
    // The other owner's staging account and global ticket must stay distinct.
    const dest = {owner:registry,subaccount:[Uint8Array.from((await stranger('wallet')).subaccount)]};
    assert.deepEqual(await transfer(dest,peerFree+fee),{Ok:length++});
    available -= peerFree+2n*fee;
    const deposit = await stranger('move_funds',1n,1,peerFree+fee,fee,await deadline(ctx.pic));
    assert.deepEqual([deposit.id,deposit.ticket,deposit.kind,deposit.state,deposit.block.some],
      [1n,1n,1,2,length++]);
    assert.equal((await stranger('wallet')).available,peerFree);
    assert.equal(await balance(dest),0n);
    held += peerFree;
  }
  while (length < (route === 'withdraw' ? 3n : 4n)) {
    assert.deepEqual(await transfer(account(bob),1n),{Ok:length++});
    available -= 1n+fee;
    ++sent;
  }
  assert.equal(await balance(account(bob)),sent);
  await audit();

  async function fund(instruction,via,price) {
    const {target,gross} = instruction;
    assert.deepEqual([instruction.status,gross,instruction.net,target.amount,target.externalFee],
      ['ledger-required',price+fee,price,price+fee,fee]);
    if (via === 'pull') {
      assert.deepEqual([target.method,target.spender,target.expectedAllowance,target.expires],
        ['icrc2_approve',registry.toText(),0n,instruction.expires]);
      assert.deepEqual(await approve(gross,0n,[target.expires]),{Ok:length++});
      available -= fee;
      await audit(0n,gross);
    } else {
      assert.deepEqual([target.method,target.owner,target.subaccount],
        ['icrc1_transfer',registry.toText(),[...stage.subaccount[0]]]);
      assert.deepEqual(await transfer(stage,gross),{Ok:length++});
      available -= gross+fee;
      await audit(gross);
    }
  }

  async function movement(kind,price) {
    if (kind === 3) {
      held -= price;
      available += price-fee;
    } else {
      held += price;
      if (kind === 2) available -= price+fee;
    }
    const block = length++;
    await audit();
    return block;
  }

  async function archive(row) {
    assert.equal(length,6n);
    // Anchor the second archive batch. Each ledger approval costs one
    // fee. The fifth revokes the grant. These are fixture actions only.
    for (let i=0n;i<5n;++i) {
      assert.deepEqual(await approve(i===4n ? 0n : i+1n,i),{Ok:length++});
      available -= fee;
    }
    await ctx.pic.tick(20);
    const tx = await readTransfer(ctx,bank,5n,true);
    checkTransfer(tx,row.kind===1 ? stage : row.kind===2 ? wallet : vault,
      row.kind===3 ? wallet : vault,row.kind===2 ? row.amount+fee : row.amount,fee,
      row.kind===2 ? vault : undefined);
    const memo = Buffer.from(tx.memo.Blob);
    assert.equal(memo.subarray(0,8).toString(),'rsxreg01');
    assert.deepEqual([memo.readBigUInt64BE(8),memo.readBigUInt64BE(16),tx.ts.Nat],
      [row.ticket,row.id,row.created]);
    await audit();
  }
  async function collect(govern) {
    assert.equal(peerFree,12n);
    const recipient = account(gov), exact = [1n,bytes(gov),17n,fee];
    assert.equal(await balance(recipient),0n);
    assert.equal(held,29n);
    assert.equal(await govern('transfer_validate',1n,bytes(gov),18n,fee),5);
    assert.equal(await govern('transfer_surplus',1n,bytes(gov),18n,fee),5);
    assert.equal(await govern('transfer_validate',...exact),0);
    await audit();
    assert.equal(await govern('transfer_surplus',...exact),0);
    const paid = (await govern('treasury_status',1n)).some;
    assert.deepEqual([paid.gross,paid.fee,paid.block.some,paid.state],[17n,fee,length,2]);
    checkTransfer(await readTransfer(ctx,bank,length,false),vault,recipient,17n,fee);
    ++length;
    held -= 17n;
    assert.equal(await govern('transfer_surplus',...exact),9);
    assert.equal(await balance(recipient),17n-fee);
    assert.equal((await stranger('wallet')).available,peerFree);
    const totals = (await govern('revenue')).some;
    assert.deepEqual([totals.earned,totals.paid,totals.free,totals.refundable,totals.pending],
      [17n,17n,12n,0n,false]);
    await audit();
    // Independently exit every atom kept back for the other creator.
    const payout = await stranger('move_funds',2n,3,peerFree,fee,await deadline(ctx.pic));
    assert.deepEqual([payout.ticket,payout.state,payout.block.some],[9n,2,length++]);
    held -= peerFree;
    assert.equal(await balance(account(bob)),peerFree-fee);
    assert.equal((await stranger('wallet')).available,0n);
    assert.equal((await govern('revenue')).some.free,0n);
    await audit();
    return {peerFree,peerNet:peerFree-fee,treasury:paid.gross,treasuryNet:17n-fee};
  }
  return {audit,fund,movement,archive,height,peerFree,collect,summary:()=>({wallet:available,vault:held,height:length})};
}

// Issue the original request once. Drive PocketIC one round at a time
// until the ledger commits. Let the bounded transfer wait expire while
// its first archive installation holds back the reply.
async function timeout(ctx, creator, ledger, args) {
  const {pic, canisterId, baseline:{wire:{move_funds:move}}} = ctx;
  assert.equal(await ledger.height(),5n);
  const ticket = await pic.client.submitCall({canisterId,sender:alice,
    method:move.methodName,payload:move.encodeRequest(args)});
  for (let i=0;i<20 && await ledger.height()===5n;++i) await pic.tick();
  assert.equal(await ledger.height(),6n);
  const pending = await creator('operation',args[0]);
  assert.deepEqual([pending.state,pending.block],[1,null]);
  await pic.advanceTime(65_000);
  await pic.tick(20);
  const reply = move.decodeResponse(new Uint8Array((await pic.client.awaitCall(ticket)).body));
  assert.deepEqual(reply,pending);
  assert.deepEqual(await creator('operation',args[0]),pending);
  return reply;
}

export async function setup(ctx,route) {
  assert.ok(['stage','pull','withdraw','shared'].includes(route));
  const {pic,canisterId:registry,sender,baseline:{wire,wasmSha256}} = ctx;
  assert.equal(wasmSha256,REGISTRY);
  await pic.resetCertifiedTime();
  const b = await deploy(ctx,1), a = await deploy(ctx,0);
  assert.ok(a.id.toText()<b.id.toText());
  const manager = route === 'pull' ? 1 : 0;
  const bank = [a,b][manager], fee = BigInt(manager+2);
  const dir = fileURLToPath(new URL('../../../target/candidate14/',import.meta.url));
  assert.equal(digest(await readFile(dir+'rangeswap.manifest.json')),MANIFEST);
  const image = await loadPool(dir);
  assert.equal(digest(image.wasm),POOL);
  assert.equal(image.wire.configure,undefined);
  const as = who => client(pic,registry,wire,who);
  const govern = as(gov), staff = as(operator), creator = as(alice), stranger = as(bob);
  const policy = async (price,on) => {
    assert.equal(await govern('set_policy',price,on,on,bytes(operator)),0);
  };
  assert.equal(await as(sender)('configure',bytes(bank.id),fee,12n,bytes(gov)),0);
  assert.equal(await govern('set_token',bytes(a.id),2n,true),0);
  assert.equal(await govern('set_token',bytes(b.id),3n,true),0);
  await policy(12n,true);
  const pool = await provision(ctx,{a:creator,govern,staff,gov},image);
  const people = [registry,pool,sender,gov,operator,alice,bob,a.id,b.id];
  assert.equal(new Set(people.map(p=>p.toText())).size,people.length);
  const ledger = await paymentLedger(ctx,bank,route,fee,creator,stranger);
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(bank.id)));
  const reader = localReader(pic);
  const options = {registry,owner:alice,manager:bank.id,registryWire:wire,poolHash:POOL,
    connected:()=>alice,now:async()=>BigInt(Math.floor(await pic.getTime()))*1000000n,
    base:{ledger:b.id,decimals:8},quote:{ledger:a.id,decimals:8},feePpm:3000,quotePerBase:'0.25',
    poolCall(id,owner) {
      assert.deepEqual([id.toText(),owner.toText()],[pool.toText(),alice.toText()]);
      return client(pic,id,image.wire,owner);
    },
    ledger(id,owner) {
      assert.equal(owner.toText(),alice.toText());
      const peer = [a,b].find(p=>p.id.toText()===id.toText());
      assert.ok(peer,'Unexpected ledger');
      const methods = ['icrc1_fee','icrc1_decimals','icrc1_balance_of','icrc2_allowance'];
      return Object.fromEntries(methods.map(name=>[name,(...args)=>peer.actor[name](...args)]));
    },
  };
  const id = route === 'withdraw' ? 4n : 1n;
  const kind = {stage:1,pull:2,withdraw:3,shared:1}[route];
  const submit = async ([method,...args]) => method==='move_funds' && args[0]===id
    ? timeout(ctx,creator,ledger,args) : creator(method,...args);
  async function revenue(free,refundable,earned,pending=false) {
    const row = (await govern('revenue')).some;
    assert.deepEqual([row.free,row.refundable,row.earned,row.paid,row.pending],
      [free+ledger.peerFree,refundable,earned,0n,pending]);
    assert.equal(await creator('revenue'),null);
  }
  const pins = {route,pool:POOL,registry:REGISTRY,ledgers:releases.map(r=>r.ledger),
    archive:bank.archiveHash,manager};
  return {pic,registry,pool,wire,fee,kind,id,options,reader,rootKey,pins,creator,govern,stranger,policy,
    ledger,revenue,submit,consent:adapter(ctx)};
}

// Compare ICRC-21 display fields against the exact generated Wire bytes
// before authorizing both the original intent and a later evidence update.
export async function preview(f,tx,plan) {
  const {consent,options,registry} = f;
  const values = await consent.fields(alice,tx);
  const recovery = tx[0]==='reconcile_at';
  assert.deepEqual([values.Method,values.Account,values.Request,values['Creation wallet ledger']],
    [tx[0],alice.toText(),String(plan.id),options.manager.toText()]);
  if (recovery) {
    assert.equal(values['Ledger block to verify'],String(plan.block));
    assert.equal(Buffer.from(consent.encode(tx)).toString('hex'),plan.argumentHex);
    assert.match(values.Effect,/No new transfer/);
  } else assert.equal(values['Expires at (Unix nanoseconds)'],String(plan.expires));
  if (plan.kind <= 3) {
    assert.equal(values[recovery ? 'Original signed ledger fee' : 'Signed ledger fee'],atoms(plan.fee));
    const debit = ['','Staged','Wallet','Creation wallet'][plan.kind]+' debit including fee';
    assert.equal(values[debit],atoms(plan.gross));
    const net = plan.kind===3 ? 'Net receipt if delivered' : 'Credit to your creation wallet if funded';
    assert.equal(values[net],atoms(plan.net));
    if (plan.kind===2) assert.equal(values['ICRC-2 spender'],registry.toText());
    if (plan.kind===1) {
      const account = (await f.creator('wallet')).subaccount;
      assert.equal(values['Staging subaccount'],'0x'+Buffer.from(account).toString('hex'));
    }
  } else {
    assert.deepEqual([values['Token 0 ledger'],values['Token 1 ledger']],[plan.ledger0,plan.ledger1]);
    if (plan.kind===4) assert.equal(values['Signed passcode price'],atoms(plan.amount));
    else {
      assert.equal(values['Passcode ticket'],String(plan.link));
      assert.equal(values['Original passcode price'],atoms(plan.originalPrice));
    }
    if (plan.kind===5) assert.equal(values['Credit to your creation wallet'],atoms(plan.net));
    if (plan.kind===6) assert.equal(values['Signed initial square root price (Q96)'],String(2n<<96n));
  }
}
