// Local PocketIC scenario only. This file never creates an agent for a public subnet.
// The harness allocates every peer and checks each installation before the first bid.
import assert from 'node:assert/strict';
import {asPatch,printProfile,verifyReview} from './metadata.mjs';
import {createHash} from 'node:crypto';
import {openSync} from 'node:fs';
import {ReadStream} from 'node:tty';
import {createInterface} from 'node:readline';
import {args as installArgs, setup, DAY, UNIT} from '../test/harness.mjs';
import {ballotNote, thresholds, timeline, utc} from './ballot-guide.mjs';
import {rewardJourney} from './reward-journey.mjs';
import {help as permissionHelp,permissionTools} from './permissions.mjs';
import {indexHelp,showIndex} from './index.mjs';
import {help as neuronHelp, subaccount, neuronTools, number as uint, withdrawalNote, lockNote} from './neurons.mjs';
import {key as principalKey, waitForSettlements} from '../test/launch.mjs';
// The interactive demo never changes an existing ledger's minting account.
// Setting CIVIC_REWARDS=1 opts this new, disposable launch into daily awards.
const rewards = process.env.CIVIC_REWARDS==='1' ? {
  round_duration_seconds:DAY, reward_rate_transition_duration_seconds:0n,
  initial_reward_rate_basis_points:500n, final_reward_rate_basis_points:500n,
} : null;
export const args = ctx => installArgs(ctx,rewards);

const YEAR = 365n*DAY + DAY/4n;
const amount = text => {
  if (!/^\d{1,8}(?:\.\d{1,8})?$/.test(text)) throw Error('Use up to eight decimal places');
  const [whole, fraction=''] = text.split('.');
  return BigInt(whole)*UNIT + BigInt(fraction.padEnd(8,'0'));
};
const fmt = value => String(value / UNIT) + '.' + String(value % UNIT).padStart(8,'0');
const hash = data => new Uint8Array(createHash('sha256').update(data).digest());
const choice = text => {
  if (!['yes','no'].includes(text)) throw Error('Choose yes or no');
  return text === 'yes';
};
const basicHelp = [
  'Local members 1–4 each have one locked neuron. Member 5 starts without one.',
  'sale                    Show the automatic launch and settlement result',
  'custody                 Check the registered app and its current controllers',
  'show                    Show wallets, staking accounts, fees, voting power and signers',
  'use 1                   Switch the simulated caller (1–5)',
  'motion Buy more storage  Start a motion with your own Yes vote',
  'grant 5 25              Propose a CIV grant to member 5, including the fee',
  'grant_icp 5 0.1         Propose a test ICP grant, including the ledger fee',
  'fee 2                   Propose a 2 CIV rejection fee for future proposals',
  'upgrade                 Propose the prepared app upgrade',
  'vote 1 yes              Cast your vote on proposal 1 (yes or no)',
  'key 3                   Let member 3 cast your motion votes only',
  'vote_motion 2 5 yes     Vote on motion 2 as member 5’s signer (yes or no)',
  'revoke                  Remove your signer. A vote already cast is final.',
  'polls [after ID]        List proposals, deadlines and available actions',
  'poll 1                  Check thresholds, costs, recipient and your frozen ballot',
  'publish 1               Finish preparing the voter roll without finalizing',
  'days 6                  Advance the PocketIC clock by six days',
  'close 1                 Finalize a proposal after the deadline',
  'execute 1               Execute a grant, fee change or upgrade after the timelock',
  'resume_upgrade 1        Check the registered app and reconcile a pending upgrade',
  'stake 12                Deposit and claim 12 CIV for a new one-year neuron',
  'claim 12                Lock an existing 12 CIV balance for one year without sending again',
  'refund_unstaked 2       Return an existing 2 CIV balance less the ledger fee after exit',
  '                        Both commands check the full balance locally. Governance uses its own fresh read.',
  'top_up 2                Add 2 CIV to your locked stake. A deposit costs 0.0001 CIV.',
  'extend 2                Increase your dissolve delay to two years (whole years 1–8)',
  'dissolve                Start countdown and lose the age bonus immediately',
  'stop | exit             Stop an active countdown or withdraw after unlock',
  'clock                   Show the current simulated time and Unix second',
  'help | quit             Print the commands or discard this simulation',
].join('\n');

export async function seed(ctx) {
  const env = await setup(ctx, {count:4,rewards});
  const multi=Boolean(ctx.baseline.wire.my_neurons);
  const profiles=Boolean(ctx.baseline.wire.get_metadata);
  const permissions=Boolean(ctx.baseline.wire.add_neuron_permissions);
  const indexed=Boolean(ctx.baseline.wire.token_index);
  const help=(indexed?indexHelp+'\n\n':'')+(multi ? basicHelp+'\n\n'+neuronHelp : basicHelp)+
    (permissions?'\n\n'+permissionHelp:'')+
    (profiles?'\nprofile                 Review the public DAO profile before proposing edits.'+
      '\nprofile_edit {"name":"Civic Garden"}   Propose name, description, url or logo changes.'+
      '\n                        Use poll ID before voting or executing a profile change.':'')+
    (ctx.baseline.wire.set_dissolve_timestamp?
      '\ntarget UNIX_SECOND      Increase the lock to this time offset. Fixed locks stay fixed.':'')+
    (ctx.baseline.wire.increase_dissolve_delay?
      '\nincrease SECONDS        Add to an active lock. A running countdown keeps running.'+
      '\nrelock SECONDS          Fix an unlocked stake again. Use dissolve to start the new countdown.'+
      '\n                        Both cap at eight years. Check show before repeating a command.':'');
  const {config:c, buyers, outsider, call, pic, transfer, balance, advance} = env;
  const members = [...buyers, outsider];
  const who = n => {
    if (!/^[1-5]$/.test(n)) throw Error('Choose a local member from 1 through 5');
    return members[Number(n)-1];
  };
  let actor = buyers[0];
  const gov = (...args) => call('governance',actor,...args);
  const swap = (...args) => call('swap',actor,...args);
  const member = async owner => (await gov('member',owner))?.some;
  const staking = async owner => {
    const sub=await gov('staking_account',owner);
    return {sub, balance:await balance(c.token,c.governance,sub)};
  };
  const motionKey = async owner => {
    const n = await member(owner);
    if (!n) throw Error('This member has no neuron');
    return {id:n.id, ...(await gov('motion_key',n.id)).some};
  };
  async function escrow(owner) {
    const sub=await swap('deposit_subaccount',owner);
    const escrow=await balance(c.icp,c.swap,sub);
    const {accepted}=await swap('buyer',owner);
    console.log('Escrow '+fmt(escrow)+' test ICP   Accepted bid '+fmt(accepted)+' test ICP');
    return {escrow,accepted};
  }
  const sale = async () => {
    const s = await swap('sale');
    if(ctx.baseline.wire.residue_execution) {
      const execution=(await swap('residue_execution'))?.some;
      if(execution) console.log('Swap residue execution '+execution+'   '+(await swap('payment_status',execution)).some.status);
    }
    const live = (await gov('stats')).live;
    console.log('Sale '+s.phase+'  ·  '+fmt(s.raised)+' test ICP  ·  '+s.settled+'/'+s.buyers+
      ' buyers settled  ·  Governance '+(live?'live':'waiting'));
    await escrow(actor);
    if (s.phase==='Open') console.log('Only the buyer can confirm a deposit. Only the accepted bid counts.');
  };
  const now=async()=>BigInt(Math.floor(await pic.getTime()/1000));
  const reviews=new Map(), profileVersions=new Map();
  const reviewKey=id=>principalKey(actor)+'/'+id;
  const reviewed=id=>{
    const digest=reviews.get(reviewKey(id));
    if(!digest)throw Error('Use poll '+id+' to review the profile change first.');
    return digest;
  };
  const lookup=profiles?'decision':'proposal';
  const status = async (id, inspect=false, seat) => {
    const p=(await gov(lookup,id))?.some;
    if (!p) throw Error('Unknown proposal');
    console.log('#'+id+'  '+p.title+'  ·  '+p.status+'  ·  Yes '+fmt(p.yes)+' / No '+fmt(p.no)+' voting power');
    const rewardEnd=rewards && p.status!=='Open'?(await gov('reward_vote_deadline',id))?.some:0n;
    if(inspect) {
      const t=await now(), action=p.action.value;
      let stale=false;
      if(p.action.tag==='ManageSnsMetadata'){
        const review=(await gov('metadata_patch',id))?.some;
        if(!review)throw Error('Profile patch unavailable.');
        const digest=verifyReview(id,p,review);
        console.log('Proposed profile fields at revision '+review.patch.revision);
        printProfile(review.patch,true);
        console.log('Reviewed digest '+Buffer.from(digest).toString('hex'));
        if(review.conflict && ['Building','Open','Adopted'].includes(p.status)){
          console.log('A field changed after submission. This edit cannot execute.');
          stale=true;
        }
        reviews.set(reviewKey(id),digest);
      }else if(p.action.tag==='Grant') {
        const asset=action.icp?' ICP':' CIV', fee=action.icp?c.icp_fee:c.token_fee;
        const ix=members.findIndex(m=>principalKey(m)===principalKey(action.recipient));
        console.log('Grant to '+(ix<0?principalKey(action.recipient):'member '+(ix+1))+
          '   Gross '+fmt(action.gross)+asset+'   Net '+fmt(action.gross-fee)+asset+' after the ledger fee.');
        const book=await gov('budget',action.icp);
        const remaining=await balance(action.icp?c.icp:c.token,c.governance);
        console.log('Treasury balance '+fmt(remaining)+asset+'   Opening balance '+fmt(book.opening)+asset+
          '   Seven-day limit '+fmt(book.limit)+asset+'   Spent '+fmt(book.spent)+'   Reserved '+fmt(book.reserved));
        console.log('The 5% single-grant and 10% weekly limits use the opening treasury balance.');
        if(ctx.baseline.wire.role) console.log('Voting does not reserve funds. Earlier unused approvals have priority when the same treasury cannot cover both.');
        const grant=(await gov('grant',id))?.some;
        if(grant) console.log('Grant '+grant.status+'   Execution '+grant.execution+
          (grant.block?'   Ledger block '+grant.block.some:'   Use payment '+grant.execution+' to check the receipt.'));
      } else if(p.action.tag==='Upgrade') {
        console.log('App '+principalKey(action.app)+'   Expected module '+principalKey(action.old_hash)+
          '   Replacement '+principalKey(action.new_hash)+'   Arguments '+principalKey(action.args_hash));
        const job=(await call('root',actor,'upgrade_job',id))?.some;
        const blocked=job && ctx.baseline.wire.upgrade_blocked && await call('root',actor,'upgrade_blocked',id);
        if(job) console.log('Root execution '+job.execution+'   '+job.status+(blocked?'   Blocked':'')+
          (p.status==='Adopted'?'   Check progress with resume_upgrade '+id+'.':''));
      } else if(p.action.tag==='ChangeFee') {
        stale=p.status==='Adopted' && action.revision!==(await gov('stats')).revision;
        console.log('Proposed rejection fee '+fmt(action.fee)+' CIV at policy revision '+action.revision+'.');
      }
      console.log('Proposer neuron '+p.proposer+'   Rejection fee '+fmt(p.fee)+' CIV');
      const next=stale?(p.action.tag==='ChangeFee'?'Policy revision changed. This fee proposal cannot execute.':''):timeline(p,t);
      if(next) console.log(next);
      if(p.status==='Open') {
        console.log('Total eligible power '+fmt(p.total)+'   Uncast '+fmt(p.total-p.yes-p.no));
        console.log('Adoption requires Yes votes with');
        for(const [met,rule] of thresholds(p)) console.log('  '+(met?'Met':'Needed')+'   '+rule);
      }
      const n=seat??await member(actor);
      if(n) {
        const [ballot]=await gov('ballots',id,n.id-1n,1);
        console.log('Neuron '+n.id+'   '+ballotNote(p,ballot,t,rewardEnd)+(ballot?'   Frozen power '+fmt(ballot.power):''));
      } else console.log('This member has no primary neuron.');
    }
    if(rewards) {
      const deadline=rewardEnd;
      if(deadline && deadline>await now())
        console.log('The decision is final. Remaining ballots count for rewards until '+new Date(Number(deadline)*1000).toISOString());
    }
    return p;
  };
  async function publish(id) {
    // A series of splits can put the roll over one page. Refresh the
    // cursor after each page and after cancellation at the timeout.
    for(;;) {
      const p=(await gov(lookup,id))?.some;
      if(!p) throw Error('Unknown proposal');
      if(p.status!=='Building') return;
      try { await gov('continue_roll',id,p.cursor); }
      catch(e) {
        if((await gov(lookup,id))?.some?.status!=='Cancelled') throw e;
      }
    }
  }
  async function paid(id) {
    for(let i=0;i<200;i++) {
      const row = (await gov('payment_status',id)).some;
      if(row.status==='Confirmed'){
        const receipt = (await gov('payment',row.operation_id)).some;
        assert.equal(receipt.block.some,row.block.some);
        const ledger=principalKey(receipt.ledger);
        const unit=ledger===principalKey(c.token)?'CIV':ledger===principalKey(c.icp)?'test ICP':ledger;
        console.log('Execution '+id+'   Confirmed '+unit+' payment '+row.operation_id+' at block '+row.block.some);
        return;
      }
      if(row.status!=='Pending') throw Error('Payment '+id+' is '+row.status+' at '+row.stage+
        (row.status==='Blocked'?'. Check payment '+id+' before using resume or reconcile.':''));
      await pic.tick(2);
    }
    throw Error('Payment '+id+' still pending. Inspect its receipt before retrying.');
  }
  const rights=permissionTools({gov,members,who,choice,fmt,amount,reviewed,publish,status,paid});
  const tools=neuronTools({env,gov,wire:ctx.baseline.wire,stageReceipt:Boolean(ctx.baseline.wire.disburse_neuron_with_receipt),actor:()=>actor,members,member,who,fmt,amount,paid,choice,status});
  if(ctx.baseline.wire.role) {
    for(const name of ['swap','root','governance']) assert.equal(await call(name,actor,'role'),name);
  }
  if (ctx.baseline.wire.app_custody) {
    const custody = (await call('root',actor,'app_custody',env.app)).some;
    assert.equal(custody.status,'Secured');
    assert.equal((await swap('sale')).phase,'Pending');
    console.log('Root is the sole controller of the registered app. The sale has not opened yet.');
  }
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await swap('deposit_subaccount',buyer),3n*UNIT);
    if (buyer===actor) {
      console.log('Before confirmation, the deposit does not count toward the raise. Only the buyer can confirm it.');
      assert.deepEqual(await escrow(buyer),{escrow:3n*UNIT,accepted:0n});
    }
    assert.equal(await call('swap',buyer,'confirm_bid'),3n*UNIT);
    if (buyer===actor) assert.deepEqual(await escrow(buyer),{escrow:3n*UNIT,accepted:3n*UNIT});
  }
  // Let the timer close the capped sale, then verify every settlement before
  // the next wake. These advances use PocketIC time.
  assert.equal((await swap('sale')).raised,c.cap);
  await advance(61n);
  await pic.tick(4);
  assert.equal((await swap('sale')).phase,'Committed');
  const ids = await Promise.all(buyers.map(async owner => (await swap('buyer', owner)).execution.some));
  await waitForSettlements(pic,swap,buyers,ids);
  assert.equal((await swap('sale')).settled,BigInt(buyers.length));
  await advance(61n);
  for(let turn=0;turn<100 && (await swap('sale')).phase!=='Live';turn++) await pic.tick(2);
  assert.equal((await swap('sale')).phase,'Live');
  assert.equal((await gov('stats')).live,true);
  await env.handover();
  const argsBytes=new Uint8Array();
  const spec={app:env.app,old_hash:hash(env.wasm),new_hash:hash(env.candidate),args_hash:hash(argsBytes)};
  console.log('PocketIC only. The sale reached its cap. The timer closed it and activated governance.');
  await sale();
  if(multi) console.log(rewards ? 'Daily voting rewards at a 5% annual test rate.' :
    'Fixed supply. Use CIVIC_REWARDS=1 for a new launch with voting rewards.');
  const arity=new Map();
  for(const [count,list] of [
    [0,'help show clock profile sale custody rewards maturity upgrade revoke dissolve stop exit collect settle'],
    [1,'use fee key follow days close publish execute stake claim refund_unstaked top_up extend increase relock target stake_maturity merge recover_merge recover_exit auto_stake resume resume_upgrade poll payment split_status'],
    [2,'grant grant_icp vote split reconcile'],
    [3,'vote_as vote_motion'],
  ]) for (const name of list.split(' ')) arity.set(name,count);
  async function lockStatus(seat) {
    const n=seat?(await gov('get_neuron',seat.id)).some:await member(actor);
    console.log('Neuron '+n.id+(n.unlock?'   Countdown ends '+utc(n.unlock):
      '   Fixed lock '+n.delay+' seconds. Use dissolve to begin the countdown.'));
  }
  async function command(line) {
    const rest=line.trim().split(/\s+/);
    let op=rest.shift(), seat;
    if(indexed && ['directory','history','stake_history','subaccounts'].includes(op))
      return showIndex(env,actor,op,rest,{who,fmt,uint,subaccount});
    if(permissions && rights.handles(op))return rights.run(op,rest);
    if(op==='on') {
      if(!multi) throw Error('This Civic build only supports the primary neuron');
      const id=rest.shift();
      op=rest.shift();
      seat=await tools.selected(id,op);
    }
    if(op==='maturity' && rest.length) throw Error('Use on '+rest[0]+' maturity to inspect a child. No action taken.');
    if(['polls','mine'].includes(op) && rest.length>1) throw Error('Use '+op+' with one optional cursor. No action taken.');
    if(op==='wallet' && ![1,2].includes(rest.length)) throw Error('Use wallet MEMBER [SUBACCOUNT]. No action taken.');
    if(['withdraw','cash'].includes(op) && (rest.length<1 || rest.length>3))
      throw Error('Choose an amount and optional member and subaccount. No action taken.');
    if(arity.has(op) && arity.get(op)!==rest.length)
      throw Error('Expected '+arity.get(op)+' arguments for '+op+'. No action taken. See help.');
    const [a,b,vote]=rest;
    const submit=async(title,action)=>{
      const id=seat ? await gov('propose_neuron',seat.id,title,action) : await gov('propose',title,action);
      await publish(id);
      await status(id);
    };
    switch(op) {
      case '': break;
      case 'help': console.log(help); break;
      case 'use': actor=who(a); break;
      case 'sale': await sale(); break;
      case 'custody': {
        if(!ctx.baseline.wire.app_custody) throw Error('Legacy launch. No recorded custody handoff.');
        const record=(await call('root',actor,'app_custody',env.app)).some;
        console.log('App '+env.app.toText()+'   '+record.status+'   Registered root '+c.root.toText());
        console.log('Current controllers '+(await pic.getControllers(env.app)).map(p=>p.toText()).join(', '));
        break;
      }
      case 'clock': {
        const t=await now();
        console.log('Local clock '+utc(t)+'   Unix second '+t);
        break;
      }
      case 'show': {
        const policy=await gov('stats');
        console.log('Rejection fee '+fmt(policy.fee)+' CIV   Policy revision '+policy.revision);
        if(ctx.baseline.wire.ballot_capacity) {
          const capacity=await gov('ballot_capacity');
          const maxRolls=policy.neurons?capacity.remaining/policy.neurons:0n;
          console.log('Open proposals '+policy.open+'/16   Neuron seats allocated '+policy.neurons+
            '/10000   At most '+maxRolls+' more rolls at this size before the ballot limit.');
          if(maxRolls<16n) console.log('Ballot history is nearly full. Closed votes still count toward this limit.');
        }
        for(const [i,owner] of members.entries()) {
          const n=await member(owner);
          const account=await staking(owner);
          const power=n ? await gov('voting_power',n.id) : 0n;
          const motionPower=n && ctx.baseline.wire.motion_voting_power ? await gov('motion_voting_power',n.id) : power;
          const exit=multi && n?.withdrawing ? (await call('governance',owner,'neuron_exit',n.id))?.some:
            (ctx.baseline.wire.recover_withdrawal && !n?.stake ? (await gov('stake_exit',owner))?.some:null);
          const state=lockNote(n,await now())+withdrawalNote(n,exit);
          const signer=n && (await gov('motion_key',n.id)).some.principal?.some;
          const number=signer && members.findIndex(m=>principalKey(m)===principalKey(signer))+1;
          console.log((actor===owner?'* ':'  ')+(i+1)+'   Wallet '+fmt(await balance(c.token,owner))+
            ' CIV   Primary stake '+fmt(n?.stake??0n)+' CIV'+state+(number?'   Motion signer '+number:''));
          console.log('      Staking balance '+fmt(account.balance)+' CIV   Held '+fmt(n?.held??0n)+
            ' CIV   Fees owed '+fmt(n?.fees??0n)+' CIV'+(power===motionPower?
            '   Voting power '+fmt(power):'   Motion power '+fmt(motionPower)+'   Critical power '+fmt(power)));
          if(actor===owner) {
            if(multi) {
              const children=(await gov('my_neurons',0n,32n)).filter(row=>row.id!==n?.id);
              if(children.length) console.log('      Children '+children.map(row=>row.id).join(', ')+'. Use mine to see their balances and locks.');
            }
            console.log('      Governance '+c.governance.toText()+'   Staking subaccount '+principalKey(account.sub));
            if(ctx.baseline.wire.recover_withdrawal && exit && !exit.failed && !exit.block) {
              console.log('      Review payment '+exit.execution+'. After 23 hours the owner can use recover_exit '+exit.operation_id+'.');
            } else if(!n?.stake && account.balance>0n) {
              const full=fmt(account.balance);
              if(account.balance>=10n*UNIT) console.log('      Lock this balance for one year with claim '+full);
              if(account.balance>c.token_fee)
                console.log('      Recover '+fmt(account.balance-c.token_fee)+' CIV with refund_unstaked '+full);
              else console.log('      The balance must exceed the ledger fee to refund.');
            } else if(n?.stake && account.balance>n.stake) {
              console.log('      Extra '+fmt(account.balance-n.stake)+' CIV. Use top_up when eligible or refund_unstaked after exit.');
            }
          }
        }
        break;
      }
      case 'profile': {
        if(!profiles)throw Error('This build has no public profile.');
        const row=await gov('get_metadata');
        console.log('DAO profile revision '+row.revision);
        printProfile(row);
        profileVersions.set(principalKey(actor),row.revision);
        break;
      }
      case 'profile_edit': {
        if(!profiles)throw Error('This build has no public profile.');
        const revision=profileVersions.get(principalKey(actor));
        if(revision===undefined)throw Error('Use profile to review the current fields first.');
        const n=seat??await member(actor);
        if(!n?.stake)throw Error('Select one of your neurons with mine.');
        const raw=line.trim().replace(/^(?:on\s+\d+\s+)?profile_edit\s*/,'');
        const patch=asPatch(revision,JSON.parse(raw));
        const id=await gov('propose_metadata',n.id,'Update the public DAO profile',patch);
        profileVersions.delete(principalKey(actor));
        await publish(id);
        await status(id,true,seat);
        break;
      }
      case 'motion': await submit(rest.join(' '),{tag:'Motion',value:null}); break;
      case 'grant':
      case 'grant_icp': {
        const icp=op==='grant_icp';
        await submit('Grant '+b+(icp?' test ICP':' CIV')+' to member '+a,
          {tag:'Grant',value:{icp,recipient:who(a),gross:amount(b)}});
        break;
      }
      case 'fee': {
        const fee=amount(a), {revision}=await gov('stats');
        await submit('Set the rejection fee to '+fmt(fee)+' CIV',{tag:'ChangeFee',value:{fee,revision}});
        break;
      }
      case 'upgrade': await submit('Install the second app release',{tag:'Upgrade',value:spec}); break;
      case 'vote':
        if(profiles && (await gov(lookup,uint(a)))?.some?.action.tag==='ManageSnsMetadata'){
          const n=seat??await member(actor);
          if(!n)throw Error('Select one of your neurons with mine.');
          await gov('vote_metadata',uint(a),n.id,reviewed(uint(a)),choice(b));
        }else if(seat) await gov('vote_neuron',uint(a),seat.id,choice(b));
        else await gov('vote',uint(a),choice(b));
        await status(uint(a));
        break;
      case 'follow':
        if(seat) await gov('follow_neuron',seat.id,uint(a));
        else await gov('follow',uint(a));
        console.log('Applies to future motions. Earlier motions keep the original delegate. Vote directly before that delegate votes to choose for yourself.');
        break;
      case 'key':
      case 'revoke': {
        const key=seat?(await gov('motion_key',seat.id)).some:await motionKey(actor);
        const signer=op==='key'?{some:who(a)}:null;
        if(seat) await gov('set_neuron_motion_key',seat.id,key.revision,signer);
        else await gov('set_motion_key',key.revision,signer);
        console.log(signer?'Member '+a+' can sign for neuron '+(seat?.id??key.id)+
          (seat?' with vote_as PROPOSAL '+seat.id+' yes|no.':' on motions.')+' Only the first vote counts.':
          'Motion signer removed. Previous votes remain final.');
        break;
      }
      case 'vote_motion': {
        const key=await motionKey(who(b));
        await gov('vote_motion',uint(a),key.id,key.revision,choice(vote));
        console.log('Cast member '+b+'’s vote on motion '+a+'.');
        await status(uint(a));
        break;
      }
      case 'days':
        if(!/^\d{1,4}$/.test(a)) throw Error('Use whole days');
        await advance(uint(a)*DAY); break;
      case 'close':
        await publish(uint(a));
        await gov('finalize',uint(a));
        await status(uint(a));
        break;
      case 'polls': {
        const list=await gov(profiles?'decisions':'proposals',a===undefined?0n:uint(a),32);
        const t=await now();
        if(!list.length) console.log('No proposals on this page.');
        for(const p of list) console.log('#'+p.id+'  '+p.title+'  ·  '+p.status+'   '+timeline(p,t));
        if(list.length===32) console.log('Continue with polls '+list.at(-1).id);
        break;
      }
      case 'publish': await publish(uint(a)); await status(uint(a),true); break;
      case 'poll': await status(uint(a),true,seat); break;
      case 'resume_upgrade':
        await gov('resume_upgrade',uint(a));
        await status(uint(a),true);
        break;
      case 'execute': {
        const id=uint(a), p=await status(id);
        if (p.action.tag==='ManageSnsMetadata') await gov('execute_metadata',id,reviewed(id));
        else if (p.action.tag==='Grant') await paid(await gov('execute_grant',id));
        else if(p.action.tag==='ChangeFee') await gov('execute_fee',id);
        else if(p.action.tag==='Upgrade') {
          const execution = await gov('execute_upgrade',id,env.candidate,argsBytes);
          for(let turn=0;turn<200;turn++) {
            const job=(await call('root',actor,'upgrade_job',id)).some;
            assert.equal(job.execution,execution);
            if(['Done','Rejected','Stale','Expired'].includes(job.status)) break;
            if(ctx.baseline.wire.upgrade_blocked && await call('root',actor,'upgrade_blocked',id)) {
              console.log('Blocked at '+job.status+'. Inspect poll '+id+' and use resume_upgrade '+id+'.');
              return;
            }
            await pic.tick(2);
          }
          console.log('Root execution '+execution+'. If confirmation is pending, check poll '+id+' and use resume_upgrade '+id+'.');
          await gov('resume_upgrade',id);
        } else throw Error('A motion has no additional execution step');
        await status(id);
        break;
      }
      case 'stake': {
        const units=amount(a);
        if(units<10n*UNIT || (await member(actor))?.stake>0n)
          throw Error('Use at least 10 CIV on an inactive account');
        const {sub,balance:existing}=await staking(actor);
        if(existing!==0n) throw Error('Existing deposit. Use show to claim or refund it without sending again.');
        await transfer(c.token,actor,c.governance,sub,units);
        console.log('Claimed neuron '+await gov('claim',YEAR));
        break;
      }
      case 'claim':
      case 'refund_unstaked': {
        const units=amount(a);
        const primary=await member(actor);
        const child=seat && seat.id!==primary?.id;
        if((seat??primary)?.stake) throw Error('Only inactive accounts can claim or refund. Use show or mine.');
        // The amount is a local confirmation. Governance re-reads the whole
        // subaccount under its own lock. Neither recovery command deposits CIV.
        const account=child ? await tools.staking(seat) : await staking(actor);
        if(!units || units!==account.balance)
          throw Error('Confirm the full staking balance. Use show or mine to check it first.');
        if(op==='claim') console.log('Claimed neuron '+await gov('claim',YEAR));
        else if(child) {
          const prior=(await gov('neuron_exit',seat.id))?.some;
          await paid(await gov('refund_child_unstaked',seat.id,prior?.generation??0n));
        } else await paid(await gov('refund_unstaked'));
        break;
      }
      case 'top_up': {
        const units=amount(a), n=seat??await member(actor);
        if(!units || !n?.stake || n.unlock || !n.delay || n.withdrawing)
          throw Error('Choose a positive amount and a locked, active neuron');
        if(n.held) throw Error('A proposal fee is held. No deposit sent.');
        const account=seat ? await tools.staking(seat) : await staking(actor);
        const spare=account.balance-n.stake;
        if(spare===0n) {
          if(await balance(c.token,actor)<units+c.token_fee)
            throw Error('Wallet must cover the amount and the ledger fee');
          await transfer(c.token,actor,c.governance,account.sub,units);
        } else if(spare<units) {
          throw Error('Check the existing staking deposit. No additional CIV sent.');
        }
        // A pending deposit can be credited without a second transfer.
        const stake=seat ? await gov('top_up_neuron',n.id,n.stake,units) :
          await gov('top_up',n.stake,units);
        assert.equal(stake,n.stake+units);
        if (n.fees) console.log('The '+fmt(n.fees)+' CIV rejection fee is still due at withdrawal.');
        console.log('Locked stake '+fmt(stake)+' CIV. Earlier proposals keep their original weights.');
        break;
      }
      case 'dissolve':
        if(seat) await gov('start_dissolving_neuron',seat.id);
        else await gov('start_dissolving');
        await lockStatus(seat);
        break;
      case 'stop':
        if(seat) await gov('stop_dissolving_neuron',seat.id);
        else await gov('stop_dissolving');
        await lockStatus(seat);
        break;
      case 'extend':
        if(!/^[1-8]$/.test(a)) throw Error('Choose a delay of 1 through 8 whole years');
        if(seat) await gov('extend_neuron_delay',seat.id,uint(a)*YEAR);
        else await gov('extend_delay',uint(a)*YEAR);
        await lockStatus(seat);
        break;
      case 'increase':
      case 'relock': {
        if(!ctx.baseline.wire.increase_dissolve_delay) throw Error('This build has no relative delay command.');
        if(!/^[1-9]\d{0,9}$/.test(a) || BigInt(a)>0xffff_ffffn)
          throw Error('Enter 1 to 4294967295 whole seconds.');
        const n=seat??await member(actor);
        if(!n?.stake) throw Error('Select an active stake with mine.');
        const expired=n.unlock>0n ? n.unlock<=await now() : n.delay===0n;
        if(expired && op!=='relock')
          throw Error('Already unlocked. Use relock SECONDS only to start a new fixed lock.');
        if(!expired && op==='relock') throw Error('Already locked. Use increase SECONDS to add time.');
        await gov('increase_dissolve_delay',n.id,Number(a),n.delay,n.unlock,n.since,expired);
        await lockStatus(seat);
        if(await gov('voting_power',n.id)===0n) {
          const motion=ctx.baseline.wire.motion_voting_power?await gov('motion_voting_power',n.id):0n;
          if(motion) console.log('Motion power '+fmt(motion)+'   Critical power 0. Review your stake before proposing.');
          else console.log('This position still has zero voting power. Review the stake and remaining delay.');
        }
        break;
      }
      case 'target': {
        if(!ctx.baseline.wire.set_dissolve_timestamp) throw Error('This build has no timestamp command.');
        if(!/^\d{1,20}$/.test(a) || uint(a)>0xffff_ffff_ffff_ffffn)
          throw Error('Supply a future Unix second. Use clock to read the current second.');
        const n=seat??await member(actor);
        if(!n) throw Error('Select one of your neurons with mine.');
        await gov('set_dissolve_timestamp',n.id,uint(a));
        await lockStatus(seat);
        break;
      }
      case 'exit':
        if(seat || ctx.baseline.wire.disburse_neuron_with_receipt) {
          const position=seat??await member(actor);
          if(!position) throw Error('No primary neuron. Use mine to select a child.');
          await tools.withdraw(position,['all']);
          break;
        }
        await paid(await gov('disburse'));
        if((await gov('member',actor)).some.stake>0n) await paid(await gov('disburse'));
        break;
      default:
        if(!multi) throw Error('Type help for available commands');
        await tools.action(op,rest,seat);
    }
  }
  if(process.env.CIVIC_INTERACTIVE==='1') {
    console.log(help);
    const terminal = createInterface({input:new ReadStream(openSync('/dev/tty','r')),output:process.stdout,terminal:true});
    const prompt=()=>{terminal.setPrompt('member '+(members.indexOf(actor)+1)+' > ');terminal.prompt();};
    prompt();
    for await(const line of terminal){
      if(line.trim()==='quit') break;
      try{await command(line);}catch(e){console.log(e.message);}
      prompt();
    }
    terminal.close();
    terminal.input.destroy();
    return {local:true};
  }
  async function run(...lines) {
    for(const line of lines) {
      console.log('> '+line);
      await command(line);
    }
  }
  // A stray recipient, unit or neuron number must never change a position.
  const beforeMalformedCommand=await member(actor);
  for(const line of ['dissolve 2','grant 5 20 2','exit 5','stake 100 years','vote 1 yes no','poll','polls 0 0','show 2','payment 7 11','maturity 6','merge 10 2','mine 2 3','wallet 1 2 3']) {
    await assert.rejects(command(line),/No action taken/);
  }
  for(const line of ['vote -1 yes','poll 0xff','follow 18446744073709551616','execute 1.5','close abc'])
    await assert.rejects(command(line),/64-bit integer/);
  if(ctx.baseline.wire.app_custody) await command('custody');
  if(indexed) {
    for(const line of ['directory 1','history','stake_history 1 0 2','subaccounts 1 2 3'])
      await assert.rejects(command(line),/No action taken/);
    await assert.rejects(command('history 1 - invalid'),/64 hexadecimal/);
    await assert.rejects(command('stake_history 1 -1'),/64-bit integer/);
    await run('directory','history 1','stake_history 1','subaccounts 1');
  }
  assert.deepEqual(await member(actor),beforeMalformedCommand);
  assert.equal((await gov('stats')).proposals,0n);
  if(rewards) return rewardJourney({env,run,command,gov,tools,member,merge:Boolean(ctx.baseline.wire.merge_maturity)});
  await run('show','grant 5 25','polls','use 2','poll 1','vote 1 yes','poll 1','days 6','close 1','days 1','execute 1','show');
  assert.equal(await balance(c.token,outsider),25n*UNIT-c.token_fee);
  await run('use 5','stake 12','show','use 1','upgrade','use 2','vote 2 yes',
    'days 6','close 2','days 1','execute 2','use 5','dissolve','days 366','exit','show');
  assert.equal((await member(outsider)).stake,0n);
  assert.equal(await balance(c.token,outsider),25n*UNIT-3n*c.token_fee);
  assert.equal(await env.queryTarget('release_marker'),2);
  assert.equal(await env.counter(),7);
  for(const id of [1n,2n]) assert.equal((await gov(lookup,id)).some.status,'Executed');

  // Member 5 can sign a motion for member 3 even after exiting. A critical
  // grant still needs owner votes. Check the original ballot after revocation.
  const owner=buyers[2], before=await member(owner);
  await run('use 3','key 5','use 1','grant 3 25','use 5');
  assert.equal(principalKey((await motionKey(owner)).principal.some),principalKey(outsider));
  await assert.rejects(command('vote_motion 3 3 yes'),/motion keys cannot vote on critical proposals/);
  console.log('The signer could not vote on the grant. Member 2 will vote directly.');
  await run('use 2','vote 3 yes','days 6','close 3','days 1','execute 3',
    'use 1','motion Publish monthly reports','use 3');
  const ballot=async ()=>(await gov('ballots',4n,before.id-1n,1))[0];
  const frozen=await ballot();
  await run('top_up 2','show','use 5','vote_motion 4 3 yes','use 3','revoke');
  const after=await member(owner);
  assert.equal(after.id,before.id);
  assert.equal(after.stake,before.stake+2n*UNIT);
  assert.equal(await balance(c.token,owner),23n*UNIT-2n*c.token_fee);
  assert.equal((await motionKey(owner)).principal,null);
  const vote=await ballot();
  assert.equal(vote.vote,1);
  assert.equal(vote.copied,false);
  assert.equal(vote.power,frozen.power);
  await run('days 6','close 4','show');
  assert.equal((await gov('proposal',4n)).some.status,'Adopted');

  // Simulate an interrupted stake after the ledger debited member 5's wallet.
  await run('use 5');
  const wallet=()=>balance(c.token,outsider);
  const initial=await wallet();
  const account=await staking(outsider);
  assert.equal(account.balance,0n);
  await transfer(c.token,outsider,c.governance,account.sub,10n*UNIT);
  const deposited=initial-10n*UNIT-c.token_fee;
  assert.equal(await wallet(),deposited);
  await run('show');
  await assert.rejects(command('stake 10'),/Existing deposit.*show/);
  await assert.rejects(command('claim 12'),/full staking balance/);
  await assert.rejects(command('refund_unstaked 2'),/full staking balance/);
  assert.equal((await member(outsider)).stake,0n);
  assert.equal((await staking(outsider)).balance,10n*UNIT);
  await run('claim 10','extend 2');
  const joined=await member(outsider);
  assert.equal(joined.stake,10n*UNIT);
  assert.equal(joined.delay,2n*YEAR);
  assert.equal(await wallet(),deposited);

  // A later deposit from another member remains separate from the payout.
  const donorWallet=await balance(c.token,owner);
  await transfer(c.token,owner,c.governance,account.sub,2n*UNIT);
  assert.equal(await balance(c.token,owner),donorWallet-2n*UNIT-c.token_fee);
  assert.equal((await staking(outsider)).balance,12n*UNIT);
  assert.equal((await member(outsider)).stake,10n*UNIT);
  await assert.rejects(command('refund_unstaked 12'),/inactive/);
  if(ctx.baseline.wire.increase_dissolve_delay) {
    await assert.rejects(command('increase 0'),/whole seconds/);
    await assert.rejects(command('increase 4294967296'),/whole seconds/);
    await assert.rejects(command('increase 1 2'),/arguments/);
    await assert.rejects(command('relock 1'),/Already locked/);
    assert.deepEqual(await member(outsider),joined);
    await run('on '+joined.id+' increase 10','dissolve','increase 60','days 731');
    await assert.rejects(command('increase 10'),/Already unlocked/);
    await run('relock 10');
    assert.equal((await member(outsider)).delay,10n);
    await run('dissolve','days 1');
  } else {
    await run('show','dissolve','days 731');
  }
  await run('exit','show');
  assert.equal((await member(outsider)).stake,0n);
  assert.equal(await wallet(),initial-2n*c.token_fee);
  assert.equal((await staking(outsider)).balance,2n*UNIT);
  await assert.rejects(command('refund_unstaked 1'),/full staking balance/);
  await run('refund_unstaked 2');
  assert.equal(await wallet(),initial+2n*UNIT-3n*c.token_fee);
  assert.equal((await staking(outsider)).balance,0n);

  const prior=await gov('stats');
  await run('use 1','fee 2','use 2','vote 5 yes','days 6','close 5');
  const change=(await gov('proposal',5n)).some;
  assert.equal(change.action.value.revision,prior.revision);
  assert.equal(change.status,'Adopted');
  await assert.rejects(command('execute 5'),/timelock/);
  assert.equal((await gov('stats')).fee,prior.fee);
  await run('days 1','execute 5','show');
  assert.equal((await gov('proposal',5n)).some.status,'Executed');
  assert.equal((await gov('stats')).revision,prior.revision+1n);
  assert.equal((await gov('stats')).fee,2n*UNIT);
  if(ctx.baseline.wire.set_dissolve_timestamp) {
    const target=await now()+3n*YEAR;
    await run('clock','target '+target);
    const current=await member(actor);
    assert.equal(current.unlock,0n);
    assert.equal(current.delay,3n*YEAR);
  }
  const icpBefore=await balance(c.icp,outsider);
  await run('use 1','grant_icp 5 0.1','poll 6','use 2','vote 6 yes',
    'days 6','close 6','days 1','execute 6','poll 6','resume_upgrade 2');
  assert.equal((await gov('proposal',6n)).some.status,'Executed');
  assert.equal(await balance(c.icp,outsider),icpBefore+UNIT/10n-c.icp_fee);
  if(profiles){
    await run('use 1');
    await assert.rejects(command('profile_edit {"name":"Skipped review"}'),/Use profile/);
    await run('profile');
    await assert.rejects(command('profile_edit {"owner":"member 1"}'),/one or more strings/);
    await run('profile_edit {"name":"Civic  Garden","description":"Member-run public garden"}','use 2','polls');
    await assert.rejects(command('vote 7 yes'),/Use poll 7/);
    await run('poll 7','vote 7 yes','days 6','close 7');
    await assert.rejects(command('execute 7'),/timelock/);
    await run('days 1','execute 7','profile');
    const changed=await gov('get_metadata');
    assert.equal(changed.revision,1n);
    assert.equal(changed.name.some,'Civic  Garden');
    assert.equal(changed.description.some,'Member-run public garden');
    assert.equal(changed.logo,null);
    assert.equal(changed.url,null);
    assert.equal((await gov('stats')).fee,2n*UNIT);
  }
  if(permissions) {
    await run('use 1');
    const id=(await member(actor)).id;
    const grant='allow '+id+' 0 5 ';
    await assert.rejects(command(grant+'Voters'),/permission names/);
    await assert.rejects(command(grant+'Vote,Vote'),/permission names/);
    await assert.rejects(command(grant+'Vote Disburse'),/No action taken/);
    await run('rights '+id,grant+'Vote,SubmitProposal','rights '+id,'use 5','assigned','rights '+id);
    const delegated='delegate '+id+' 1 ';
    await assert.rejects(command(delegated+'withdraw all'),/Choose owner/);
    await assert.rejects(command(delegated+'withdraw all owner 2'),/No action taken/);
    await assert.rejects(command(delegated+'dissolve'),/missing neuron permission/);
    await run(delegated+'motion Review the local launch','use 2','poll 8','vote 8 yes',
      'use 1','remove '+id+' 1 5 SubmitProposal','use 5');
    await assert.rejects(command(delegated+'follow 0'),/stale/);
    await run('use 1','clear_rights '+id+' 2','use 5','assigned');
    assert.deepEqual(await gov('delegated_neurons',0n,128),[]);
    assert.equal(await gov('neuron_permissions',id),null);
    assert.equal((await gov('proposal',8n)).some.proposer,id);
  }
  return {local:true, automaticLaunch:true, member:5, remainingStake:0, topUpCiv:2,
    motionSignerRevoked:true, recoveredDepositCiv:10, refundedGrossCiv:2, rejectionFeeCiv:2};
}
