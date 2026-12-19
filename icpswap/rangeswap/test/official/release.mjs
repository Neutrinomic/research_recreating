import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

// SHA-256 of GitHub release assets, including GitHub's independent digest
// for each SHA256SUMS file. Use only these two exact releases.
export const releases = [
  {
    tag: '2026-03-09',
    sums: '4d0d9b3648e30672a3157ad47085f8c2ea2004a8087c89caae8f0137d1168104',
    ledger: '354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a',
  },
  {
    tag: '2026-02-02',
    sums: '4fd36cc254279fd3a24ce81bcefb3cf7781a0950ca071eb1ed727b7738797d01',
    ledger: 'e2d266d3834cecda2a8be8e87ecc435ebffe1a3ae490cd4a807889967e35927f',
  },
];
const did = '02a42599e3d2036a19dcfa53db04ad5a5271b0bd78ac1a5986b3dd361f33a99c';

export async function verified({tag, ledger, sums}) {
  async function load(name, sha) {
    const bytes = await readFile(new URL('../../target/official/' + tag + '-' + name, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, tag + ' ' + name);
    return bytes;
  }
  const lines = (await load('SHA256SUMS', sums)).toString().trim().split('\n');
  const hashes = new Map(lines.map(line => line.split(/\s+/).reverse()));
  assert.equal(hashes.size, lines.length);
  assert.equal(hashes.get('ledger.did'), did);
  assert.equal(hashes.get('ic-icrc1-ledger.wasm.gz'), ledger);
  await load('ledger.did', did);
  return {
    wasm: await load('ic-icrc1-ledger.wasm.gz', ledger),
    archiveHash: hashes.get('ic-icrc1-archive.wasm.gz'),
  };
}
