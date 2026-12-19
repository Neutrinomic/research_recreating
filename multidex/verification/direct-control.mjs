// Fresh release with the same full book and sale as the KEEP fixture.
import {args, fullBook, settle} from './direct-trap.mjs';
export {args};

export async function seed(ctx) {
  const state = await fullBook(ctx);
  await settle(ctx, ctx.baseline, state);
  return {fills: 1, journalEntries: 1, replayEntries: 0, ledgerWrites: 0,
    archived: 125, directReceipts: 126, feeAtoms: 300300};
}
