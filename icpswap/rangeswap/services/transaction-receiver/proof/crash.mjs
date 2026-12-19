// Standalone disposable process for the pre-dispatch restart check. The
// runner supplies only a private tmpdir fixture and a synthetic archive key.
import {transactionReceiver} from '../receiver.mjs';
import {methods,wire,encode} from './test-codec.mjs';

process.once('message', async ({path,key,identity,page})=>{
  const actor={network:identity.network,wasm:identity.wasm,principal:identity.controller,
    canisterId:identity.pool,wire,async update(method) {
      if(method===methods[0]) return encode(page);
      if(method===methods[2]) process.exit(17);
      throw Error('Unexpected method');
    }};
  const session=transactionReceiver({path,key,identity,actor,create:true});
  await session.sync();
  throw Error('The receiver never reached the ACK dispatch boundary');
});
