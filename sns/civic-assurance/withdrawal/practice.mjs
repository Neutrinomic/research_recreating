// Fixed local roles. Payment 1 posted with a lost reply. Payment 2 never
// posted. The practice session cannot initiate a new transfer.
import assert from 'node:assert/strict';
import {openSync} from 'node:fs';
import {ReadStream} from 'node:tty';
import {createInterface} from 'node:readline';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {launch,snapshot} from '../../civic/test/sns-rewards.mjs';
import {paid} from '../../civic/test/merge.mjs';
import {transferBatch} from '../../civic/test/launch.mjs';
import {checkClosedHistories} from '../../civic/test/cert/history.mjs';
import {DAY,UNIT} from '../../civic/test/harness.mjs';
import {withdrawalChecks} from './continue.mjs';
export {args} from '../../civic/test/harness.mjs';

const principal=hex=>Principal.fromUint8Array(Buffer.from(hex,'hex')).toText();
const amount=n=>String(n/UNIT)+'.'+String(n%UNIT).padStart(8,'0')+' CIV';
const interactive=process.env.CIVIC_EXIT_PRACTICE==='1';
const help='status   review 1   check 1 LIMIT   review 2   check 2 LIMIT   quit';
async function session(ctx) {
  assert.ok(!ctx.baseline.wire.seed_neurons);
  const env=await launch(ctx,{count:4});
  const {config:c,buyers:[a,b,d,f],id,pic,sender,read,as,advance,balance,supply}=env;
  const row=async who=>(await read('get_neuron',id(who))).some;
  const stop=canisterId=>pic.stopCanister({canisterId,sender});
  const start=canisterId=>pic.startCanister({canisterId,sender});
  const poll=await env.publish(b);
  for(const buyer of [a,d,f]) {
    if((await env.proposal(poll)).status==='Open') await as(buyer,'vote',poll,false);
  }
  assert.equal((await row(b)).fees,UNIT);
  for(const buyer of [a,b,d]) await as(buyer,'start_dissolving');
  await advance(366n*DAY);
  await paid(env,await as(d,'disburse'));
  const client=[a,b].map(owner=>withdrawalChecks(env,owner,id(owner)));
  const treasury=await balance(c.token,c.governance);
  const old=(await row(a)).stake;
  await stop(c.token);
  const x=await as(a,'disburse_neuron',id(a),{some:5n*UNIT},0n,null);
  const y=await as(b,'disburse_neuron',id(b),null,0n,null);
  for(const run of [x,y]) await paid(env,run,'Blocked');
  await assert.rejects(client[0].review(),/Wait/);
  await stop(c.governance);
  const saved=await snapshot(env,'take_canister_snapshot');
  const [{id:point}]=IDL.decode([IDL.Record({id:IDL.Vec(IDL.Nat8)})],saved);
  await start(c.token);
  await start(c.governance);
  await advance(360n);
  await read('resume_payment',x);
  const original=(await paid(env,x)).block.some;
  await stop(c.governance);
  await snapshot(env,'load_canister_snapshot',point);
  await snapshot(env,'delete_canister_snapshot',point);
  await start(c.governance);
  await advance(DAY);
  const count=interactive?400:10000;
  for(let i=0;i<count;i+=40)
    await transferBatch(pic,Array.from({length:40},(_,k)=>[c.token,d,f,[],1n+BigInt(i+k),c.token_fee]));
  const issued=await supply();
  assert.equal(await balance(c.token,a),5n*UNIT-c.token_fee);
  let selected=null;
  async function act(line) {
    const input=line.trim(),prior=selected;
    selected=null;
    if(input==='status') {
      for(const [i,run] of [x,y].entries()) {
        const owner=[a,b][i];
        const exit=(await read('neuron_exit',id(owner))).some;
        const payment=(await read('payment_status',run)).some;
        const n=await row(owner);
        console.log('Member '+(i+1)+'   '+exit.stage+'   Execution '+run+'   Operation '+exit.operation_id+
          '   '+payment.status+'   Wallet '+amount(await balance(c.token,owner))+'   Fee debt '+amount(n.fees));
      }
      return;
    }
    const review=/^review ([12])$/.exec(input);
    if(review) {
      const i=Number(review[1])-1;
      const row=await client[i].review();
      console.log('Member '+(i+1)+'   '+row.stage+'   Neuron '+row.seat+'   Generation '+row.generation+
        '   Execution '+row.execution+'   Operation '+row.operation+'\nGross '+amount(row.gross)+
        '   Transfer fee '+amount(row.fee)+'   Net '+amount(row.net)+
        '\nLedger '+principal(row.ledger)+'   Recipient '+principal(row.recipient)+'   Subaccount '+(row.sub||'default'));
      if(row.stage==='Fees') console.log('Fee payment to governance. The member payout needs a separate instruction.');
      console.log('Check this original payment only. Choose a limit from 1 to 128 ledger checks.');
      selected={i,row};
      return row;
    }
    const run=/^check ([12]) ([1-9][0-9]{0,2})$/.exec(input);
    if(!run) throw Error(help);
    const i=Number(run[1])-1;
    if(!prior||prior.i!==i) throw Error('Review this member’s payment first.');
    const reply=await client[i].check(prior.row,Number(run[2]),({calls})=>{
      if(calls%16===0) console.log(calls+' checks finished. The original payment is still held.');
    });
    // The verified ledger result precedes the final Takt accounting step.
    // Wait for that execution before reporting a completed member outcome.
    if(reply.status!=='Scanning') {
      const expected=reply.status==='Receipt'?'Confirmed':'Declined';
      try {
        const terminal=await paid(env,prior.row.execution,expected);
        if(terminal.operation_id!==reply.operation||
           (expected==='Confirmed'&&terminal.block?.some!==reply.block))
          throw Error('Unexpected terminal payment.');
      } catch {
        throw Error('Ledger check finished. Check status for execution '+prior.row.execution+
          ' before making any new request. The final accounting step is unconfirmed.');
      }
    }
    if(reply.status==='Receipt') {
      console.log('Original '+(prior.row.stage==='Fees'?'fee':'withdrawal')+' found at block '+reply.block+'. No new transfer.');
    } else if(reply.status==='Released') {
      console.log('No posting found. Hold released. '+(prior.row.stage==='Fees'?'The fee remains due. ':'')+
        'Review the balance and terms before a new request.');
    } else console.log('Still held. Review again to continue at the saved position.');
    return reply;
  }
  return {act,env,x,y,issued,original,old,treasury};
}

export async function seed(ctx) {
  const {act,env,x,y,issued,original,old,treasury}=await session(ctx);
  if(interactive) {
    console.log('Disposable PocketIC withdrawal practice. Test assets only.\n'+help);
    await act('status');
    const input=new ReadStream(openSync('/dev/tty','r'));
    const term=createInterface({input,output:process.stdout,terminal:true,prompt:'withdrawal > '});
    try {
      term.prompt();
      for await(const line of term) {
        if(line.trim()==='quit') break;
        try{await act(line)}catch(e){console.log(e.message)}
        term.prompt();
      }
    } finally {term.close();input.destroy()}
    return {local:true};
  }
  const {config:c,buyers:[a,b],id,pic,sender,read,balance,supply}=env;
  await act('status');
  const first=await act('review 1');
  assert.equal(first.gross,5n*UNIT);
  await assert.rejects(act('check 2 4'),/Review/);
  await assert.rejects(act('check 1 4'),/Review/);
  assert.equal((await act('review 2')).stage,'Fees');
  await act('status');
  await assert.rejects(act('check 2 4'),/Review/);
  await act('review 2');
  await assert.rejects(act('check 2 129'),/limit/);
  await act('review 2');
  const initial=await act('check 2 1');
  assert.equal(initial.status,'Scanning');
  assert.equal(initial.calls,1);
  await assert.rejects(act('check 2 1'),/Review/);
  await act('review 2');
  await pic.stopCanister({canisterId:c.token,sender});
  await assert.rejects(act('check 2 128'),/unavailable/);
  await pic.startCanister({canisterId:c.token,sender});
  await assert.rejects(act('check 2 128'),/Review/);
  await act('review 2');
  const absent=await act('check 2 128');
  assert.equal(absent.status,'Released');
  assert.equal(absent.calls,78);
  await paid(env,y,'Declined');
  assert.equal((await read('get_neuron',id(b))).some.fees,UNIT);
  assert.equal(await balance(c.token,c.governance),treasury);
  await act('review 1');
  const posted=await act('check 1 128');
  assert.equal(posted.calls,79);
  assert.equal(posted.status,'Receipt');
  assert.equal(posted.block,original);
  assert.equal((await paid(env,x)).block.some,original);
  assert.equal(await balance(c.token,a),5n*UNIT-c.token_fee);
  assert.equal((await read('get_neuron',id(a))).some.stake,old-5n*UNIT);
  assert.equal(await supply(),issued);
  for(const chain of [1,3]) assert.equal((await read('history_capacity',chain)).some.reserved,0n);
  for(const member of [1,2]) await assert.rejects(act('review '+member),/Review/);
  await act('status');
  await checkClosedHistories(env,ctx.baseline,[['governance',1],['governance',3]]);
  console.log('Verified owner batches. Original debit credited after 79 checks. Fee debt preserved after 1 + 78 checks and a ledger interruption.');
  return {posted,absent};
}
