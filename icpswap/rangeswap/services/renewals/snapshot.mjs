// The successor used the predecessor's recorded path during compilation.
// Map just that prefix to its preserved successor source, without rewriting either tree.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const target=fileURLToPath(new URL('../../target/',import.meta.url));
const before=join(target,'src-candidate11')+'/';
const after=join(target,'src-upgrade1112')+'/';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const [build,snapshot,n] of [['candidate11',before,1194],['upgrade1112',after,1245]]) {
  const sources=readFileSync(join(target,build,'rangeswap.source-before.json'));
  const sha=readFileSync(join(target,build,'rangeswap.SHA256SUMS'),'utf8');
  assert.ok(sha.split('\n').includes(digest(sources)+'  rangeswap.source-before.json'));
  const inputs=JSON.parse(sources);
  assert.equal(inputs.length,n);
  let local=0;
  for(const entry of inputs) {
    const mapped=entry.path.startsWith(before);
    if(mapped) local++;
    const path=mapped?snapshot+entry.path.slice(before.length):entry.path;
    const bytes=readFileSync(path);
    assert.equal(bytes.length,entry.bytes,path);
    assert.equal(digest(bytes),entry.sha256,path);
  }
  assert.ok(local>0);
  console.log(build,n,'inputs verified,',local,'preserved snapshot paths');
}
