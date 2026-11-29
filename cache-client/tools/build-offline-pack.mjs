import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { digestStream } from '../app/src/asset-stream.mjs';
import { encodeResourcePath, inside } from '../app/src/catalog.mjs';
import { atomic, mime, safeURLPath, sha } from '../app/src/shared.mjs';
import {
  manifestName, packagePath, parseSeedManifest, seedAssetURL, seedFormat, seedLimits, verifySeedPack
} from '../app/src/seed-pack.mjs';
import { writeSeedZip } from './write-seed-zip.mjs';

async function selectPath(root, selection) {
  const raw = selection.replaceAll('\\', '/').replace(/\/+$/, '');
  const relative = raw.replace(/^\//, '');
  const literal = '/' + relative;
  const url = raw.startsWith('/') ? raw : encodeResourcePath(literal);
  const normalized = safeURLPath(url);
  if (normalized.includes('?')) throw new Error('Asset selections must omit URL queries: ' + selection);
  const decoded = decodeURIComponent(normalized).slice(1);
  const candidates = [decoded];
  if (!raw.startsWith('/')) {
    try {
      candidates.push(decodeURIComponent(raw));
    } catch {
      // Percent signs are also valid in literal relative paths.
    }
  }
  for (const member of new Set(candidates)) {
    safeURLPath(encodeResourcePath('/' + member));
    if (!packagePath.test(member)) throw new Error('Select paths under modules, worlds or systems: ' + selection);
    const source = path.join(root, member);
    if (await fs.lstat(source).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })) return member;
  }
  throw new Error('Asset selection does not exist: ' + selection);
}

async function packageAssets(root, selections) {
  const files = new Map();
  async function visit(member, selected = false) {
    const source = path.join(root, member);
    const info = await fs.lstat(source);
    if (info.isSymbolicLink()) {
      if (selected) throw new Error('Asset selection is a link: ' + member);
      return;
    }
    const real = await fs.realpath(source);
    if (!inside(root, real)) throw new Error('Asset selection is outside Foundry Data: ' + member);
    if (info.isDirectory()) {
      for (const name of (await fs.readdir(real)).sort()) await visit(member + '/' + name);
      return;
    }
    const url = seedAssetURL(member);
    if (!info.isFile() || !url) {
      if (selected) throw new Error('Asset selection is outside the gateway allowlist: ' + member);
      return;
    }
    if (files.has(member)) return;
    if (info.size > seedLimits.assetBytes) throw new Error('Resource exceeds 256 MiB: ' + member);
    const { size, hash } = await digestStream(createReadStream(real), seedLimits.assetBytes);
    if (size !== info.size) throw new Error('Resource changed while hashing: ' + member);
    files.set(member, { file: real, asset: { url, path: member, bytes: size, mime: mime(member), sha256: hash } });
  }
  for (const selection of selections) await visit(await selectPath(root, selection), true);
  return [...files.values()];
}

async function main() {
  const { values } = parseArgs({
    options: {
      dataRoot: { type: 'string' }, paths: { type: 'string', multiple: true },
      outZip: { type: 'string' }, packName: { type: 'string' }, manifestOnly: { type: 'boolean' }
    }
  });
  const selections = values.paths?.flatMap(group => group.split(',').map(item => item.trim()).filter(Boolean));
  if (!values.dataRoot || !values.outZip || !selections?.length || !/\.zip$/i.test(values.outZip))
    throw new Error('Usage: build-offline-pack.mjs --dataRoot DIRECTORY --paths PATH[,PATH] --outZip FILE.zip [--packName NAME] [--manifestOnly]');
  const dataRoot = await fs.realpath(values.dataRoot);
  const output = path.resolve(values.outZip);
  const files = await packageAssets(dataRoot, selections);
  const manifest = {
    format: seedFormat, packName: values.packName?.trim() || path.basename(output, path.extname(output)),
    createdAt: new Date().toISOString(), assetCount: files.length,
    totalBytes: files.reduce((sum, { asset }) => sum + asset.bytes, 0),
    assets: files.map(({ asset }) => asset)
  };
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  if (body.length > seedLimits.manifestBytes) throw new Error('Seed manifest is too large');
  parseSeedManifest(body.toString('utf8'));
  const saveChecksum = (file, bytes, sha256) =>
    atomic(file + '.sha256.json', JSON.stringify({ path: path.basename(file), bytes, sha256 }, null, 2) + '\n');

  if (values.manifestOnly) {
    const manifestFile = path.join(path.dirname(output), manifestName);
    await atomic(manifestFile, body);
    await saveChecksum(manifestFile, body.length, sha(body));
    console.log(JSON.stringify({ manifest: manifestFile, assets: manifest.assetCount, bytes: manifest.totalBytes }));
    return;
  }

  await fs.mkdir(path.dirname(output), { recursive: true });
  const staging = output + '.' + randomUUID() + '.part';
  try {
    await writeSeedZip(staging, [
      { name: manifestName, bytes: body.length, stream: () => [body] },
      ...files.map(({ file, asset }) => ({ name: asset.path, bytes: asset.bytes, stream: () => createReadStream(file) }))
    ]);
    const verification = await verifySeedPack(staging);
    const { size, hash } = await digestStream(createReadStream(staging));
    await fs.rename(staging, output);
    await saveChecksum(output, size, hash);
    console.log(JSON.stringify({ archive: output, sha256: hash, ...verification }));
  } finally {
    await fs.unlink(staging).catch(() => {});
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
