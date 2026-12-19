// A deterministic test codec for controlling responses. The installed
// scenario exercises the real generated Wire codecs and pool controller.
export const encode=v=>Buffer.from(JSON.stringify(v,(_,x)=>
  typeof x==='bigint'?{big:String(x)}:x instanceof Uint8Array?[...x]:x));
export const decode=b=>JSON.parse(Buffer.from(b).toString(),(_,x)=>typeof x?.big==='string'?BigInt(x.big):x);
export const methods=['read_transactions','prepare_transaction_index','delete_synced_data'];
export const wire=Object.fromEntries(methods.map(methodName=>[methodName,
  {methodName,mode:'update',encodeRequest:encode,decodeRequest:decode,decodeResponse:decode}]));
