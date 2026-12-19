// Commands refer to an explicit neuron and reviewed revision. Never retain
// delegated state when switching the active member in the local walkthrough.
import {number as uint,percent,subaccount} from './neurons.mjs';
import {key} from '../test/launch.mjs';

const names=['','ConfigureDissolveState','ManagePrincipals','SubmitProposal','Vote',
  'Disburse','Split','MergeMaturity','DisburseMaturity','StakeMaturity','ManageVotingPermission'];
export const help=[
  'rights 1                Review permissions and the revision on neuron 1',
  'assigned [after]        Page through the neurons you can act for',
  'allow 1 0 5 Vote        Grant member 5 a right on neuron 1 at revision 0',
  'remove 1 1 5 Vote       Remove one or more comma-separated rights',
  'clear_rights 1 1        Owner removes all delegates. Use revoke separately for motion keys.',
  'delegate 1 1 vote 2 yes Use neuron 1 at revision 1. Review profile changes with poll first.',
  '                        Also supports motion TITLE, fee CIV, follow ID, dissolve, stop,',
  '                        increase SECONDS, target UNIX_SECOND, split CIV MEMO, maturity,',
  '                        auto_stake on|off, stake_maturity PERCENT and merge PERCENT.',
  'delegate 1 1 cash 25 owner         Queue 25% of free maturity to the owner',
  'delegate 1 1 withdraw 5 2          Send 5 CIV gross to member 2 after unlock',
  '                        Choose owner or a member and optional 64-digit subaccount.',
  'Rights may be combined with commas. Capitalization matters.',
  names.slice(1).join(', '),
  'ManagePrincipals can grant spending access to anyone. Disburse and DisburseMaturity',
  'can pay any account. ManageVotingPermission can grant Vote and SubmitProposal.',
  'SubmitProposal risks fees. Vote includes critical votes and motion following.',
  'Revocation leaves accepted payouts, existing ballots and separately issued grants intact.'
].join('\n');
const commands=['rights','assigned','allow','remove','clear_rights','delegate'];
function requireParts(parts,n){
  if(parts.length!==n)throw Error('Check command arguments with help. No action taken.');
}
function parseNames(text){
  const values=text.split(',').map(s=>names.indexOf(s));
  if(values.some(n=>n<1)||new Set(values).size!==values.length)
    throw Error('Use full permission names once each. See help.');
  return values;
}
export function permissionTools({gov,members,who,choice,fmt,amount,reviewed,publish,status,paid}){
  const label=p=>{
    const i=members.findIndex(m=>key(m)===key(p));
    return i===-1?'principal '+key(p):'member '+(i+1);
  };
  async function show(id){
    const row=(await gov('neuron_permissions',id))?.some;
    if(!row)throw Error('No current access to neuron '+id+'. Check assigned or mine.');
    console.log('Neuron '+id+'   Permanent owner '+label(row.owner)+'   Permission revision '+row.revision);
    console.log(row.complete?'All delegated rights shown. Motion keys are separate.':'Only grants visible to this member are shown.');
    for(const grant of row.grants)
      console.log(label(grant.principal)+'   '+grant.permissions.map(n=>names[n]).join(', '));
    if(row.principal_count===1)console.log('No delegated rights.');
  }
  async function run(op,args){
    if(op==='assigned'){
      if(args.length>1)throw Error('Use assigned with one optional cursor.');
      const list=await gov('delegated_neurons',uint(args[0]??'0'),32);
      console.log(list.length?'Delegated neurons '+list.join(', '):'No more delegated neurons.');
      if(list.length===32)console.log('Next page with assigned '+list.at(-1));
      return;
    }
    const [seat,revision,member,rights]=args;
    const id=uint(seat);
    if(op==='rights'){requireParts(args,1);return show(id);}
    const rev=uint(revision);
    if(op!=='delegate'){
      requireParts(args,op==='clear_rights'?2:4);
      const next=op==='clear_rights'?await gov('revoke_all_neuron_permissions',id,rev):
        await gov(op==='allow'?'add_neuron_permissions':'remove_neuron_permissions',id,rev,who(member),parseNames(rights));
      console.log('Neuron '+id+'   Permission revision '+next+(next===rev?' unchanged.':'.'));
      if(op==='allow')console.log('Spending rights can pay any account. Managers can grant themselves the rights they manage.');
      else console.log('Earlier ballots, pending payments and motion keys remain unchanged. Review other grants and children separately.');
      return;
    }
    const action=member,parts=args.slice(3),[a,b,c]=parts;
    const call=(name,...tail)=>gov(name+'_as_delegate',id,rev,...tail);
    const expect=n=>requireParts(parts,n);
    const edit=(tag,value=null)=>call('configure',{tag,value});
    const neuron=async()=>{
      const n=(await gov('get_neuron',id))?.some;
      if(!n)throw Error('Unknown neuron');
      return n;
    };
    const recipient=()=>{
      if(parts.length<2||parts.length>3)throw Error('Choose owner or a member and optional subaccount.');
      if(b==='owner'){expect(2);return null;}
      return {some:{owner:who(b),subaccount:subaccount(c)}};
    };
    if(action==='vote'){
      expect(2);
      const poll=uint(a);
      if((await gov('decision',poll))?.some?.action.tag==='ManageSnsMetadata')
        await call('vote_metadata',poll,reviewed(poll),choice(b));
      else await call('vote',poll,choice(b));
      return status(poll);
    }
    if(action==='motion'||action==='fee'){
      if(action==='fee')expect(1);
      const fee=action==='fee'?amount(a):null;
      const proposal=await call('propose',fee===null?parts.join(' '):'Set the rejection fee to '+fmt(fee)+' CIV',
        fee===null?{tag:'Motion',value:null}:{tag:'ChangeFee',value:{fee,revision:(await gov('stats')).revision}});
      await publish(proposal);
      return status(proposal);
    }
    if(action==='split'){
      expect(2);
      await paid(await call('split',amount(a),uint(b)));
      console.log('Check assigned for the new child. Its permissions are independent.');
      return;
    }
    if(action==='withdraw'){
      const to=recipient(),generation=(await gov('neuron_exit',id))?.some?.generation??0n;
      const receipt=await call('disburse',a==='all'?null:{some:amount(a)},generation,to);
      console.log('Stage '+receipt.stage+'   Generation '+receipt.generation);
      await paid(receipt.execution);
      if(receipt.stage==='Fees')console.log('Only fees were paid. Review rights before requesting the payout.');
      return;
    }
    if(['maturity','auto_stake','merge','stake_maturity','cash'].includes(action)){
      const m=(await gov('delegated_maturity',id))?.some;
      if(!m)throw Error('No access to maturity. Review rights first.');
      if(action==='maturity'){
        expect(0);
        console.log('Free '+fmt(m.free)+'   Staked '+fmt(m.staked)+'   Pending '+m.pending+'   Automatic staking '+m.auto_stake);
        return;
      }
      if(action==='cash'){
        const request=await call('disburse_maturity',percent(a),m.revision,recipient());
        console.log('Maturity request '+request+' queued for seven days. Revocation cannot cancel it.');
        return;
      }
      expect(1);
      if(action==='merge')return paid(await call('merge_maturity',percent(a),m.revision,(await neuron()).stake));
      if(action==='auto_stake'){
        if(!['on','off'].includes(a))throw Error('Use on or off');
        await call('auto_stake',a==='on',m.revision);
      }else await call('stake_maturity',percent(a),m.revision);
      console.log('Updated maturity instructions for neuron '+id+'.');
      return;
    }
    if(action==='follow'){
      expect(1);await edit('Follow',{followee:uint(a)});
      console.log('Following changed for future motions. Previous motions retain their original followee.');
      return;
    }
    if(action==='dissolve'||action==='stop'){
      expect(0);await edit(action==='stop'?'Stop':'Start');
    }else if(action==='target'){
      expect(1);await edit('Timestamp',{timestamp:uint(a)});
    }else if(action==='increase'){
      expect(1);
      const {delay,unlock,since}=await neuron();
      const additional=uint(a);
      if(!additional||additional>0xffffffffn)throw Error('Use 1 through 4294967295 seconds.');
      await edit('Increase',{additional:Number(additional),delay,unlock,since,relock:false});
    }else throw Error('Unknown delegate command. See help.');
    const {unlock,delay}=await neuron();
    console.log('Neuron '+id+(unlock?' unlocks at Unix second '+unlock: ' has a fixed lock of '+delay+' seconds.'));
  }
  return {handles:op=>commands.includes(op),run};
}
