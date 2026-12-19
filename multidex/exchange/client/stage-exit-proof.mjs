// A withdrawal can outlive the session and its matching gateway record.
// Only a matching receipt or an exact, definitive refusal ends the warning.
const check=ok=>{
  if(!ok)throw Error('Withdrawal unconfirmed. Keep both receipts and check status again.');
};
const equal=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&
  Object.keys(a).every(field=>Object.hasOwn(b,field)&&a[field]===b[field]);
const nat=v=>typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)&&BigInt(v)<1n<<64n;

export function exitTicket({item,fee},tx){
  check(tx?.key===item.key&&tx.kind===2&&tx.asset===item.token&&tx.amount===item.amount&&
    tx.expires===item.expires&&tx.fee===fee&&nat(tx.created)&&tx.created!=='0'&&
    BigInt(tx.created)<BigInt(tx.expires)&&[1,2,3,4,5,6,7].includes(tx.status)&&
    [0,1,2].includes(tx.attempts)&&([1,6].includes(tx.status)===(tx.attempts===0))&&
    nat(tx.block)&&(tx.status===4||tx.block==='0'));
  return tx;
}

export function exitEvidence(record,request,result,current){
  const {item,stage,ledger}=record;
  check(current.user===item.user&&current.principal===stage.principal&&current.exchange===stage.exchange&&
    current.ledgers[item.token]===ledger&&request.user===item.user&&request.key===item.key&&
    result?.principal===stage.principal&&result.exchange===stage.exchange&&equal(result.request,request));
  const read=request.type==='status';
  if(read)check(result.code===0&&(!result.entry||equal(result.entry.item,item)));
  else if(request.type==='withdraw')check(equal(request,item));
  else check(['retryTransfer','recover','cancelTransfer','reconcile'].includes(request.type));
  const recent=current.history.find(t=>t.key===item.key);
  if(result.tx?.status){
    const tx=exitTicket(record,result.tx);
    if(recent){
      exitTicket(record,recent);
      check(recent.created===tx.created&&recent.attempts===tx.attempts&&recent.block===tx.block&&recent.status===tx.status);
    }
    return {tx};
  }
  check(!recent);
  if(read){
    check(equal(result.tx,{status:0,asset:0,amount:'0',kind:0,key:'0',created:'0',expires:'0',
      fee:'0',block:'0',attempts:0})&&result.entry?.stage==='returned'&&!result.entry.result?.tx);
  }else check(request.type==='withdraw'&&!result.tx);
  const refusal=read?result.entry.result?.code:result.code;
  check([1,2,3,4,5,6,7,9,10,12,18,19].includes(refusal));
  return {refusal};
}
