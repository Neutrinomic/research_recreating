// Disposable encrypted local store for the rehearsal only. The caller holds
// the ephemeral, nonextractable key across reader restarts. No key file.
import {randomBytes, randomUUID, webcrypto} from 'node:crypto';
import {link, open, readFile, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {sha} from './verify.mjs';

export const fixtureKey = () => webcrypto.subtle.generateKey({name: 'AES-GCM', length: 256},
  false, ['encrypt', 'decrypt']);

export function fixtureVault(directory, key) {
  const params = (path, iv) => ({name: 'AES-GCM', iv, additionalData: Buffer.from(path)});
  const location = path => join(directory, sha(path));
  return Object.freeze({
    async get(path) {
      let sealed;
      try {
        sealed = await readFile(location(path));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      try {
        const clear = await webcrypto.subtle.decrypt(params(path, sealed.subarray(0, 12)), key, sealed.subarray(12));
        return new Uint8Array(clear);
      } catch {
        throw new Error('sealed object failed authentication');
      }
    },
    async create(path, bytes) {
      const iv = randomBytes(12);
      const sealed = await webcrypto.subtle.encrypt(params(path, iv), key, bytes);
      const scratch = join(directory, randomUUID());
      const file = await open(scratch, 'wx', 0o600);
      try {
        try {
          await file.writeFile(Buffer.concat([iv, new Uint8Array(sealed)]));
          await file.sync();
        } finally {
          await file.close();
        }
        try {
          await link(scratch, location(path));
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
        const dir = await open(directory, 'r');
        try { await dir.sync(); } finally { await dir.close(); }
      } finally {
        await unlink(scratch);
      }
    },
  });
}
