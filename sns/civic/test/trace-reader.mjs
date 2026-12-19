// The complete trace can exceed V8's 536,870,888 character string limit.
// Read the local replica response as bytes, preserve the complete trace and
// parse it in Python. Node needs only the fields used by the workload.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
const json=JSON.stringify;
export async function readLargeTrace(env,output) {
  const {serverClient,instancePath}=env.pic.client;
  const url=new URL(serverClient.baseUrl);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
  const body=json({canister_id:Buffer.from(env.canisterId.toUint8Array()).toString('base64')});
  const original={method:'POST',path:instancePath+'/read/get_memory_access_trace',
    headers:{'content-type':'application/json'},body};
  let request=original,raw;
  const deadline=Date.now()+120000;
  do{
    const reply=await serverClient.request(request);
    if(reply.status===202||reply.status===409){
      const state=await reply.json();
      if(reply.status===202 && state.state_label && state.op_id) {
        assert.match(state.state_label,/^[a-zA-Z0-9_=-]+$/);
        assert.match(state.op_id,/^[a-zA-Z0-9_=-]+$/);
        request={method:'GET',path:'/read_graph/'+state.state_label+'/'+state.op_id};
      }
    }else if(reply.status===200){
      raw=Buffer.from(await reply.arrayBuffer());
      if(raw.length>1024*1024)break;
      assert.ok('message' in JSON.parse(raw.toString()),'unexpected small response');
      raw=undefined;
    }else throw Error('Local trace request failed with status '+reply.status);
    await new Promise(resolve=>setTimeout(resolve,100));
  }while(Date.now()<deadline);
  assert.ok(raw && raw[0]===123,'missing local trace');
  console.log('PocketIC trace bytes',raw.length);
  const identity=Buffer.from('{"canister_id":'+json(env.canisterId.toText())+',');
  await writeFile(output,gzipSync(Buffer.concat([identity,raw.subarray(1)])));
  const summary=execFileSync('python3',['-B','-c',`
import gzip,json,sys
with gzip.open(sys.argv[1]) as f:trace=json.load(f)
assert trace['canister_id']==sys.argv[2]
assert trace['modules'] and trace['executions']
for mod in trace['modules'].values():
    for k in list(mod):
        if k!='origin_map_truncated':del mod[k]
for e in trace['executions']:
    for k in list(e):
        if k not in ('function','instructions','detail_truncated','attempt','instruction_profile'):del e[k]
    e['instruction_profile']=e.get('instruction_profile') is not None
print(json.dumps(trace))
`,output,env.canisterId.toText()],{maxBuffer:10*1024*1024});
  return JSON.parse(summary.toString());
}
