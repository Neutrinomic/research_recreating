// Rehearse pool KEEP on an already upgraded registry. The two-image
// registry KEEP check invokes rotation10.mjs directly against guarded9.
import {prepare,verify} from './rotation10.mjs';
export {args} from './wallet.mjs';
export async function seed(ctx) {
  await verify({...ctx,state:await prepare(ctx),current:ctx.baseline});
}
