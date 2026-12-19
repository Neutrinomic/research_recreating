// Independent disposable pool. Restoring settings does not erase drift.
import {exercise} from './rotation.mjs';
export {args} from './wallet.mjs';

export async function seed(ctx) {
  await exercise(ctx, true);
}
