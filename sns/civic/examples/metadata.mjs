// Review the exact public patch. No network request or image decoder is
// involved in displaying untrusted text and a logo commitment.
import {createHash} from 'node:crypto';

const fields=['name','description','url','logo'];
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(n);return b};
const len=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b};

export function commitment(id,patch){
  const h=createHash('sha256').update('civic/metadata/v1\0').update(u64(id)).update(u64(patch.revision));
  for(const field of fields){
    const value=patch[field];
    if(value===null) h.update(len(0xffff_ffff));
    else {
      const bytes=Buffer.from(value.some,'utf8');
      h.update(len(bytes.length)).update(bytes);
    }
  }
  return Array.from(h.digest());
}

export function asPatch(revision,fieldsToSet){
  if(!fieldsToSet || Array.isArray(fieldsToSet) || typeof fieldsToSet!=='object' ||
      !Object.keys(fieldsToSet).length || Object.entries(fieldsToSet).some(([k,v])=>!fields.includes(k)||typeof v!=='string'))
    throw Error('Use a JSON object with one or more strings named name, description, url or logo.');
  return {revision,...Object.fromEntries(fields.map(k=>[k,Object.hasOwn(fieldsToSet,k)?{some:fieldsToSet[k]}:null]))};
}

export function printProfile(record,edit=false){
  for(const key of fields){
    const text=record[key]?.some;
    if(edit && text===undefined)continue;
    const rendered=text===undefined?'Unset':key==='logo'?
      'PNG data URI, SHA-256 '+createHash('sha256').update(text).digest('hex'):JSON.stringify(text);
    console.log('  '+key+'   '+rendered);
  }
}

export function verifyReview(id,decision,review){
  const digest=commitment(id,review.patch);
  if(decision.id!==id || decision.action.tag!=='ManageSnsMetadata' ||
     !Buffer.from(digest).equals(Buffer.from(decision.action.value.digest)))
    throw Error('Profile commitment changed. Check the proposal again.');
  return digest;
}
