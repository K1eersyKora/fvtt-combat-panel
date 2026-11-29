import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';

export async function digestStream(stream, limit = Infinity) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('Asset exceeds declared size');
    hash.update(chunk);
  }
  return { size, hash: hash.digest('hex') };
}

export class AssetIntegrityError extends Error {}

export function verifyAssetStream(hash, { size, maxBytes = Infinity } = {}) {
  const hasher = createHash('sha256');
  const limit = Math.min(size ?? Infinity, maxBytes);
  let received = 0;
  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > limit) return callback(new AssetIntegrityError('Asset exceeds declared size'));
      hasher.update(chunk);
      callback(null, chunk);
    },
    flush(callback) {
      if ((size !== undefined && received !== size) || hasher.digest('hex') !== hash)
        return callback(new AssetIntegrityError('Asset size or SHA-256 mismatch'));
      callback();
    }
  });
  return { stream, size: () => received };
}
