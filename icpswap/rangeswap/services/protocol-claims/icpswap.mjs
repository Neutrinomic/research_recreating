// Match the original Motoko field names and Nat values in the headless
// client. Keep reads bounded and report any unindexed prefix.
import {Principal} from '@icp-sdk/core/principal';
import {createClaimReader} from './client.mjs';

export function icpswapViews(options) {
  const reader=createClaimReader(options);
  return Object.freeze({
    async getTokenAmountState() {
      const row=await reader.state();
      return {ok:{token0Amount:row.inventory0,token1Amount:row.inventory1,
        swapFee0Repurchase:row.protocol0,swapFee1Repurchase:row.protocol1,
        swapFeeReceiver:Principal.fromUint8Array(row.receiver).toText()}};
    },

    async getClaimLog({cursor=null,limit=16}={}) {
      const p=await reader.page({cursor,limit});
      return {lines:p.json,next:p.next,through:p.through,high:p.high,
        unindexedRecords:p.unindexed_records,complete:p.complete};
    }
  });
}
