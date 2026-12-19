// Shared by the browser and the local wallet bridge. No storage or network
// access here. Monetary fields arrive as decimal strings, including on error.
import {bidHold,pricing} from './amounts.mjs';

const check=ok=>{
  if(!ok)throw Error('Mismatched recovery receipt. Check the original order before continuing.');
};
const uint=(s,bits=64)=>typeof s==='string'&&/^(0|[1-9]\d{0,38})$/.test(s)&&BigInt(s)<1n<<BigInt(bits);
const text=s=>typeof s==='string'&&!!s.trim();
const shape=(o,names)=>o&&typeof o==='object'&&!Array.isArray(o)&&
  Object.keys(o).sort().join(' ')===names.split(' ').sort().join(' ');
const decimals=[6,8,18,8,9];
const terms=['type','user','key','token','side','kind','amount','price','deadline'];

export function checkedOrder(o){
  check(shape(o,terms.join(' '))&&o.type==='order'&&text(o.user)&&uint(o.key)&&o.key!=='0'&&
    [1,2,3,4].includes(o.token)&&[0,1].includes(o.side)&&[0,1,2,3].includes(o.kind)&&
    uint(o.deadline)&&uint(o.amount,128)&&uint(o.price,128));
  const quote=pricing(BigInt(o.amount),BigInt(o.price),decimals[o.token]);
  check(o.side===1||quote.hold<=10n**28n);
  return o;
}

export function sameOrder(a,b){
  return shape(a,terms.join(' '))&&shape(b,terms.join(' '))&&terms.every(k=>a[k]===b[k]);
}

export function checkedTicket(t,o){
  checkedOrder(o);
  check(t&&t.route_peer==='0'&&t.key===o.key&&t.kind===o.kind&&t.side===o.side&&
    t.amount===o.amount&&t.price===o.price&&t.deadline_ns===o.deadline&&
    uint(t.id)&&t.id!=='0'&&uint(t.created_ns)&&(!BigInt(o.deadline)||BigInt(t.created_ns)<BigInt(o.deadline))&&
    [1,2,3,4,5].includes(t.status)&&[t.filled,t.remaining,t.held,t.gross,t.fee].every(n=>uint(n,128)));
  const [amount,price,filled,rest,held,gross,fee]=[o.amount,o.price,t.filled,t.remaining,t.held,t.gross,t.fee].map(BigInt);
  const dec=decimals[o.token],atLimit=filled*price/10n**BigInt(dec+2);
  check(filled+rest===amount&&(t.status===2)===(rest===0n)&&(filled===0n)===(gross===0n));
  if(t.status===5)check((o.kind===2||o.kind===3)&&!filled);
  if(o.kind===2)check(t.status===2||t.status===5);
  if(o.kind===1)check(t.status===2||t.status===3);
  // An expired order can still hold funds until a committed sweep.
  if(t.status===1)check(held>0n);
  if(held)check((t.status===1||t.status===4)&&held===(o.side?rest:bidHold(rest,price,dec)));
  const divisor=o.kind===3?2000n:1000n;
  check(fee<=gross/divisor);
  // An IOC or FOK can take at most 127 positive slices and never
  // becomes a maker. Each integer fee discards at most 999/1000.
  if(o.kind===1||o.kind===2)check(gross-1000n*fee<=127n*999n);
  if(!o.side)check(gross<=atLimit&&gross+fee+held<=bidHold(amount,price,dec));
  else if(filled){
    // Each execution earns a positive quote atom and can round down by
    // less than one. Only immediate orders have a lifetime 127-fill bound.
    const n=gross-(divisor-1n)*fee;
    check(atLimit<gross+n&&atLimit<gross+filled&&(![1,2].includes(o.kind)||atLimit<gross+127n));
  }
  return t;
}

export function checkedRecovery(r,o){
  checkedOrder(o);
  check(shape(r,'code state asset key side amount price kind deadline_ns revision order')&&
    Number.isInteger(r.code)&&r.code>=0&&r.code<=255&&[0,1,2].includes(r.state)&&
    r.asset===o.token&&r.key===o.key&&r.amount===o.amount&&r.side===o.side&&
    r.price===o.price&&r.kind===o.kind&&r.deadline_ns===o.deadline&&uint(r.revision));
  if(r.state!==0)check(r.code===0&&r.revision!=='0');
  if(r.state===2)checkedTicket(r.order,o);
  else check(r.order===null);
  return r;
}

// Pin the original authorization and its account across each async step.
// A prior closing attempt may be checked but never grants a second send.
export function recoveryRequest(item,current){
  const closing=item?.type==='closeUnusedOrder';
  const order=checkedOrder(closing?item.order:item);
  check(current.user===order.user&&current.book.asset===order.token&&text(current.principal)&&text(current.exchange));
  if(closing)check(shape(item,'type user key principal exchange order generation')&&
    item.user===order.user&&item.key===order.key&&text(item.generation)&&
    item.principal===current.principal&&item.exchange===current.exchange);
  return {type:'orderRecovery',user:order.user,principal:current.principal,
    exchange:current.exchange,order:Object.freeze({...order})};
}

export function recoveryResult(reply,request){
  check(reply&&reply.principal===request.principal&&reply.exchange===request.exchange&&
    reply.market===request.order.token&&request.user===request.order.user);
  const receipt=checkedRecovery(reply.receipt,request.order);
  if(request.type==='closeUnusedOrder'&&receipt.code===0)check(receipt.state!==0);
  return receipt;
}

// An accepted order can fill or close while the desk refreshes. Never
// replace the accepted ticket with an older, unrelated or reopened one.
export function winnerTicket(previous,current,order){
  checkedTicket(previous,order);
  checkedTicket(current,order);
  check(previous.id===current.id&&previous.created_ns===current.created_ns);
  if(previous.status===1){
    check(current.status!==5&&BigInt(current.filled)>=BigInt(previous.filled)&&
      BigInt(current.gross)>=BigInt(previous.gross)&&BigInt(current.fee)>=BigInt(previous.fee)&&
      BigInt(current.held)<=BigInt(previous.held));
    if(current.filled===previous.filled)check(current.gross===previous.gross&&current.fee===previous.fee);
  }else{
    check(current.status===previous.status&&current.filled===previous.filled&&
      current.gross===previous.gross&&current.fee===previous.fee&&
      (current.held===previous.held||current.status===4&&current.held==='0'));
  }
  return current;
}
