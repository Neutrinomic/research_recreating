import assert from 'node:assert/strict';
import {fresh} from './business.mjs';
import {capture} from './capture.mjs';
export {args} from '../../test/transactions/matrix-flow.mjs';

export async function seed(ctx) {
  assert.equal(ctx.baseline.wasmSha256,process.env.AUDIT_FRESH_WASM);
  return capture(ctx,ctx.baseline,await fresh(ctx));
}
