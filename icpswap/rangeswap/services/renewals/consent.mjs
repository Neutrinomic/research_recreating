// ICRC-21 Candid envelope for the exact generated Wire update.
import {IDL} from '@icp-sdk/core/candid';

const metadata=IDL.Record({language:IDL.Text,utc_offset_minutes:IDL.Opt(IDL.Int16)});
const request=IDL.Record({method:IDL.Text,arg:IDL.Vec(IDL.Nat8),user_preferences:IDL.Record({
  metadata,device_spec:IDL.Opt(IDL.Variant({GenericDisplay:IDL.Null,FieldsDisplay:IDL.Null}))})});
const value=IDL.Variant({
  Text:IDL.Record({content:IDL.Text}),
  TokenAmount:IDL.Record({decimals:IDL.Nat8,amount:IDL.Nat64,symbol:IDL.Text}),
  TimestampSeconds:IDL.Record({amount:IDL.Nat64}),DurationSeconds:IDL.Record({amount:IDL.Nat64}),
});
const display=IDL.Variant({GenericDisplayMessage:IDL.Text,
  FieldsDisplayMessage:IDL.Record({intent:IDL.Text,fields:IDL.Vec(IDL.Tuple(IDL.Text,value))})});
const error=IDL.Record({description:IDL.Text});
const response=IDL.Variant({Ok:IDL.Record({metadata,consent_message:display}),
  Err:IDL.Variant({UnsupportedCanisterCall:error,ConsentMessageUnavailable:error,
    InsufficientPayment:error,GenericError:IDL.Record({error_code:IDL.Nat,description:IDL.Text})})});
export function consentRequest({method,argumentHex}) {
  return IDL.encode([request],[{method,arg:Buffer.from(argumentHex,'hex'),
    user_preferences:{metadata:{language:'en',utc_offset_minutes:[]},device_spec:[{GenericDisplay:null}]}}]);
}
export function consentText(bytes) {
  const [reply]=IDL.decode([response],bytes);
  const text=reply.Ok?.consent_message?.GenericDisplayMessage;
  if(!text) throw Error('Pool consent display unavailable');
  return text;
}
