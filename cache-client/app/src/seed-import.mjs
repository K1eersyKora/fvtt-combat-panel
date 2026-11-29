import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DiskStore } from './store.mjs';
import { profileName, serverOrigin } from './profiles.mjs';
import { jsonFile, readJSON } from './shared.mjs';
import { withSeedPack } from './seed-pack.mjs';

const defaultDataRoot = () => path.join(process.env.LOCALAPPDATA ?? process.cwd(), 'FVTTCacheClient');

async function readProfiles(file) {
  const profiles = await readJSON(file, []);
  if (!Array.isArray(profiles)) throw new Error('Invalid client profiles.json');
  return profiles;
}

async function withImportLock(root, work) {
  await fs.mkdir(root, { recursive: true });
  const lock = path.join(root, '.fvtt-seed-import.lock');
  const handle = await fs.open(lock, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error(`Another import is using ${root} (lock: ${lock})`);
    throw error;
  });
  try {
    await handle.writeFile(String(process.pid));
    return await work();
  } finally {
    await handle.close();
    await fs.unlink(lock);
  }
}

async function importToCache(source, assetRoot, cacheDir) {
  return withSeedPack(source, assetRoot, async (manifest, stream) => {
    const store = await new DiskStore(cacheDir).init();
    const entries = [];
    for (const asset of manifest.assets) {
      const body = await stream(asset);
      try {
        await store.putStream(asset.sha256, body, { size: asset.bytes });
      } catch (error) {
        throw new Error(`${asset.url}: ${error.message}`, { cause: error });
      } finally {
        body.destroy();
      }
      entries.push({
        path: asset.url, hash: asset.sha256, size: asset.bytes, mime: asset.mime,
        headers: {}, retired: false, seeded: true
      });
    }
    await store.assetBatch(entries);
    return { verified: entries.length, bytes: manifest.totalBytes, packName: manifest.packName };
  });
}

export async function importSeed({ source, assetRoot, dataDir = defaultDataRoot(), cacheDir, profile, server, name }) {
  if ((profile && server) || (!profile && !server))
    throw new Error('Choose exactly one of --profile and --server');
  if (cacheDir) {
    if (profile) throw new Error('--cacheDir requires --server and does not modify profiles.json');
    const origin = serverOrigin(server);
    cacheDir = path.resolve(cacheDir);
    return withImportLock(cacheDir, async () => ({
      url: origin, cacheDir, ...await importToCache(source, assetRoot, cacheDir)
    }));
  }

  const root = path.resolve(dataDir);
  return withImportLock(root, async () => {
    const file = path.join(root, 'profiles.json');
    const profiles = await readProfiles(file);
    const origin = server && serverOrigin(server);
    let selected = profile ? profiles.find(p => p.id === profile) : profiles.find(p => p.url === origin);
    if (profile && !selected) throw new Error(`Profile does not exist: ${profile}`);
    const isNew = !selected;
    if (isNew) {
      const id = randomUUID();
      selected = { id, name: profileName(origin, name), url: origin, cacheDir: path.join(root, 'servers', id), port: 0 };
    }
    const target = path.resolve(selected.cacheDir);
    const url = serverOrigin(selected.url);
    // A custom profile may point its cache to the profile directory itself.
    const write = () => importToCache(source, assetRoot, target);
    const result = target === root ? await write() : await withImportLock(target, write);
    if (isNew) await jsonFile(file, [...profiles, selected]);
    return { profile: selected.id, url, cacheDir: target, ...result };
  });
}

if (isMainThread && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        pack: { type: 'string' }, assetRoot: { type: 'string' }, profile: { type: 'string' },
        server: { type: 'string' }, name: { type: 'string' }, dataDir: { type: 'string' },
        cacheDir: { type: 'string' }, 'list-profiles': { type: 'boolean' }
      }
    });
    if (values['list-profiles']) {
      const profiles = await readProfiles(path.join(values.dataDir ?? defaultDataRoot(), 'profiles.json'));
      console.log(JSON.stringify(profiles));
    } else {
      if (!values.pack) throw new Error('Usage: seed-import.mjs --pack ZIP_OR_DIRECTORY (--server URL | --profile ID)');
      console.log(JSON.stringify(await importSeed({ ...values, source: values.pack })));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
