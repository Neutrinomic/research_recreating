// Pin existing prepared artifacts and imported test fixtures before use.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Principal} from '@icp-sdk/core/principal';

const app=new URL('../../../',import.meta.url);
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const bytes=p=>p.toUint8Array();
const named=name=>Principal.selfAuthenticating(new TextEncoder().encode('release-images/'+name));
export const alice=named('Alice'),bob=named('Bob'),approver=named('approval'),guest=Principal.anonymous();
export const registryPin='37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e';
export const poolPin='562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1';

const dependencies=await readFile(new URL('../proof/dependencies.sha256',import.meta.url),'utf8');
for(const row of dependencies.trim().split('\n')){
  const [pin,name]=row.split('  ');
  assert.match(name,/^(?:test|target|peers|services)\//);
  assert.equal(sha(await readFile(new URL(name,app))),pin,'fixture '+name);
}
const {args}=await import(new URL('test/chunked.mjs',app));
export {args};

export async function peers(){
  const {provision}=await import(new URL('services/registry/test/provision.mjs',app));
  const {install,seed:wallet,client}=await import(new URL('services/registry/test/wallet.mjs',app));
  const {loadPool}=await import(new URL('services/registry/test/rehearse.mjs',app));
  const dir=new URL('target/registry/guarded9-main/build/',app);
  const file=ext=>new URL('registry.'+ext,dir);
  const manifest=JSON.parse(await readFile(file('manifest.json')));
  const checked=async ext=>{
    const row=manifest.outputs.find(o=>o.path===fileURLToPath(file(ext)));
    const data=await readFile(file(ext));
    assert.equal(data.length,row.bytes);
    assert.equal(sha(data),row.sha256);
    return data;
  };
  const wasm=await checked('wasm');
  assert.equal(sha(wasm),registryPin);
  for (const ext of ['wire.runtime.mjs','wire.codec.mjs','wire.ts']) await checked(ext);
  const wire=await import(file('wire.ts'));
  const {createPayloadCodec}=await import(file('wire.runtime.mjs'));
  const desc=JSON.parse(await checked('wire.json'));
  const init=desc.constructor;
  const codec=createPayloadCodec({schema:init.request,bytes:init.requestBytes,
    allocation:init.requestAllocation,depth:init.requestDepth,nodes:init.requestNodes},desc.types);
  const pool=await loadPool(fileURLToPath(new URL('target/candidate10/',app)));
  assert.equal(sha(pool.wasm),poolPin);
  return {registry:{wasm,arg:codec.encode([null]),wire},pool,install,wallet,client,provision};
}
export function actor(ctx,who,image=ctx.baseline){
  return (name,...args)=>ctx.callAs(who,image,name,...args);
}
export const PART=512*1024;
export const hashOf=image=>Uint8Array.from(Buffer.from(sha(image),'hex'));
export const tag=(registry,role,session,version,image,kind='active')=>({
  registry,role,session,version,kind,size:image.length,sha256:sha(image),
});
export const upload=(owner,session,image,part,hash=hashOf(image))=>owner('upload_wasm_chunk',session,
  hash,image.length,part,image.subarray(part*PART,(part+1)*PART));
export async function stage(owner,session,image){
  const digest=hashOf(image);
  for(let i=0;i<Math.ceil(image.length/PART);i++){
    assert.equal(await upload(owner,session,image,i,digest),0);
  }
  assert.equal(await owner('combine_wasm_chunks',session),0);
}
export async function initialize(ctx,target,role){
  const registry=bytes(target), controller=actor(ctx,ctx.sender), a=actor(ctx,alice), b=actor(ctx,bob);
  const reviewer=actor(ctx,approver), read=actor(ctx,guest);
  const args=[registry,role,bytes(alice),bytes(bob),bytes(approver)];
  assert.equal(await read('release_state'),null);
  await assert.rejects(a('configure',...args),/controller required/);
  assert.equal(await controller('configure',registry,role,bytes(guest),bytes(bob),bytes(approver)),1);
  assert.equal(await controller('configure',registry,role,bytes(alice),bytes(bob),bytes(bob)),1);
  assert.equal(await controller('configure',...args),0);
  assert.equal(await controller('configure',...args),2);
  return {controller,a,b,reviewer,read,registry};
}
