// Disposable PocketIC fixture. Only the test host publishes, using fixed
// values and the test principals provisioned by the ordinary desk launcher.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeFileSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, rm, symlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {seed as desk} from '../exchange/test/desk.mjs';
import {identity} from '../exchange/test/ledgers.mjs';

export const args=()=>[null];

export async function seed(ctx) {
  assert.equal(process.env.ICRC_DESK_PRICES,'1');
  // The opt-in guard has its own startup publications and ten-second
  // cadence so that a user has time to review a specific round.
  if(process.env.ICRC_DESK_GUARD==='1')return desk(ctx);
  const {baseline,call,callAs,pic}=ctx;
  const levels=[0n,6_000_000_000_000n,300_000_000_000n,750_000_000n,15_000_000_000n];
  const advance=pic.advanceTime.bind(pic);
  // connect() serializes operations and advances PocketIC from elapsed host
  // time. Use that same clock, so a quiet tab never busy-polls. Skip missed
  // rounds instead of replaying prices with fabricated historical clocks.
  let elapsed=0, round=1n;
  pic.advanceTime=async ms=>{
    await advance(ms);
    elapsed+=ms;
    if(elapsed<4000)return;
    elapsed=0;
    ++round;
    await pic.tick();
    for(let asset=1;asset<=4;asset++){
      assert.equal(await call(baseline,'begin_prices',asset,1n,round),0);
      for(let slot=0;slot<5;slot++){
        assert.equal(await callAs(identity(81+slot),baseline,'report_price',asset,1n,round,slot,levels[asset]),0);
      }
    }
    await pic.tick(4);
  };
  return desk(ctx);
}

if(import.meta.main && !process.env.NODE_TEST_CONTEXT) {
  const app=resolve(import.meta.dirname,'../exchange');
  const {values}=parseArgs({options:{
    port:{type:'string',default:'4174'},
    artifact:{type:'string'},guard:{type:'boolean'},
  }});
  const artifact=values.artifact??join(app,'artifacts','guard','exchange.manifest.json');
  assert(/^\d{1,5}$/.test(values.port)&&Number(values.port)<=65535,'Invalid loopback port');
  assert(process.env.POCKET_IC_BIN,'Set POCKET_IC_BIN to the local PocketIC executable.');
  await mkdir(join(app,'target'),{recursive:true});
  const tmp=await mkdtemp(join(app,'target/local-rounds.'));
  const stop=join(tmp,'stop');
  const shutdown=()=>writeFileSync(stop,'');
  process.on('SIGINT',shutdown);
  process.on('SIGTERM',shutdown);
  try{
    await mkdir(join(tmp,'operations'));
    await mkdir(join(tmp,'exchange'));
    await symlink(join(app,'test'),join(tmp,'exchange/test'));
    await symlink(join(app,'test/node_modules'),join(tmp,'node_modules'));
    const scenario=join(tmp,'operations/staged-desk.mjs');
    await copyFile(import.meta.filename,scenario);
    if(!values.guard)console.log('PocketIC only. The first desk action after each four-second interval supplies new test prices. No catch-up rounds.');
    const child=spawn('cdk-rsx',['test','--artifact',resolve(artifact),
      '--scenario',scenario,'--output',join(tmp,'receipt.json')],{
      cwd:app,stdio:'inherit',detached:true,
      env:{...process.env,ICRC_DESK_PRICES:'1',ICRC_DESK_GUARD:values.guard?'1':'',ICRC_DESK_STOP:stop,
        ICRC_DESK_PORT:values.port,ICRC_DESK_PARENT:String(process.pid)},
    });
    const [exit]=await once(child,'close');
    process.exitCode=exit??1;
  }finally{
    process.off('SIGINT',shutdown);
    process.off('SIGTERM',shutdown);
    await rm(tmp,{recursive:true,force:true});
  }
}
