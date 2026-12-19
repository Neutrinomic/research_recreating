// The caller explicitly names a seat on every child action. No selected
// seat survives a command or a change of simulated identity.
import {key} from '../test/launch.mjs';

export const help = [
  'mine [after]            Show your neurons and their ledger balances, 32 per page',
  'on 5 vote 1 no          Run a command on your neuron 5. Without on, use your primary.',
  '                        Works with proposals, voting, signer, lock, split and payout commands.',
  'vote_as 2 5 yes         Sign motion 2 on behalf of neuron 5, if authorized',
  'follow 3                Follow neuron 3 on motions. Use follow 0 to stop.',
  'split 20 123            Move 20 CIV gross to a new neuron using unique memo 123',
  'split_status 123        Look up the child assigned to your memo',
  'on 5 dissolve           Start only the child’s lock countdown',
  'on 5 withdraw 5 2       After unlock, send 5 CIV less the transfer fee to member 2',
  'on 5 withdraw all       Withdraw all remaining stake to yourself',
  'rewards | settle        Read round results or advance one step of settlement',
  'maturity                Show free and staked maturity and pending payouts',
  'auto_stake on           Stake future rewards automatically. Use off to disable.',
  'stake_maturity 50       Stake half your free maturity for future votes',
  'recover_exit 7          Check expired withdrawal operation 7. Use on 5 for child neuron 5.',
  'recover_merge 7         Check expired merge operation 7 against the ledger, one batch at a time',
  'merge 50                Mint half your free maturity into this neuron immediately, fee free',
  'cash 50 2               Queue half your free maturity to member 2, payable in seven days',
  'collect                 Help finalize the oldest due maturity request',
  '                        Leave the member off cash or withdraw to receive the payout yourself.',
  '                        For an ICRC subaccount add 64 hexadecimal digits after the member.',
  'wallet 2 [subaccount]   Check the CIV balance for that local recipient',
  'payment 7               Inspect payment execution 7',
  'resume 7                Retry only the saved payment if safe',
  'reconcile 7 11          Verify ledger block 11 for execution 7',
].join('\n');

const scoped = new Set([
  'poll','motion','profile_edit','grant','grant_icp','fee','upgrade','vote','key','revoke','follow','top_up','dissolve','stop','refund_unstaked',
  'target','increase','relock','extend','exit','recover_exit','split','withdraw','maturity','auto_stake','stake_maturity','merge','recover_merge','cash','collect',
]);
export function number(text) {
  if(!/^\d{1,20}$/.test(text) || BigInt(text)>0xffff_ffff_ffff_ffffn)
    throw Error('Enter a nonnegative 64-bit integer');
  return BigInt(text);
}
export function percent(text) {
  if(!/^(?:[1-9]\d?|100)$/.test(text)) throw Error('Choose a whole percent from 1 to 100');
  return Number(text);
}
export function subaccount(text) {
  if(text===undefined) return null;
  if(!/^[a-f0-9]{64}$/i.test(text)) throw Error('A subaccount needs exactly 64 hexadecimal digits');
  return {some:[...Buffer.from(text,'hex')]};
}
const date = seconds => new Date(Number(seconds)*1000).toISOString();

export function withdrawalNote(n,exit) {
  if(!n?.withdrawing) return '';
  if(exit?.stage==='Fees' && exit.block && !n.fees)
    return '   Fees collected. Use on '+n.id+' exit for a full payout or withdraw for a portion.';
  return '   Stake operation pending. Check mine for receipts.';
}
export function lockNote(n,now) {
  if(!n?.stake) return '';
  if(!n.unlock) return '   Fixed lock '+n.delay+' seconds';
  return n.unlock<=now ? '   Unlocked' : '   Unlocks at '+date(n.unlock);
}

export function neuronTools({env,gov,wire,stageReceipt,actor,members,member,who,fmt,amount,paid,choice,status}) {
  const {config:c,balance,pic}=env;
  const label = owner => {
    const index=members.findIndex(m=>key(m)===key(owner));
    return index<0?key(owner):'member '+(index+1);
  };
  const account = (owner,sub) => label(owner)+(sub?.length?' / '+key(sub):'');
  async function seat(id) {
    const n=(await gov('get_neuron',number(id)))?.some;
    if(!n || key(n.owner)!==key(actor())) throw Error('Select one of your neurons with mine');
    return n;
  }
  async function selected(id,action) {
    if(!scoped.has(action)) throw Error('Use on followed by a neuron ID and a neuron command');
    return seat(id);
  }
  async function position(n) {
    const active=n??await member(actor());
    if(!active) throw Error('You have no neuron. Stake at least 10 CIV to begin.');
    return active;
  }
  async function staking(n) {
    const sub=(await gov('neuron_account',n.id))?.some;
    if(!sub) throw Error('This neuron has no confirmed staking account yet');
    return {sub,balance:await balance(c.token,c.governance,sub)};
  }
  function recipient(parts) {
    if(parts.length>2) throw Error('Choose a member and optional 32-byte subaccount');
    if(!parts.length) return null;
    return {some:{owner:who(parts[0]),subaccount:subaccount(parts[1])}};
  }
  async function withdraw(n,parts) {
    const gross=parts[0]==='all'?null:{some:amount(parts[0])};
    const to=recipient(parts.slice(1));
    const at=to?.some;
    const generation=async ()=>(await gov('neuron_exit',n.id))?.some?.generation??0n;
    let prior=await generation();
    for(let i=0;i<2;i++) {
      const ticket=stageReceipt ? await gov('disburse_neuron_with_receipt',n.id,gross,prior,to) : null;
      const execution=ticket?.execution ?? await gov('disburse_neuron',n.id,gross,prior,to);
      if (ticket) console.log('Payment '+execution+'   '+(ticket.stage==='Fees'?
        'Collecting rejection fees. The recipient has not been paid.':'Sending the requested withdrawal.')+
        '   Generation '+ticket.generation);
      await paid(execution);
      const exit=(await gov('neuron_exit',n.id)).some;
      if(exit.execution!==execution) throw Error('Exit changed. Check mine and the latest receipt.');
      if(exit.stage!=='Fees') {
        const receipt=(await gov('payment',exit.operation_id)).some;
        console.log('Neuron '+n.id+' paid '+fmt(receipt.gross-receipt.fee)+' CIV to '+
          account(at?.owner??actor(),at?.subaccount?.some)+'.');
        return;
      }
      console.log('The proposal fee was collected. Continuing the selected withdrawal.');
      prior=exit.generation;
    }
    throw Error('Check the last fee receipt before submitting another withdrawal');
  }
  async function maturity(id) {
    const row=(await gov('maturity',id))?.some;
    if(!row) throw Error('No maturity record available for this neuron');
    return row;
  }
  async function reportMerge(id) {
    if(!wire.maturity_merge) return;
    const r=(await gov('maturity_merge',id))?.some;
    if(!r) return;
    console.log('  Merge '+r.request+'   Operation '+r.operation_id+'   '+fmt(r.amount)+' CIV   Execution '+r.execution+
      (r.failed?'   Declined. Amount returned to free maturity.':
        r.block?'   Block '+r.block.some+'   Stake after merge '+fmt(r.new_stake_e8s.some)+' CIV':
          '   Held until confirmed. Check payment '+r.execution+' before changing this stake.'));
    if(wire.recover_maturity_merge && !r.block && !r.failed) {
      console.log('  After 23 hours use on '+id+' recover_merge '+r.operation_id+' to check the original mint.');
    }
  }
  async function reportMaturity(id,m) {
    console.log('Neuron '+id+'   Free '+fmt(m.free)+'   Staked '+fmt(m.staked)+
      '   Auto-stake '+(m.auto_stake?'on':'off')+'   Pending '+m.pending.length);
    const minimum=(100n*c.token_fee+94n)/95n;
    console.log('Minimum payout '+fmt(minimum)+' CIV. Each percentage uses the remaining free maturity.');
    if(wire.merge_maturity) console.log('Merge amount must exceed '+fmt(c.token_fee)+' CIV. No fee is deducted.');
    await reportMerge(id);
    for(const entry of m.pending) {
      console.log('  Request '+entry.request+'   '+fmt(entry.amount)+' CIV to '+
        account(entry.to,entry.sub)+'   Due '+date(entry.due)+
        (entry.execution?'   Execution '+entry.execution.some:''));
    }
    if(wire.maturity_retry && m.pending.length) {
      const retry=(await gov('maturity_retry',id))?.some;
      if(retry) console.log('  Request '+retry.request+' declined on execution '+retry.execution+
        '. Automatic retry from '+date(retry.automatic_retry_at)+'. Use on '+id+' collect for a manual retry.');
    }
    if(m.latest) console.log('  Last delayed payout at ledger block '+m.latest.some.block);
  }
  async function action(op,parts,selectedNeuron) {
    const [a,b,vote]=parts;
    switch(op) {
      case 'mine': {
        const rows=await gov('my_neurons',a===undefined?0n:number(a),32n);
        if(!rows.length) console.log('No neurons on this page.');
        const primary=await member(actor());
        for(const n of rows) {
          const exit=(await gov('neuron_exit',n.id))?.some;
          const pending=withdrawalNote(n,exit);
          const lock=lockNote(n,BigInt(Math.floor(await pic.getTime()/1000)));
          const id=n.id+(n.id===primary?.id?' (primary)':'');
          console.log('Neuron '+id+'   '+fmt(n.stake)+' CIV'+lock+pending+
            '   Held '+fmt(n.held)+'   Fees '+fmt(n.fees));
          await reportMerge(n.id);
          const sub=(await gov('neuron_account',n.id))?.some;
          if(sub) console.log('   Vault '+fmt(await balance(c.token,c.governance,sub))+
            ' CIV   Subaccount '+key(sub));
          if(exit) console.log('   Last exit step '+exit.stage+'   Execution '+exit.execution+
            (exit.failed?'   Declined':exit.block?'   Block '+exit.block.some:'   Awaiting receipt'));
          if(wire.recover_withdrawal && exit && !exit.failed && !exit.block)
            console.log('   Review payment '+exit.execution+'. After 23 hours use on '+n.id+' recover_exit '+exit.operation_id+'.');
          const signer=(await gov('motion_key',n.id))?.some?.principal?.some;
          const critical=await gov('voting_power',n.id);
          const ordinary=wire.motion_voting_power?await gov('motion_voting_power',n.id):critical;
          console.log((ordinary!==critical?'   Motion power '+fmt(ordinary)+'   Critical power '+fmt(critical):'   Voting power '+fmt(critical))+
            (n.follow?'   Follows neuron '+n.follow:'')+(signer?'   Signed by '+label(signer):''));
        }
        if(rows.length===32) console.log('Continue with mine '+rows.at(-1).id);
        break;
      }
      case 'vote_as': {
        const id=number(b);
        const signer=(await gov('motion_key',id))?.some;
        if(!signer) throw Error('Unknown neuron');
        await gov('vote_motion',number(a),id,signer.revision,choice(vote));
        await status(number(a));
        break;
      }
      case 'split':
      case 'split_status': {
        if(parts.length!==(op==='split'?2:1)) throw Error('Use split AMOUNT MEMO or split_status MEMO');
        const memo=number(op==='split'?b:a);
        if(op==='split') {
          const n=await position(selectedNeuron);
          const execution=await gov('split_neuron',n.id,amount(a),memo);
          try { await paid(execution); }
          catch(e) {
            const row=(await gov('split_status',actor(),memo))?.some;
            if(row?.failed) throw Error('Split declined. Memo '+memo+' is closed. Use a new memo for another attempt.');
            throw e;
          }
          const child=(await gov('split_status',actor(),memo)).some.child;
          const state=(await gov('get_neuron',child)).some;
          if(n.follow && !state.follow) console.log('The child could not inherit the delegate. Check the follower limit.');
          if (!state.follow) console.log('Child '+child+' votes directly. Use on '+child+' follow ID to choose a delegate.');
        }
        const result=(await gov('split_status',actor(),memo))?.some;
        if(!result) throw Error('No split for this memo');
        console.log('Memo '+memo+'   Execution '+result.execution+'   '+result.status+
          (result.failed?'. Use a new memo for a fresh attempt.':'   Child '+result.child));
        break;
      }
      case 'withdraw':
        await withdraw(await position(selectedNeuron),parts);
        break;
      case 'wallet': {
        const owner=who(a), sub=subaccount(b)?.some;
        console.log(account(owner,sub)+'   '+fmt(await balance(c.token,owner,sub))+' CIV');
        break;
      }
      case 'rewards':
      case 'settle': {
        const r=await gov(op==='settle'?'settle_rewards':'reward_status');
        if(!r.enabled) {
          console.log('Fixed supply. Start a fresh demo with CIVIC_REWARDS=1 for voting rewards.');
          break;
        }
        console.log('Reward round '+r.round+'   '+r.phase+'   Queued proposals '+r.queued+
          '   Awarded '+fmt(r.last_distributed)+'   Carried '+fmt(r.carried));
        console.log('Next round '+date(r.next_round_at)+'   Remaining proposals '+r.remaining_proposals+
          '   Cursor '+r.cursor+'   Total distributed '+fmt(r.total_distributed)+' CIV');
        break;
      }
      case 'maturity':
      case 'recover_merge':
      case 'merge':
      case 'stake_maturity':
      case 'auto_stake':
      case 'cash':
      case 'collect': {
        const {id,stake}=await position(selectedNeuron);
        const m=await maturity(id);
        if(op==='recover_merge') {
          if(!wire.recover_maturity_merge) throw Error('This Civic version cannot check an expired merge.');
          const opId=number(a);
          const held=(await gov('maturity_merge',id))?.some;
          if(!held || held.failed || held.block || held.operation_id!==opId)
            throw Error('No matching pending merge. Review maturity for this neuron.');
          const {created_at_time}= (await gov('payment',opId)).some;
          const result=await gov('recover_maturity_merge',id,opId,created_at_time);
          if(result.status==='Scanning') console.log('Still held. Continue with on '+id+' recover_merge '+opId+' to check older blocks.');
          if(result.status==='Restored') console.log('No mint found. The held amount returned to free maturity.');
          if(result.status==='Receipt') await paid(held.execution);
        }
        if(op==='merge') {
          if(!wire.merge_maturity) throw Error('This Civic version does not support immediate merging.');
          const run=await gov('merge_maturity',id,percent(a),m.revision,stake);
          try { await paid(run); }
          catch(e) { await reportMerge(id); throw e; }
        }
        if(op==='stake_maturity') await gov('stake_maturity',id,percent(a),m.revision);
        if(op==='auto_stake') {
          if(!['on','off'].includes(a)) throw Error('Choose on or off');
          await gov('set_auto_stake_maturity',id,a==='on',m.revision);
        }
        if(op==='cash') await gov('disburse_maturity',id,percent(a),m.revision,recipient(parts.slice(1)));
        if(op==='collect') await paid(await gov('finalize_maturity',id));
        await pic.tick(2);
        await reportMaturity(id,op==='maturity'?m:await maturity(id));
        break;
      }
      case 'recover_exit': {
        if(!wire.recover_withdrawal) throw Error('This Civic version cannot check an expired withdrawal.');
        if(parts.length!==1) throw Error('Use recover_exit OPERATION after checking payment EXECUTION.');
        const operation=number(a);
        const exit=selectedNeuron ? (await gov('neuron_exit',selectedNeuron.id))?.some :
          (await gov('stake_exit',actor()))?.some;
        if(!exit || exit.operation_id!==operation || exit.failed || exit.block)
          throw Error('No matching pending withdrawal. Check mine and the original payment.');
        const p=(await gov('payment',operation))?.some;
        if(!p || p.block || p.failed || p.id!==operation)
          throw Error('Payment changed. Check payment '+exit.execution+' before continuing.');
        const result=await gov('recover_withdrawal',operation,p.created_at_time);
        const command=(selectedNeuron?'on '+selectedNeuron.id+' ':'')+'recover_exit '+operation;
        if(result.status==='Scanning') {
          console.log('Still held. Continue with '+command+' to check older ledger blocks.');
        } else if(result.status==='Receipt') {
          console.log('Original '+exit.stage+' transfer found at block '+result.block.some+
            '. Check payment '+exit.execution+' and mine before continuing.');
        } else if(result.status==='Released') {
          console.log('No debit posted. Hold released. '+
            (exit.stage==='Fees'?'The rejection fee remains due. ':'')+
            'Check your balance before requesting a new '+(exit.stage==='Extra'?'refund.':'withdrawal.'));
        } else throw Error('Unrecognized result. Check the original payment.');
        break;
      }
      case 'resume':
      case 'payment':
      case 'reconcile': {
        const id=number(a), row=(await gov('payment_status',id))?.some;
        if(!row) throw Error('Unknown payment execution');
        if(op==='payment') {
          console.log('Execution '+id+'   Operation '+row.operation_id+'   '+row.stage+'   '+
            row.status+(row.block?'   Block '+row.block.some:''));
          const p=(await gov('payment',row.operation_id)).some;
          const token=key(p.ledger)===key(c.token)?'CIV':'test ICP';
          console.log('Ledger '+key(p.ledger)+'   Recipient '+account(p.to,p.sub)+
            '   Gross '+fmt(p.gross)+' '+token+'   Fee '+fmt(p.fee)+'   Attempts '+p.attempts);
          console.log('Memo '+key(p.memo)+'   Created at '+p.created_at_time+' ns');
          if(row.status==='Blocked' && row.stage==='Transfer' && wire.payment_retry_window) {
            const timing=(await gov('payment_retry_window',id))?.some;
            if(timing) {
              const {earliest_ns:start,expires_ns:end}=timing;
              const now=BigInt(Math.floor(await pic.getTime()))*1_000_000n;
              if(start>=end || now>=end) console.log('Resend unavailable. Find the exact transfer on this ledger and use reconcile '+id+' BLOCK.');
              else console.log('Identical retry from '+date((start+999_999_999n)/1_000_000_000n)+
                ' until before '+date(end/1_000_000_000n)+'. Use resume '+id+' or reconcile '+id+' BLOCK.');
            }
          }
          break;
        }
        if(op==='resume') await gov('resume_payment',id);
        else await gov('reconcile_payment',row.operation_id,number(b));
        await paid(id);
        break;
      }
      default: throw Error('Type help for available commands');
    }
  }
  return {selected,action,staking,withdraw,maturity};
}
