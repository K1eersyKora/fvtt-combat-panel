import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { openSeedZip, zipLimits } from './seed-zip.mjs';
import { digestStream } from './asset-stream.mjs';
import { catalogKey, encodeResourcePath, inside } from './catalog.mjs';
import { mime, validHash } from './shared.mjs';

export const manifestName = 'fvtt-seed-manifest.json';
export const seedFormat = 'fvtt-cache-seed-v1';
export const seedLimits = { assetBytes: 256 * 1024 * 1024, manifestBytes: 16 * 1024 * 1024 };
export const packagePath = /^(?:modules|worlds|systems)(?:\/[^/]+)*$/;

export function seedAssetURL(member) {
  if (typeof member !== 'string' || !packagePath.test(member) || member.split('/').length < 3) return null;
  try {
    return catalogKey(encodeResourcePath('/' + member));
  } catch {
    return null;
  }
}

export function parseSeedManifest(raw, { legacy = false } = {}) {
  const manifest = JSON.parse(raw);
  if (!Array.isArray(manifest?.assets) || manifest.assets.length < 1 ||
      manifest.assets.length >= zipLimits.memberCount)
    throw new Error('Invalid seed asset count');
  const packName = legacy ? manifest.pack : manifest.packName;
  if (typeof packName !== 'string' || !packName.trim() ||
      (legacy ? manifest.schema !== 1 : manifest.format !== seedFormat ||
        manifest.assetCount !== manifest.assets.length || typeof manifest.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(manifest.createdAt))))
    throw new Error('Invalid or unsupported seed manifest');

  const names = new Set();
  let totalBytes = 0;
  const assets = manifest.assets.map(entry => {
    const member = legacy && typeof entry?.path === 'string' && entry.path.startsWith('/')
      ? entry.path.slice(1) : entry?.path;
    const url = seedAssetURL(member);
    const declaredURL = legacy ? entry?.path : entry?.url;
    const bytes = legacy ? entry?.size : entry?.bytes;
    if (!url || typeof declaredURL !== 'string' ||
        catalogKey(declaredURL) === null || decodeURIComponent(declaredURL) !== '/' + member ||
        !Number.isSafeInteger(bytes) || bytes < 0 || bytes > seedLimits.assetBytes ||
        !validHash(entry.sha256) || entry.mime !== mime(member))
      throw new Error('Invalid seed asset entry: ' + String(declaredURL));
    const key = member.toLowerCase();
    if (names.has(key)) throw new Error('Duplicate seed asset path: ' + member);
    names.add(key);
    totalBytes += bytes;
    return { url, path: member, bytes, mime: entry.mime, sha256: entry.sha256 };
  });
  if (manifest.totalBytes !== totalBytes) throw new Error('Seed manifest total bytes do not match its entries');
  return { format: seedFormat, packName, createdAt: manifest.createdAt, assetCount: assets.length, totalBytes, assets };
}

function selectManifest(names) {
  if (names.includes(manifestName)) return manifestName;
  // Older exports used a package-specific filename and a schema-1 manifest.
  const legacy = names.filter(name => /^[a-z0-9_-]+-seed-manifest\.json$/i.test(name));
  if (legacy.length !== 1) throw new Error('Expected exactly one seed manifest');
  return legacy[0];
}

export async function withSeedPack(source, assetRoot, consume) {
  const info = await fs.stat(source);
  if (info.isDirectory()) {
    const name = selectManifest(await fs.readdir(source));
    const manifestFile = path.join(source, name);
    const info = await fs.lstat(manifestFile);
    if (!info.isFile() || info.size > seedLimits.manifestBytes) throw new Error('Missing or oversized seed manifest');
    const manifest = parseSeedManifest(await fs.readFile(manifestFile, 'utf8'), { legacy: name !== manifestName });
    const root = await fs.realpath(assetRoot ?? source);
    return consume(manifest, async asset => {
      const file = await fs.realpath(path.join(root, asset.path));
      if (!inside(root, file)) throw new Error('Asset is outside seed directory: ' + asset.path);
      const info = await fs.stat(file);
      if (!info.isFile() || info.size !== asset.bytes) throw new Error('Asset size mismatch: ' + asset.path);
      return createReadStream(file);
    });
  }

  if (!info.isFile() || assetRoot) throw new Error('Use a seed ZIP or directory. --assetRoot requires a directory.');
  const zip = await openSeedZip(source);
  try {
    const name = selectManifest([...zip.members.keys()]);
    const length = zip.members.get(name).length;
    if (!length || length > seedLimits.manifestBytes) throw new Error('Missing or oversized seed manifest');
    const chunks = [];
    let received = 0;
    for await (const chunk of await zip.stream(name, length)) {
      received += chunk.length;
      if (received > length) throw new Error('Seed manifest exceeds declared ZIP size');
      chunks.push(chunk);
    }
    if (received !== length) throw new Error('Truncated seed manifest');
    const manifest = parseSeedManifest(Buffer.concat(chunks).toString('utf8'), { legacy: name !== manifestName });
    if (zip.members.size !== manifest.assetCount + 1 ||
        manifest.assets.some(asset => zip.members.get(asset.path)?.length !== asset.bytes))
      throw new Error('ZIP members and sizes must match the seed manifest exactly');
    return await consume(manifest, asset => zip.stream(asset.path, asset.bytes));
  } finally {
    await zip.close();
  }
}

export async function verifySeedPack(source, assetRoot) {
  return withSeedPack(source, assetRoot, async (manifest, stream) => {
    for (const asset of manifest.assets) {
      const result = await digestStream(await stream(asset), asset.bytes);
      if (result.size !== asset.bytes || result.hash !== asset.sha256)
        throw new Error('Asset size or SHA-256 mismatch: ' + asset.url);
    }
    return { verified: manifest.assetCount, bytes: manifest.totalBytes, packName: manifest.packName };
  });
}
