// Canonical token0,token1 order throughout. The pool applies these bounds
// atomically. Live queries are only a preview of that later turn.
import {Principal} from '@icp-sdk/core/principal';
import {nat, payout} from '../../test/wallet/accounting.mjs';
import {joinSqrt, sqrtAtTick, mintCosts} from '../../test/wallet/prices.mjs';

const U64=(1n<<64n)-1n, Q96=1n<<96n;
const ops=Object.freeze({increase:2,claim:3,reduce:4,approve:5,transfer:6,place:7,cancel:8});
const anonymous=Principal.anonymous();
const check=(condition,message)=>{ if(!condition) throw Error(message); };
const text=bytes=>Principal.fromUint8Array(bytes).toText();
const pairOf=(v,name)=>{
  check(Array.isArray(v)&&v.length===2, 'Expected token0 and token1 '+name);
  return [nat(v[0],U64),nat(v[1],U64)];
};

export function positionSnapshot(row,id,owner) {
  check(row.id && row.id===id,'Missing position');
  check(text(row.owner)===owner,'Position owner changed');
  check(row.liquidity.length===2,'Invalid position liquidity');
  const liquidity=nat(row.liquidity[0],U64)+(nat(row.liquidity[1],U64)<<64n);
  check(liquidity>0n && row.lower<row.upper,'Invalid position');
  return {id,owner,liquidity,lower:row.lower,upper:row.upper,order:row.order,state:row.state,
    limit:row.limit,upperOrder:row.upper_order,placed:row.placed,approved:text(row.approved),
    version:nat(row.approval_version,U64),income:pairOf([row.income0,row.income1],'income'),
    principal:pairOf([row.principal0,row.principal1],'principal')};
}

// Recompute from the range and Q96 price. Scaling a rounded full-burn
// principal by a fraction can understate the output of a partial exit.
function inventory(sqrt,s,amount) {
  const x=joinSqrt(sqrt),a=sqrtAtTick(s.lower),b=sqrtAtTick(s.upper);
  const y=x<a?a:x>b?b:x;
  return [amount*Q96*(b-y)/(b*y),amount*(y-a)/Q96];
}

export function positionTerms(s,options,view) {
  const {action}=options;
  check(Object.hasOwn(ops,action),'Unsupported position action');
  const op=ops[action], collect=[3,4,8].includes(op),locked=[1,2,5].includes(s.state);
  const allowedExit=![2,7].includes(op);
  check(allowedExit?view.policy.can_exit:view.policy.can_deposit&&!view.policy.retired,'Pool policy blocks this action');
  const disabled=view.mode===1||view.policy.retired||view.policy.orders===false;
  check(!locked || ![2,4,6,7].includes(op) || (op===4&&disabled),'Position locked by an order');
  const subaccount=options.subaccount??[];
  check((Array.isArray(subaccount)||subaccount instanceof Uint8Array)
    && (subaccount.length===0 || (collect && subaccount.length===32))
    && [...subaccount].every(n=>Number.isInteger(n)&&n>=0&&n<=255),'Invalid payout subaccount');
  const data={action,op,snapshot:s,position:s.id,subaccount:[...subaccount],other:anonymous.toText(),
    order:0n,limit:0,liquidity:0n,desired:[0n,0n],minimum:[0n,0n],lower:0,upper:0};
  check(collect||options.minimum===undefined,'Unexpected exit minimum');
  if (collect) {
    if (op===8) {
      check((s.state===1 || (disabled&&[2,5,6,7].includes(s.state))) && s.order>0n,'Order is not resting');
      data.order=s.order;
    }
    const burn=op===3?0n:op===8?s.liquidity:nat(options.amount,s.liquidity);
    check(op!==4||burn>0n,'Empty reduction');
    if (op===4) data.liquidity=burn;
    const full=inventory(view.sqrt,s,s.liquidity);
    check(full.every((x,i)=>x===s.principal[i]),'Price and position disagree');
    data.principal=inventory(view.sqrt,s,burn);
    data.gross=data.principal.map((v,i)=>nat(v+s.income[i],U64));
    data.minimum=pairOf(options.minimum===undefined?data.gross:options.minimum,'minimum');
    check(data.minimum.every((n,i)=>n<=data.gross[i] && (n>0n || !data.gross[i] || options.allowZeroMinimum===true)),
      'Invalid signed minimum');
    data.payouts=data.gross.map((v,i)=>payout(v,view.tokens[i].fee));
    data.atMinimum=data.minimum.map((v,i)=>payout(v,view.tokens[i].fee));
    data.remaining=s.liquidity-burn;
  } else if (op===2) {
    data.desired=pairOf(options.desired,'desired amounts');
    check(data.desired.every((n,i)=>n<=view.tokens[i].available),'Fund unused balances first');
    const cost=mintCosts(view.sqrt,s,data.desired);
    data.liquidity=cost.liquidity;
    data.lower=s.lower;
    data.upper=s.upper;
    data.debit=cost.debit;
    data.payouts=cost.excess.map((v,i)=>payout(v,view.tokens[i].fee));
    data.remaining=s.liquidity+cost.liquidity;
    check(data.remaining < 1n<<128n,'Liquidity overflow');
  } else if (op===5||op===6) {
    const recipient=options.other;
    check(recipient && recipient.toUint8Array().length && recipient.toText()!==s.owner
      && (op===5||!recipient.isAnonymous()),'Invalid recipient');
    data.other=recipient.toText();
    if (op===6) data.order=s.version;
  } else {
    const limit=options.limit;
    check(Number.isInteger(limit)&&((view.tick<s.lower && s.lower<limit && limit<=s.upper)
      || (view.tick>s.upper && s.lower<=limit && limit<s.upper)),'Invalid range or limit tick');
    check(view.policy.orders,'Orders disabled');
    data.limit=limit;
    data.conversionBoundary=view.tick<s.lower?s.upper:s.lower;
  }
  check(view.policy.remaining>0n || data.remaining===0n,'Insufficient admission capacity');
  return data;
}

export function positionRequest(p) {
  const [a,b]=p.legs;
  return {id:p.id,op:p.op,position:p.position,lower:p.lower,upper:p.upper,
    desired0:p.desired[0],desired1:p.desired[1],minimum0:p.minimum[0],minimum1:p.minimum[1],
    order:p.order,limit:p.limit,liquidity:[p.liquidity&U64,p.liquidity>>64n],
    other:Principal.fromText(p.other).toUint8Array(),fee0:a.fee,fee1:b.fee,
    expires:p.expires,subaccount:[...p.subaccount]};
}
