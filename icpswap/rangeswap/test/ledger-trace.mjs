import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import * as app from './rehearse.mjs';

// Preserve any installer supplied by the pool rehearsal for larger modules.
export const args = app.args;
export const requestId = 7n;

// Check the economic effect independently through the actual ledger client.
// Both scenarios start at slot zero and use a first-attempt wallet swap.
export async function inspectTransfer(f, op, step, inbound) {
  const token = inbound ? f.token0 : f.token1;
  const leg = inbound ? op.funding : op.output;
  const history = await token.history();
  const index = inbound ? 1 : 0;
  assert.equal(history.log_length, BigInt(index + 1));
  assert.equal(history.blocks.length, index + 1);
  assert.deepEqual(history.archived_blocks, []);
  const {id, block} = history.blocks[index];
  const {btype, tx} = Object.fromEntries(block.Map);
  const fields = Object.fromEntries(tx.Map);
  assert.equal(id, BigInt(index));
  assert.equal(btype.Text, inbound ? '2xfer' : '1xfer');
  assert.equal(fields.op.Text, 'xfer');
  const account = owner => [{Blob: owner.toUint8Array()}];
  assert.deepEqual(fields.from.Array, account(inbound ? app.alice : f.canisterId));
  assert.deepEqual(fields.to.Array, account(inbound ? f.canisterId : app.alice));
  assert.deepEqual(fields.spender?.Array, inbound ? account(f.canisterId) : undefined);
  assert.equal(fields.amt.Nat, leg.gross - leg.fee);
  assert.equal(fields.fee.Nat, leg.fee);
  assert.ok(fields.ts.Nat > 0n && fields.ts.Nat < f.expires);
  const memo = Buffer.alloc(24);
  memo.write('rsxswap1');
  memo.writeBigUInt64BE(requestId, 8);
  memo[18] = inbound ? 0 : 1;
  memo[19] = 2; // ICRC-2 swap
  assert.deepEqual(Buffer.from(fields.memo.Blob), memo);
  assert.equal(typeof leg.execution?.some, 'bigint');
  const balances = await f.desk('balances');
  return {
    step, execution: String(leg.execution.some), request: Number(op.id),
    gross: Number(leg.gross), fee: Number(leg.fee), legState: leg.state,
    receipt: String(leg.block?.some ?? 'absent'), settled: op.settled,
    free: Number(inbound ? balances.available0 : balances.available1),
    held: Number(inbound ? balances.reserved0 : balances.reserved1),
    blocks: Number(history.log_length), ledgerBlock: Number(id),
    wallet: Number(await token.balance(app.alice)), vault: Number(await token.balance(f.canisterId)),
  };
}

export async function save(workflow, before, after) {
  assert.equal(before.execution, after.execution);
  if (process.env.CDK_RSX_OBSERVATIONS) {
    await writeFile(process.env.CDK_RSX_OBSERVATIONS, JSON.stringify({
      workflow, version: 1, execution: before.execution, checkpoints: [before, after],
    }), {flag: 'wx'});
  }
}
