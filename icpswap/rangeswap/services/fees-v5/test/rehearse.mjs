import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import {Principal} from '@icp-sdk/core/principal';
import {bytes,client} from '../../registry/test/wallet.mjs';
import {activeMarket} from './registry.mjs';
export {args} from '../../../test/chunked.mjs';

const named = name => Principal.selfAuthenticating(new TextEncoder().encode('fees/' + name));
const account = (owner, subaccount = []) => ({owner,subaccount});
export const nextBlock = async token =>
  (await token.actor.icrc3_get_blocks([{start:0n,length:1n}])).log_length;

// All receiver tests begin with an empty registry-created pool. Only
// controller methods use governance. Funding and minting use a separate LP.
export async function openMarket(ctx) {
  const market=await activeMarket(ctx);
  const {gov,pool,id,wire,bank,token}=market;
  const admin=client(ctx.pic,id,wire,gov);
  const meta=await pool('metadata');
  assert.deepEqual([meta.inventory0,meta.inventory1],[0n,0n]);
  assert.equal(await admin('set_mode',0),true);
  const [a,b]=[bank,token].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  assert.deepEqual([...meta.ledger0],[...bytes(a.id)]);
  assert.deepEqual([...meta.ledger1],[...bytes(b.id)]);
  const asPoolOwner=(name,...args)=>['set_fee_receiver','set_mode'].includes(name)
    ? admin(name,...args) : pool(name,...args);
  return {...market,a:{...a,actor:a.admin},b:{...b,actor:b.admin},asPoolOwner};
}

export async function fundMarket(ctx,{a,b,pool,asPoolOwner:invoke},amount0,amount1,liquidity) {
  const {sender,pic}=ctx;
  const guest=Principal.anonymous();
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  const fee0=await a.actor.icrc1_fee(),fee1=await b.actor.icrc1_fee();
  const terms={fee0,fee1,expires,subaccount:[]};
  const settled=async id=>{
    for(let i=0;i<60;i++){
      const row=await invoke('operation',id);
      if(row.settled) return row;
      await pic.tick(2);
    }
    assert.fail('pool permission or receipt error on '+id);
  };
  for (const [token,id,fee,amount] of [[a,1n,fee0,amount0],[b,2n,fee1,amount1]]) {
    const before=await token.balance(sender);
    await token.actor.mint(account(sender),amount+2n*fee);
    const approved=await token.actor.icrc2_approve({spender:account(pool),fee:[fee],amount:amount+fee,
      from_subaccount:[],expected_allowance:[0n],expires_at:[expires],memo:[],created_at_time:[]});
    assert.ok('Ok' in approved);
    assert.equal(await invoke('submit',{...terms,id,amount,route:4,zero_for_one:id===1n,partial:false,minimum:0n}),0);
    assert.equal((await settled(id)).funding.state,4);
    assert.equal(await token.balance(sender),before);
    assert.equal((await token.actor.icrc2_allowance({account:account(sender),spender:account(pool)})).allowance,0n);
  }
  const perSide=amount0<amount1?amount0:amount1;
  const position={...terms,id:3n,position:0n,op:1,lower:-60,upper:60,desired0:perSide,desired1:perSide,
    liquidity:[liquidity],minimum0:0n,minimum1:0n,other:bytes(guest),limit:0,order:0n};
  assert.equal(await invoke('liquidity',position),0);
  await settled(3n);
  const {inventory0,inventory1}=await invoke('metadata');
  assert.ok(inventory0>0n && inventory1>0n);
  return {terms,position,settled};
}

export async function fixture(ctx) {
  const {a,b,id:pool,asPoolOwner}=await openMarket(ctx);
  assert.deepEqual([a.fee,b.fee],[2n,3n]);
  const peers={a,b,pool,asPoolOwner};
  await fundMarket(ctx,peers,2996n,2996n,1000000n);
  assert.deepEqual([await a.balance(pool),await b.balance(pool)],[2996n,2996n]);
  return peers;
}

export async function seed(ctx) {
  const {pic,canisterId:self,baseline,call,callAs}=ctx;
  const invoke=(name,...args)=>call(baseline,name,...args);
  const {a,b,pool,asPoolOwner}=await fixture(ctx);
  const gov=named('governance'),ics=named('ics'),guest=named('guest');
  await assert.rejects(callAs(guest,baseline,'configure',bytes(b.id),bytes(ics),bytes(gov)),/controller required/);
  assert.equal(await invoke('configure',bytes(b.id),bytes(ics),bytes(gov)),true);
  assert.equal(await invoke('configure',bytes(b.id),bytes(ics),bytes(gov)),false);
  const register=allowance=>invoke('register',bytes(pool),bytes(a.id),bytes(b.id),3000,allowance,false,true);
  assert.equal(await register(false),true);
  const status=()=>invoke('status');
  const initial=await status();
  assert.equal(initial.policy.automatic,false);
  assert.equal(await invoke('set_policy',{...initial.policy,slippage:5001}),false);
  assert.equal(await invoke('set_policy',{...initial.policy,max_age:1800n}),false);
  const next=()=>invoke('advance');
  const run=async (id) => {
    for(let i=0;i<30;i++){
      const s=await status();
      if(s.completed>=id) return (await invoke('logs',id-1n,1))[0];
      await next();
      await pic.tick(3);
    }
    assert.fail('receiver command stuck '+inspect(await status(),{depth:null}));
  };
  const submit=(nonce,kind,side=0,amount=0n,choice=0,value=0n,recipient=gov)=>
    invoke('request',nonce,kind,0,side,amount,choice,value,bytes(recipient));
  // Capture an eligible price even with no accrued revenue. Exclude all
  // other force actions while a claim cycle owns the receiver.
  assert.equal(await invoke('start',false),true);
  assert.equal(await submit(1n,4),false);
  assert.equal(await invoke('start',true),false);
  assert.equal(await register(true),false);
  assert.equal((await run(1n)).code,1);
  assert.equal((await run(2n)).code,1);
  await next();
  assert.equal((await status()).phase,2);
  assert.ok((await invoke('route',0)).sampled>0n);
  await a.actor.mint(account(self),100n);
  const firstDebit=await nextBlock(a), firstPayout=await nextBlock(b);
  assert.ok(firstDebit>0n && firstPayout>0n);
  await a.actor.set_fault(2);
  await next();
  assert.equal(await a.balance(self),100n);
  await pic.advanceTime(1_801_000);
  await next();
  const staged=await status();
  assert.equal(staged.active.stage,2,inspect(staged,{depth:null}));
  assert.equal(staged.active.wallet_ok,false);
  assert.equal(await a.balance(self),0n);
  assert.equal(await invoke('confirm_transfer',2n,firstDebit),false);
  assert.equal(await invoke('confirm_transfer',3n,firstDebit-1n),false);
  assert.equal(await invoke('confirm_transfer',3n,firstDebit),true);
  assert.equal(await invoke('confirm_transfer',3n,firstDebit),false);
  assert.equal((await status()).active.wallet_ok,true);
  assert.equal((await status()).active.wallet_block,firstDebit);
  await b.actor.set_fault(2);
  const first=await run(3n);
  assert.equal(first.code,0,inspect(first));
  assert.deepEqual([first.sent_amount,first.quoted_input,first.deposited,first.staged_residual],[98n,96n,94n,2n]);
  assert.ok(first.minimum>0n && first.output>=first.minimum);
  assert.equal(first.paid,first.output-3n);
  assert.equal(first.payout_block,firstPayout);
  assert.equal(await a.balance(pool),2996n+94n);
  assert.equal(await b.balance(pool),2996n-first.output);
  assert.equal(await b.balance(self),first.paid);
  assert.equal(await nextBlock(a),firstDebit+2n);
  await next();
  assert.equal((await status()).phase,0);
  assert.equal(await invoke('start',false),false);
  const measured=await invoke('balances',0,0);
  assert.deepEqual(measured.some,[0n,2n,0n,2n]);

  // Sweep a stranded staged balance, claim the resulting pool credit.
  const sub=new Uint8Array(32);
  sub[0]=bytes(self).length;sub.set(bytes(self),1);
  await a.actor.mint(account(pool,[sub]),50n);
  assert.equal(await submit(1n,5),true);
  assert.equal((await run(4n)).deposited,50n);
  assert.equal(await submit(1n,1),false);
  assert.equal(await submit(2n,1),true);
  const claimed=await run(5n);
  assert.equal(claimed.paid,48n);
  assert.equal(await a.balance(self),48n);
  assert.deepEqual((await invoke('balances',0,0)).some,[48n,0n,0n,2n]);

  // The approval path budgets four fees,
  // grants exactly the requested pull plus its transfer fee and leaves no grant.
  assert.equal(await register(true),true);
  await a.actor.mint(account(self),52n);
  assert.equal(await asPoolOwner('set_mode',1),true);
  assert.equal(await submit(3n,2,0,0n,2,0n),true);
  assert.equal((await run(6n)).code,2);
  assert.equal(await a.balance(self),100n);
  assert.equal(await asPoolOwner('set_mode',0),true);
  assert.equal(await submit(4n,2,0,0n,1,500n),true);
  const approved=await run(7n);
  assert.equal(approved.code,0,inspect(approved));
  assert.equal(approved.allowance,true);
  assert.deepEqual([approved.sent_amount,approved.deposited,approved.staged_residual],[94n,92n,0n]);
  assert.equal((await a.actor.icrc2_allowance({account:account(self),spender:account(pool)})).allowance,0n);
  assert.equal(await a.balance(self),4n);

  // A refusal retains all funds. A later manual transfer pays net once.
  await b.actor.set_fault(1);
  const available=await b.balance(self);
  assert.equal(await submit(5n,4,1),true);
  assert.equal((await run(8n)).code,4);
  assert.equal(await b.balance(self),available);
  assert.equal(await submit(6n,4,1),true);
  assert.equal((await run(9n)).paid,available-3n);
  assert.equal(await b.balance(self),0n);
  assert.equal(await b.balance(gov),available-3n);
  assert.equal(await submit(6n,4,1),false);
  assert.equal((await invoke('logs',0n,32)).length,9);
  return {gov,available,a};
}
