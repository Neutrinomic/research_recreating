import {display} from './amounts.mjs';

export const priceErrors=Object.freeze({
  22:'Fresh price unavailable. Wait for a new publication and refresh. Direct cancellation remains available.',
  23:'Price review changed. Refresh and review the current mark and book.',
  24:'Limit above 100 times the mark. Review a lower price.',
  25:'Limit below 1% of the mark. Review a higher price.',
  26:'Crossing limit outside 5% of the mark. Review a new limit.'
});
const unavailable='Price review unavailable. Refresh before replacing. You can still cancel directly.';
const SECOND=1_000_000_000n,MAX_AGE=180n*SECOND;
const decimal=(v,bits=64)=>typeof v==='string'&&/^(0|[1-9]\d{0,38})$/.test(v)&&BigInt(v)<1n<<BigInt(bits);
const positive=(v,bits)=>v!=='0'&&decimal(v,bits);
const matches=(q,item)=>q.asset===(item.asset??item.token)&&q.side===item.side&&q.price===item.price;
const price=v=>display(v,8)+' ckUSDC';
const fields=['code','rule','asset','side','price','epoch','round','mark','touch',
  'observed_ns','applied_ns','source','now_ns','conversion'];
const terms=['rule','conversion','epoch','round','mark','touch'];
const failureCodes=[24,25,26];

// A staged request always identifies a pricing epoch, including a legacy one.
// A partial group of terms must never be treated as an older authorization.
export function boundGuard(item){
  if(!item||typeof item!=='object')return false;
  const staged=item.type==='stageReplace'||item.type==='stageReplaceStatus';
  if(!Object.hasOwn(item,'rule'))return terms.every(k=>k==='epoch'&&staged||!Object.hasOwn(item,k));
  return terms.every(k=>Object.hasOwn(item,k))&&item.rule===2&&item.conversion===1&&
    positive(item.epoch)&&positive(item.round)&&positive(item.mark,128)&&decimal(item.touch,128);
}

function check(ok){
  if(!ok)throw Error(unavailable);
}
function checked(q,item){
  check(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).length===fields.length&&
    fields.every(k=>Object.hasOwn(q,k))&&matches(q,item)&&[1,2,3,4].includes(q.asset)&&
    [0,1].includes(q.side)&&positive(q.price,128)&&positive(q.now_ns));
  if(q.rule===0){
    check(q.code===0&&q.source===0&&q.conversion===0&&
      ['epoch','round','mark','touch','observed_ns','applied_ns'].every(k=>q[k]==='0'));
    return null;
  }
  check(q.rule===2&&q.conversion===1);
  if(q.code===22)throw Error(priceErrors[22]);
  check(boundGuard(q)&&[1,2].includes(q.source)&&positive(q.observed_ns)&&positive(q.applied_ns));
  const observed=BigInt(q.observed_ns),applied=BigInt(q.applied_ns),now=BigInt(q.now_ns);
  check(observed<=applied&&applied<=now);
  const age=now-observed;
  if(age>MAX_AGE)throw Error(priceErrors[22]);

  // Compare integer E8 ticks independently of the exchange implementation.
  const mark=BigInt(q.mark),touch=BigInt(q.touch),p=BigInt(q.price);
  const crossing=touch!==0n&&(q.side?p<=touch:p>=touch);
  const low=crossing?mark-mark/20n:(mark+99n)/100n;
  const high=crossing?mark+mark/20n:mark*100n;
  const code=p>mark*100n?24:p*100n<mark?25:p<low||p>high?26:0;
  check(q.code===code);
  return {low,high,crossing,age};
}

// Recovery checks the decision's mark, even after expiry or publisher rotation.
// A valid price permits a later business refusal, including a funding shortfall.
export function checkedGuardEvidence(item,reply){
  try{
    if(!boundGuard(item))return false;
    const {receipt:r,evidence:q}=reply;
    if(item.rule!==2)return r.rule===1&&!Object.hasOwn(reply,'evidence')&&!failureCodes.includes(r.code);
    return r.rule===2&&!!checked(q,item)&&q.now_ns===r.when_ns&&
      (item.deadline==='0'||BigInt(r.when_ns)<BigInt(item.deadline))&&
      terms.every(k=>q[k]===item[k])&&q.code===(failureCodes.includes(r.code)?r.code:0);
  }catch{return false;}
}

export async function guardRead(post,item,current){
  const asset=item.asset??item.token;
  const q=await post({type:'priceGuard',user:item.user,asset,side:item.side,price:item.price});
  check(q&&(current.guard?.rule!==2||q.rule===2));
  return q;
}

export function guardReview(item,q){
  const info=q===null?null:checked(q,item);
  if(!info)return {item,pairs:[],refusal:false,expires:Infinity};
  if(item.epoch!==undefined&&item.epoch!==q.epoch)throw Error(priceErrors[23]);
  const {age,crossing,low,high}=info;
  const {rule,conversion,epoch,round,mark,touch}=q;
  const book=touch==='0'?'None':(q.side?'Bid ':'Ask ')+price(touch);
  const pairs=[
    ['Price guard','Rule 2 · Local test only · 1 USD = 1 ckUSDC'],
    ['Publication',(q.source===1?'Primary':'Anchor fallback')+' · Epoch '+epoch+' · Round '+round+
      ' · '+display(age,9)+' s old at review'],
    ['Reference mark',price(mark)],
    ['Best opposite',book+(crossing?' · Crosses':' · Does not cross')],
    ['Allowed range',price(low)+' to '+price(high)+' inclusive'+(crossing?' · Within 5% of mark':' · 1% to 100 times mark')],
    ['Guard result',q.code?priceErrors[q.code]:'Limit accepted at review. Execution prices can differ from the mark.'],
    ['If terms change','A different epoch, round, mark or best opposing price stops replacement before cancellation.']
  ];
  return {item:{...item,rule,conversion,epoch,round,mark,touch},pairs,refusal:q.code!==0,
    expires:Number(MAX_AGE-age)/1_000_000};
}

export function guardStatus(q,asset){
  try{
    if(!checked(q,{asset,side:0,price:'1'}))return 'Price guard off · This venue has no mark-based limit checks.';
    return 'Price guard on · Local test only · 1 USD = 1 ckUSDC · Mark at refresh '+price(q.mark)+
      '. Limits must be within 1% to 100 times the mark and within 5% when crossing. Fills can differ from the mark.';
  }catch(error){
    return error.message===priceErrors[22]?'Price guard on · '+priceErrors[22]:
      'Price guard status unavailable. Refresh before trading. Direct cancellation remains available.';
  }
}
