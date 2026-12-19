// The same installed cohort misses the threshold and recovers all deposits.
import {runSale} from './sale-refund.mjs';
export {args} from './harness.mjs';
export const seed = ctx => runSale(ctx, true);
