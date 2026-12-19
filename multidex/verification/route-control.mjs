// Unmodified release, same ledgers and exact retry terms as the fault fixture.
import {args, prepare, settle} from './route-trap.mjs';
export {args};

export async function seed(ctx) {
  const state = await prepare(ctx);
  await settle(ctx,ctx.baseline,state);
  return {fills:2, journalEntries:1, replayEntries:0, ledgerWrites:0};
}
