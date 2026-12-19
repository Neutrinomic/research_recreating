// J19 local installation. The manager ledger backs one consumed entitlement,
// one refundable entitlement and separate spendable creator credit.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice, named, deadline} from '../../../test/rehearse.mjs';
import {verified,releases} from '../../../test/official/release.mjs';
import {installPeer} from '../../fees/test/registry.mjs';
import {bytes, client, digest} from '../../registry/test/wallet.mjs';
import {loadPool} from '../../registry/test/rehearse.mjs';
import {provision} from '../../registry/test/provision.mjs';
import {deploy, readTransfer, checkTransfer} from '../registered12v3/official.mjs';
import {icrc3Reader} from '../certified.mjs';
export {args} from '../../../test/chunked.mjs';

const REGISTRY = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const POOL = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const RECEIVER = 'dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89';
const gov = named('revenue-governance'), operator = named('revenue-operator');
const account = owner => ({owner,subaccount:[]});

async function build(path,hash) {
  const manifest = new URL(path+'.manifest.json',import.meta.url);
  assert.equal(digest(await readFile(manifest)),hash);
  return fileURLToPath(new URL('.',manifest));
}

function localReader(pic) {
  const anonymous = Principal.anonymous();
  return icrc3Reader({
    getPrincipal: async()=>anonymous,
    async query(canisterId,{methodName,arg}) {
      assert.ok(['icrc3_get_tip_certificate','icrc3_get_blocks'].includes(methodName));
      const reply = await pic.queryCall({canisterId,sender:anonymous,method:methodName,arg});
      return {status:'replied',reply:{arg:new Uint8Array(reply)}};
    },
  });
}

async function fund(ctx,bank,registry,creator,expires) {
  const {actor} = bank;
  const wallet = account(alice), vault = account(registry);
  const allowance = async()=> (await actor.icrc2_allowance({account:wallet,spender:vault})).allowance;
  assert.equal(await allowance(),0n);
  assert.equal(await actor.icrc1_balance_of(wallet),13002n);
  // The actual treasury payment must be block five. Exercise an approval
  // and a revocation before granting only the deposit plus its pull fee.
  for (const [index,amount,expected] of [[1n,1n,0n],[2n,0n,1n],[3n,91n,0n]]) {
    const grant = await actor.icrc2_approve({spender:vault,amount,fee:[3n],
      expected_allowance:[expected],expires_at:[expires],from_subaccount:[],memo:[],created_at_time:[]});
    assert.deepEqual(grant,{Ok:index});
    assert.equal(await allowance(),amount);
  }
  const row = await creator('move_funds',1n,2,88n,3n,expires);
  assert.deepEqual([row.code,row.id,row.state,row.block.some,row.amount,row.fee],[0,1n,2,4n,88n,3n]);
  checkTransfer(await readTransfer(ctx,bank,4n,false),wallet,vault,91n,3n,vault);
  assert.equal(await allowance(),0n);
  assert.equal((await creator('wallet')).available,88n);
}

export async function market(ctx) {
  const {pic,sender,canisterId:registry,baseline:{wire:registryWire,wasmSha256}} = ctx;
  assert.equal(wasmSha256,REGISTRY);
  // Both independent callbacks may lose 65 seconds. Keep the final tip
  // current without rewinding time after submitting either operation.
  await pic.setCertifiedTime(Date.now()-140_000);
  const b = await deploy(ctx,1), a = await deploy(ctx,0);
  const {id:manager,actor} = b;
  // Limit each archive's storage to force another archive creation while
  // paying governance. An append to an existing archive can reply in one tick.
  const options = IDL.Record({node_max_memory_size_bytes:IDL.Opt(IDL.Nat64)});
  const upgrade = IDL.Variant({Upgrade:IDL.Opt(IDL.Record({change_archive_options:IDL.Opt(options)}))});
  const arg = IDL.encode([upgrade],[{Upgrade:[{change_archive_options:[{node_max_memory_size_bytes:[1700n]}]}]}]);
  const {wasm} = await verified(releases[1]);
  await pic.upgradeCanister({canisterId:manager,sender,wasm,arg});
  assert.equal(await actor.icrc1_fee(),3n);
  const height = async()=> (await actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;
  const balance = owner=>actor.icrc1_balance_of(account(owner));
  assert.equal(await height(),1n);
  // Install the timer-owning service only after setting the local clock.
  const directory = await build('../../fees-v4/target/exact/build/fees',
    'be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d');
  const {id:receiver,wire,hash} = await installPeer(ctx,'fees',directory);
  assert.equal(hash,RECEIVER);
  const image = await loadPool(await build('../../../target/candidate14/rangeswap',
    '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a'));
  assert.equal(digest(image.wasm),POOL);
  assert.equal(image.wire.configure,undefined);
  const as = who=>client(pic,registry,registryWire,who);
  const creator = as(alice), govern = as(gov), staff = as(operator);
  const policy = async price=>assert.equal(await govern('set_policy',price,true,true,bytes(operator)),0);
  const revenue = async()=> (await govern('revenue')).some;
  assert.equal(await as(sender)('configure',bytes(manager),3n,60n,bytes(gov)),0);
  assert.equal(await govern('set_token',bytes(a.id),2n,true),0);
  assert.equal(await govern('set_token',bytes(manager),3n,true),0);
  await policy(60n);
  const pool = await provision({...ctx,canisterId:registry},{a:creator,govern,staff,gov},image);
  const roles = [registry,pool,receiver,sender,gov,operator,alice,a.id,manager];
  assert.equal(new Set(roles.map(p=>p.toText())).size,roles.length);
  const expires = await deadline(pic);
  await fund(ctx,b,registry,creator,expires);
  const issue = (id,tier,price)=>creator('issue',id,bytes(a.id),bytes(manager),tier,price,expires);
  const used = await issue(2n,3000,60n);
  assert.deepEqual([used.state,(await revenue()).refundable,(await revenue()).earned],[4,60n,0n]);
  assert.equal(await govern('transfer_validate',1n,bytes(receiver),60n,3n),5);
  const created = await creator('create_pool',3n,used.ticket,[0n,1n<<32n,0n],expires);
  assert.deepEqual([created.state,(await creator('operation',2n)).state],[2,6]);
  const [entry] = await creator('pools',3,0n,32);
  assert.deepEqual([entry.id,entry.creation,entry.creator],[bytes(pool),created.creation,bytes(alice)]);
  assert.deepEqual([...entry.hash],image.hash);
  await policy(12n);
  const right = await issue(4n,500,12n);
  assert.deepEqual([right.state,right.amount,(await creator('wallet')).available],[4,12n,16n]);
  const totals = await revenue();
  assert.deepEqual([totals.free,totals.refundable,totals.earned,totals.paid,totals.pending],
    [16n,12n,60n,0n,false]);
  assert.equal(await creator('revenue'),null);

  const admin = client(pic,pool,image.wire,gov);
  const meta = await admin('metadata');
  assert.deepEqual([meta.inventory0,meta.inventory1,meta.tick,meta.mode],[0n,0n,0,1]);
  assert.deepEqual([meta.ledger0,meta.ledger1],[entry.ledger0,entry.ledger1]);
  const side = a.id.toText()<manager.toText() ? 1 : 0;
  assert.deepEqual([meta.ledger0,meta.ledger1],side ? [bytes(a.id),bytes(manager)] : [bytes(manager),bytes(a.id)]);
  assert.equal(await admin('set_mode',0),true);
  assert.equal(await admin('set_fee_receiver',bytes(receiver)),true);
  const fees = client(pic,receiver,wire,sender), foreign = client(pic,receiver,wire,alice);
  assert.equal(await fees('configure',bytes(a.id),bytes(manager),bytes(gov)),true);
  assert.equal(await fees('register',bytes(pool),meta.ledger0,meta.ledger1,3000,false,false,true),true);
  const route = await fees('route',0);
  assert.deepEqual([route.pool,route.token0,route.token1,route.active,route.listed],
    [bytes(pool),meta.ledger0,meta.ledger1,true,true]);
  assert.deepEqual((await fees('base_balances')).some,[0n,0n,2n,3n]);
  assert.equal((await fees('status')).completed,0n);
  assert.equal((await fees('info')).burn_enabled,false);
  assert.deepEqual([await balance(alice),await balance(registry),await balance(receiver),
    await balance(gov),await actor.icrc1_total_supply(),await height()],[12902n,88n,0n,0n,12990n,5n]);
  const rootKey = Uint8Array.from(await pic.getPubKey(await pic.getCanisterSubnetId(manager)));
  const pins = {pool:POOL,registry:REGISTRY,receiver:RECEIVER,ledgers:releases.map(r=>r.ledger),
    archive:b.archiveHash,manager:1};
  return {pic,registry,pool,receiver,gov,operator,alice,a,b,bank:b,manager,side,registryWire,wire,
    creator,govern,fees,foreign,pins,right,rootKey,reader:localReader(pic),height,balance,revenue};
}
