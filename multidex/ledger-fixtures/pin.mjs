// Fixed release identity. Refresh these constants only after checking a new
// official release, its SHA256SUMS, and the source at the release commit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const tag = 'ledger-suite-icrc-2026-03-09';
const commit = 'cf41372e3d4dc1accfe2c09a7969f8bddc729dc1';
const release = 'https://github.com/dfinity/ic/releases/download/' + tag;
const wasmName = 'ic-icrc1-ledger.wasm';
const fileHash = {
  SHA256SUMS: '4d0d9b3648e30672a3157ad47085f8c2ea2004a8087c89caae8f0137d1168104',
  'ledger.did': '02a42599e3d2036a19dcfa53db04ad5a5271b0bd78ac1a5986b3dd361f33a99c',
  'ic-icrc1-ledger.wasm.gz': '354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a',
  'ic-icrc1-ledger.wasm': 'a273d741019b4324b22e2e64cfb0239de148ae9693e8801102a04118dfd383c0',
};
const cache = fileURLToPath(new URL('./.cache/', import.meta.url));
mkdirSync(cache, { recursive: true });
function verify(name, bytes) {
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha, fileHash[name], 'Unexpected SHA-256 for ' + name);
}
function store(path, bytes) {
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, bytes, { flag: 'wx' });
  renameSync(temp, path);
}
function get(name, url, pin = name) {
  const path = cache + name;
  const cached = existsSync(path);
  const bytes = cached ? readFileSync(path) : execFileSync('curl', [
    '--fail', '--location', '--silent', '--show-error', '--retry', '2',
    '--proto', '=https', '--proto-redir', '=https', '--max-time', '90', url,
  ], { maxBuffer: 8 * 1024 * 1024 });
  verify(pin, bytes);
  if (!cached) store(path, bytes);
  return bytes;
}
const checksums = get('SHA256SUMS', release + '/SHA256SUMS').toString('utf8').trim().split('\n');
for (const name of ['ledger.did', wasmName + '.gz']) {
  assert.ok(checksums.some(line => line.trim().split(/\s+/).join(' ') === fileHash[name] + ' ' + name));
}
const candid = get('ledger.did', release + '/ledger.did');
const gzip = get(wasmName + '.gz', release + '/' + wasmName + '.gz');
get('source.did', 'https://raw.githubusercontent.com/dfinity/ic/' + commit +
  '/rs/ledger_suite/icrc1/ledger/ledger.did', 'ledger.did');
get('reference.wasm.gz', 'https://download.dfinity.systems/ic/' + commit +
  '/canisters/' + wasmName + '.gz', wasmName + '.gz');
const wasm = gunzipSync(gzip, { maxOutputLength: 16 * 1024 * 1024 });
verify(wasmName, wasm);
const module = new WebAssembly.Module(wasm);
function metadata(name) {
  const sections = WebAssembly.Module.customSections(module, 'icp:public ' + name);
  assert.equal(sections.length, 1, 'Expected one ' + name + ' section');
  return Buffer.from(sections[0]);
}
assert.equal(metadata('git_commit_id').toString('ascii').trim(), commit);
assert.ok(metadata('candid:service').equals(candid), 'Embedded Candid must match release Candid');
store(cache + wasmName, wasm);
console.log(JSON.stringify({ tag, commit, fileHash }, null, 2));
