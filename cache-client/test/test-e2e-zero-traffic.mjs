import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { digestStream } from '../app/src/asset-stream.mjs';
import { encodeResourcePath, inside } from '../app/src/catalog.mjs';
import { manifestName, parseSeedManifest, seedFormat, verifySeedPack } from '../app/src/seed-pack.mjs';
import { atomic, mime, sha } from '../app/src/shared.mjs';
import { writeSeedZip } from '../tools/write-seed-zip.mjs';

const exec = promisify(execFile);
const source = path.resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    clientRoot: { type: 'string' }, syncRoot: { type: 'string' }, releaseDir: { type: 'string' },
    report: { type: 'string' }, native: { type: 'boolean' }
  }
});
const clientRoot = path.resolve(values.clientRoot ?? source);
const syncRoot = path.resolve(values.syncRoot ?? source);
const runtime = values.clientRoot ? path.join(clientRoot, 'runtime', 'node.exe') : process.execPath;
const fromApp = createRequire(path.join(clientRoot, 'app', 'package.json'));
const { WebSocket, WebSocketServer } = fromApp('ws');
const { startServer } = await import(pathToFileURL(path.join(syncRoot, 'app/src/server.mjs')));
const { DiskStore } = await import(pathToFileURL(path.join(clientRoot, 'app/src/store.mjs')));

const tempParent = path.join(os.tmpdir(), 'fvtt-cache-generic-test');
await fs.mkdir(tempParent, { recursive: true });
const temp = await fs.mkdtemp(path.join(tempParent, 'e2e-'));
const cleanup = [];
const tests = {};
const report = {
  status: 'FAIL', version: '0.2.0', node: process.versions.node, startedAt: new Date().toISOString(),
  scope: 'Synthetic loopback Foundry HTTP and WebSocket fixture, Windows PowerShell, the desktop host and sync gateway',
  counters: 'HTTP static asset request counts and response body bytes, excluding HTTP headers, catalogue metadata and WebSocket frames.',
  tests
};

const statusPath = '/__fcc/local/status';
const powerShellArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File'];
const dataRoot = path.join(temp, 'Foundry Data');
const fixtures = [
  ['modules/demo-3d/models/city.glb', 12 * 1024 * 1024],
  ['modules/demo-3d/models/detail.gltf', '{"asset":{"version":"2.0"}}'],
  ['worlds/demo-world/maps/dungeon.webp', 8187],
  ['worlds/demo-world/maps/hero \u5934\u50cf%.PNG', 179],
  ['worlds/demo-world/maps/cover.jpeg', 562],
  ['systems/demo-sys/sfx/hit.ogg', 32768],
  ['systems/demo-sys/sfx/tone.wav', 2048],
  ['systems/demo-sys/sfx/theme.mp3', 6014],
  ['systems/demo-sys/sfx/empty.wav', 0]
];
const selections = [
  'modules/demo-3d/models', '/worlds/demo-world/maps/', 'systems/demo-sys/sfx',
  '/modules/demo-3d/models/detail.gltf'
].join(',');
const fileFor = asset => path.join(dataRoot, asset.path);
const urlFor = member => encodeResourcePath('/' + member);
const assets = new Map(fixtures.map(([member]) => {
  const url = urlFor(member);
  return [url, { path: member, url, mime: mime(member) }];
}));

async function check(name, run) {
  try {
    tests[name] = { status: 'PASS', ...await run() };
    console.log(name + ' PASS');
  } catch (error) {
    tests[name] = { status: 'FAIL', error: error.message };
    throw error;
  }
}

function meter(server) {
  let measured = {};
  server.prependListener('request', (req, res) => {
    const url = urlFor(decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1));
    if (!assets.has(url)) return;
    const entry = measured[url] ??= { requests: 0, bytes: 0 };
    entry.requests++;
    for (const method of ['write', 'end']) {
      const original = res[method];
      res[method] = function (chunk, encoding, ...args) {
        if (typeof chunk === 'string') entry.bytes += Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : undefined);
        if (ArrayBuffer.isView(chunk)) entry.bytes += chunk.byteLength;
        return original.call(this, chunk, encoding, ...args);
      };
    }
  });
  return {
    reset() { measured = {}; },
    snapshot() {
      const paths = structuredClone(measured);
      return {
        requests: Object.values(paths).reduce((sum, value) => sum + value.requests, 0),
        bytes: Object.values(paths).reduce((sum, value) => sum + value.bytes, 0),
        paths
      };
    }
  };
}

const request = (base, target, options) => fetch(base + target, { signal: AbortSignal.timeout(45_000), ...options });
async function json(base, target, options) {
  const response = await request(base, target, options);
  assert.ok(response.ok, target + ' HTTP ' + response.status + ' ' + (response.ok ? '' : await response.text()));
  return response.json();
}
const readJSON = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const digest = file => digestStream(createReadStream(file));
const etagFor = asset => '"fcc-' + asset.sha256 + '"';

async function checkAsset(base, asset, requestPath = asset.url) {
  const response = await request(base, requestPath);
  assert.equal(response.status, 200, requestPath);
  assert.equal(response.headers.get('content-length'), String(asset.bytes), requestPath);
  assert.equal(response.headers.get('content-type'), asset.mime, requestPath);
  assert.equal(response.headers.get('etag'), etagFor(asset), requestPath);
  assert.deepEqual(await digestStream(response.body, asset.bytes), { size: asset.bytes, hash: asset.sha256 }, requestPath);
}

async function shell(script, args, options = {}) {
  return exec('powershell.exe', [...powerShellArgs, script, ...args], { windowsHide: true, timeout: 120_000, ...options });
}

async function interactiveImport(script, directory, profileDir) {
  const child = spawn('powershell.exe', [...powerShellArgs, script, '-DataDir', profileDir, '-NodePath', runtime],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: 45_000 });
  let output = '', errors = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Interactive import failed: ' + output + errors)));
  });
  child.stdin.end('"' + directory + '"\r\n1\r\n');
  await done;
  return JSON.parse(output.trim().split(/\r?\n/).at(-1));
}

function readyLine(child) {
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4096); });
  const lines = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Process did not announce its loopback listener')), 15_000);
    const done = (callback, value) => { clearTimeout(timeout); callback(value); };
    lines.once('line', line => {
      try { done(resolve, JSON.parse(line)); } catch (error) { done(reject, error); }
    });
    child.once('error', error => done(reject, error));
    child.once('exit', code => done(reject, new Error('Process exited ' + code + ': ' + stderr)));
  });
}

async function closeDesktop(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => child.kill(), 8000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.stdin.end('quit\n');
  });
}

async function startDesktop(profileRoot) {
  const child = spawn(runtime, [path.join(clientRoot, 'app/src/desktop-host.mjs'), '--data-dir', profileRoot], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  });
  cleanup.push(() => closeDesktop(child));
  const ready = new URL((await readyLine(child)).url);
  assert.equal(ready.hostname, '127.0.0.1');
  const headers = { 'x-fcc-app': ready.searchParams.get('token'), 'content-type': 'application/json' };
  return (method, payload) => json(ready.origin, '/api/' + method, {
    headers, ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {})
  });
}

async function waitForInvalidation(local, baseline) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const state = await json(local, statusPath);
    if (state.invalidations > baseline) return state.invalidations - baseline;
    await delay(50);
  }
  throw new Error('No WebSocket invalidation received');
}

async function packageChecks(root, archiveName, expected) {
  const checksums = await readJSON(path.join(root, 'SHA256SUMS.json'));
  const files = (await fs.readdir(root, { recursive: true, withFileTypes: true }))
    .filter(item => item.isFile()).map(item => path.relative(root, path.join(item.parentPath, item.name)).replaceAll('\\', '/'));
  assert.deepEqual(files.filter(file => file !== 'SHA256SUMS.json').sort(), checksums.map(item => item.path).sort());
  for (const name of expected) assert.ok(files.includes(name), archiveName + ': missing ' + name);
  for (const item of checksums) {
    assert.deepEqual(await digest(path.join(root, item.path)), { size: item.bytes, hash: item.sha256 }, item.path);
  }
  const archive = values.releaseDir ? await digest(path.join(values.releaseDir, archiveName)) : null;
  return { archive: archiveName, payloadFilesVerified: checksums.length, ...archive && { bytes: archive.size, sha256: archive.hash } };
}

async function invalidPackCases(manifest, packRoot, packScript, gatewayURL) {
  const entry = manifest.assets.find(asset => asset.path.endsWith('/dungeon.webp'));
  const body = await fs.readFile(fileFor(entry));
  const single = { ...manifest, assetCount: 1, totalBytes: entry.bytes, assets: [entry] };
  const archive = async (name, seed, data, extra = false) => {
    const output = path.join(packRoot, name + '.zip');
    const text = Buffer.from(JSON.stringify(seed));
    const members = [
      { name: manifestName, bytes: text.length, stream: () => [text] },
      { name: entry.path, bytes: data.length, stream: () => [data] }
    ];
    if (extra) members.push({ name: 'extra.bin', bytes: 1, stream: () => [Buffer.from([0])] });
    await writeSeedZip(output, members);
    return output;
  };
  const bad = Buffer.from(body);
  bad[0] ^= 255;
  const rejectedRoot = path.join(temp, 'rejected');
  const tampered = await archive('wrong-hash', single, bad);
  await assert.rejects(shell(packScript, ['-Pack', tampered, '-Server', gatewayURL, '-DataDir', rejectedRoot, '-NodePath', runtime]),
    /Asset size or SHA-256 mismatch/);
  await assert.rejects(fs.access(path.join(rejectedRoot, 'profiles.json')), { code: 'ENOENT' });
  await assert.rejects(verifySeedPack(await archive('extra-member', single, body, true)), /members and sizes/);
  const escape = { ...entry, path: 'worlds/demo-world/../dungeon.webp', url: '/worlds/demo-world/%2e%2e/dungeon.webp' };
  assert.throws(() => parseSeedManifest(JSON.stringify({ ...single, assets: [escape] })), /Invalid seed asset/);
  assert.throws(() => parseSeedManifest(JSON.stringify({
    ...single, assets: [entry, entry], assetCount: 2, totalBytes: entry.bytes * 2
  })), /Duplicate seed asset/);
  const oversize = 256 * 1024 * 1024 + 1;
  assert.throws(() => parseSeedManifest(JSON.stringify({
    ...single, totalBytes: oversize, assets: [{ ...entry, bytes: oversize }]
  })), /Invalid seed asset/);
  return { tamperedSHA256: true, extraMember: true, traversal: true, duplicate: true, oversize: true };
}

try {
  for (const [member, content] of fixtures) {
    const asset = assets.get(urlFor(member));
    const file = fileFor(asset);
    await fs.mkdir(path.dirname(file), { recursive: true });
    if (typeof content === 'string') {
      await fs.writeFile(file, content);
    } else {
      const chunk = Buffer.alloc(64 * 1024, member.length);
      await pipeline(Readable.from((function* () {
        for (let remaining = content; remaining > 0; remaining -= chunk.length) yield chunk.subarray(0, remaining);
      })()), createWriteStream(file));
    }
    const { size, hash } = await digest(file);
    Object.assign(asset, { bytes: size, sha256: hash });
  }
  await fs.writeFile(path.join(dataRoot, 'worlds/demo-world/maps/world.json'), '{}');
  const foundry = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const asset = assets.get(urlFor(pathname.slice(1)));
      if (asset && ['GET', 'HEAD'].includes(req.method)) {
        const file = fileFor(asset);
        res.writeHead(200, { 'content-type': asset.mime, 'content-length': (await fs.stat(file)).size });
        if (req.method === 'HEAD') res.end();
        else await pipeline(createReadStream(file), res);
      } else if (['/join', '/game'].includes(pathname)) {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Foundry test fixture</title><h1>Fixture join</h1>');
      } else {
        res.writeHead(404).end();
      }
    } catch (error) {
      res.destroy(error);
    }
  });
  const upstreamMeter = meter(foundry);
  const simulator = new WebSocketServer({ server: foundry, path: '/socket.io/' });
  simulator.on('connection', client => client.send('42["session",{"userId":"fixture-player"}]'));
  await new Promise((resolve, reject) => { foundry.once('error', reject); foundry.listen(0, '127.0.0.1', resolve); });
  cleanup.push(async () => {
    for (const socket of simulator.clients) socket.terminate();
    await new Promise(resolve => simulator.close(resolve));
    await new Promise(resolve => foundry.close(resolve));
  });
  const gatewaySettings = {
    upstream: 'http://127.0.0.1:' + foundry.address().port, bind: '127.0.0.1', port: 0,
    cacheDir: path.join(temp, 'gateway'), dataRoot
  };
  const gateway = await startServer(gatewaySettings);
  cleanup.push(() => gateway.close());
  const gatewayMeter = meter(gateway.server);
  const expectTraffic = (expected = {}) => {
    const upstream = upstreamMeter.snapshot(), sync = gatewayMeter.snapshot();
    assert.deepEqual(upstream.paths, expected, 'Foundry traffic');
    assert.deepEqual(sync.paths, expected, 'Gateway traffic');
    return { upstream, gateway: sync };
  };
  const resetTraffic = () => { upstreamMeter.reset(); gatewayMeter.reset(); };
  const profileRoot = path.join(temp, 'player-profile');
  let profile;

  await check('1-build-and-import', async () => {
    const packRoot = path.join(temp, 'seed output');
    const zip = path.join(packRoot, 'Fixture assets.zip');
    const packScript = path.join(clientRoot, 'Import-Offline-Pack.ps1');
    const args = ['--dataRoot', dataRoot, '--paths', selections, '--outZip', zip, '--packName', 'Fixture assets'];
    const build = await exec(runtime, [path.join(clientRoot, 'tools/build-offline-pack.mjs'), ...args],
      { windowsHide: true, timeout: 120_000 });
    assert.equal(build.stderr, '');
    const built = JSON.parse(build.stdout);
    assert.equal(built.verified, assets.size);
    const zipSum = await readJSON(zip + '.sha256.json');
    assert.deepEqual(await digest(zip), { size: zipSum.bytes, hash: zipSum.sha256 });
    const listing = await exec('tar.exe', ['-tf', zip], { windowsHide: true });
    assert.equal(listing.stdout.trim().split(/\r?\n/).length, assets.size + 1);
    assert.ok(listing.stdout.includes(manifestName));

    const output = await shell(packScript, ['-Pack', zip, '-Server', gateway.url, '-DataDir', profileRoot, '-NodePath', runtime]);
    assert.equal(output.stderr, '');
    const imported = JSON.parse(output.stdout);
    [profile] = await readJSON(path.join(profileRoot, 'profiles.json'));
    assert.equal(profile.id, imported.profile);
    assert.equal(profile.name, new URL(gateway.url).host);
    assert.equal(profile.url, gateway.url);
    assert.equal(imported.verified, assets.size);
    const store = await new DiskStore(profile.cacheDir).init();
    assert.equal(Object.keys(store.index.assets).length, assets.size);
    for (const asset of assets.values()) {
      const indexed = store.lookup(asset.url);
      assert.equal(indexed?.hash, asset.sha256);
      assert.equal(indexed.size, asset.bytes);
      assert.ok(await store.getBlob(asset.sha256, asset.bytes));
    }

    await shell(path.join(clientRoot, 'Build-Offline-Pack.ps1'), [
      '-DataRoot', dataRoot, '-Paths', selections, '-OutZip', zip, '-PackName', 'Fixture assets', '-ManifestOnly', '-NodePath', runtime
    ]);
    const manifestFile = path.join(packRoot, manifestName);
    const manifest = await readJSON(manifestFile);
    const manifestSum = await readJSON(manifestFile + '.sha256.json');
    assert.deepEqual(await digest(manifestFile), { size: manifestSum.bytes, hash: manifestSum.sha256 });
    assert.equal(manifest.format, seedFormat);
    assert.equal(manifest.assetCount, assets.size);
    assert.equal(manifest.totalBytes, imported.bytes);
    assert.deepEqual(manifest.assets, manifest.assets.map(asset => assets.get(asset.url)));

    // Put the declared files beside the manifest for the no-argument import.
    for (const asset of manifest.assets) {
      const destination = path.join(packRoot, asset.path);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(fileFor(asset), destination);
    }
    const reimport = await interactiveImport(packScript, packRoot, profileRoot);
    assert.equal(reimport.profile, profile.id);
    assert.equal(reimport.verified, assets.size);
    const shared = manifest.assets.find(asset => asset.path.endsWith('/dungeon.webp'));
    const legacyName = 'classic-seed-manifest.json';
    const legacyRoot = path.join(temp, 'legacy');
    await fs.mkdir(legacyRoot);
    await atomic(path.join(legacyRoot, legacyName), JSON.stringify({
      schema: 1, pack: 'Classic offline cache', counts: { webp: 1 }, totalBytes: shared.bytes,
      assets: [{ path: shared.url, module: 'demo-world', size: shared.bytes, mime: shared.mime, sha256: shared.sha256 }]
    }));
    const legacyArchive = path.join(legacyRoot, 'classic.zip');
    await exec('tar.exe', ['-c', '--format', 'zip', '-f', legacyArchive, '-C', legacyRoot, legacyName, '-C', dataRoot, shared.path],
      { windowsHide: true });
    const legacyImport = await shell(packScript, [
      '-Pack', legacyArchive, '-Server', gateway.url, '-CacheDir', path.join(temp, 'legacy-cache'), '-NodePath', runtime
    ]);
    assert.equal(JSON.parse(legacyImport.stdout).verified, 1);
    const rejectionChecks = await invalidPackCases(manifest, packRoot, packScript, gateway.url);
    return {
      assetsVerified: imported.verified, bytesVerified: imported.bytes, largestAssetBytes: Math.max(...manifest.assets.map(asset => asset.bytes)),
      archiveSHA256: zipSum.sha256, standardZipReadable: true, manifestOnly: true, interactiveDirectoryImport: true,
      legacyZipImport: true, rejectionChecks, ...expectTraffic()
    };
  });

  const api = await startDesktop(profileRoot);
  const largest = assets.get('/modules/demo-3d/models/city.glb');
  const changing = assets.get('/systems/demo-sys/sfx/hit.ogg');
  let local;
  await check('2-seeded-first-access', async () => {
    resetTraffic();
    const available = await api('profiles');
    assert.equal(available.version, '0.2.0');
    assert.ok(available.profiles.some(candidate => candidate.id === profile.id));
    const connected = await api('connect', { id: profile.id });
    assert.equal(connected.mode, 'accelerated');
    local = connected.url;
    const start = await json(local, statusPath);
    assert.match(await (await request(local, '/join')).text(), /Fixture join/);
    await Promise.all([...assets.values()].map(asset => checkAsset(local, asset)));
    await checkAsset(local, largest, largest.url.replace('demo', '%64emo') + '?v=2');
    const hits = await json(local, statusPath);
    assert.equal(hits.cacheHits, assets.size + 1);
    assert.equal(hits.downloadedBytes, 0);
    assert.equal(hits.integrityFailures, 0);
    return { assetsVerified: assets.size, queryAndPercentEncodingHit: true, cacheHits: hits.cacheHits,
      localBytes: hits.localBytes, clientStartRssBytes: start.rssBytes, clientPeakRssBytes: hits.peakRssBytes, ...expectTraffic() };
  });

  await check('3-websocket-invalidation', async () => {
    resetTraffic();
    const before = await json(local, statusPath);
    const socket = new WebSocket(local.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket');
    cleanup.push(() => socket.terminate());
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Fixture session was not relayed')), 10_000);
      socket.once('message', data => {
        clearTimeout(timeout);
        assert.match(String(data), /fixture-player/);
        resolve();
      });
      socket.once('error', error => { clearTimeout(timeout); reject(error); });
    });
    const replacement = Buffer.alloc(changing.bytes + 23, 0xc3);
    await fs.writeFile(fileFor(changing), replacement);
    Object.assign(changing, { bytes: replacement.length, sha256: sha(replacement) });
    const invalidations = await waitForInvalidation(local, before.invalidations);
    for (const asset of assets.values()) await checkAsset(local, asset);
    const after = await json(local, statusPath);
    assert.equal(after.downloads - before.downloads, 1);
    assert.equal(after.downloadedBytes - before.downloadedBytes, changing.bytes);
    return { invalidations, changedAsset: changing.url, unaffectedLocalHits: assets.size - 1,
      ...expectTraffic({ [changing.url]: { requests: 1, bytes: changing.bytes } }) };
  });

  await check('4-cold-cache-http', async () => {
    resetTraffic();
    const coldApi = await startDesktop(path.join(temp, 'empty-profile'));
    assert.deepEqual((await coldApi('profiles')).profiles, []);
    const profile = await coldApi('save', { url: gateway.url });
    assert.equal(profile.name, new URL(gateway.url).host);
    const connected = await coldApi('connect', { id: profile.id });
    const cold = connected.url;
    assert.equal((await json(cold, statusPath)).downloads, 0);
    await checkAsset(cold, largest);
    const first = expectTraffic({ [largest.url]: { requests: 1, bytes: largest.bytes } });
    resetTraffic();
    await checkAsset(cold, largest);
    const tag = etagFor(largest);
    const cached = await request(cold, largest.url, { headers: { 'if-none-match': 'W/' + tag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('etag'), tag);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
    const range = await request(cold, largest.url, { headers: { range: 'bytes=0-4095', 'if-range': tag } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), 'bytes 0-4095/' + largest.bytes);
    assert.deepEqual(await digestStream(range.body, 4096), await digestStream(
      createReadStream(fileFor(largest), { start: 0, end: 4095 }), 4096));
    const head = await request(cold, largest.url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(largest.bytes));
    const state = await json(cold, statusPath);
    assert.equal(state.downloads, 1);
    assert.equal(state.downloadedBytes, largest.bytes);
    assert.equal(state.integrityFailures, 0);
    return { firstAccess: first, subsequent: expectTraffic(), etagStatus: cached.status, rangeStatus: range.status,
      rangeBytes: 4096, headStatus: head.status };
  });

  if (values.clientRoot && values.syncRoot) {
    await check('release-checksums', async () => ({
      client: await packageChecks(clientRoot, 'FVTT-Cache-Client-0.2.0.zip', [
        'FVTT-Cache-Client.exe', 'runtime/node.exe', 'Microsoft.Web.WebView2.Core.dll',
        'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll', 'Import-Offline-Pack.ps1', 'README.md'
      ]),
      sync: await packageChecks(syncRoot, 'FVTT-Cache-Sync-0.2.0.zip', [
        'runtime/node.exe', 'Start-Sync-Server.ps1', 'server-config.example.json', 'nginx.example.conf', 'Caddyfile.example'
      ])
    }));
    await check('gateway-launcher', async () => {
      const file = path.join(temp, 'gateway-config.json');
      await atomic(file, JSON.stringify({ ...gatewaySettings, cacheDir: path.join(temp, 'gateway-launcher') }));
      const child = spawn('powershell.exe', [...powerShellArgs, path.join(syncRoot, 'Start-Sync-Server.ps1'), '-Config', file],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      cleanup.push(async () => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          await exec('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        }
      });
      const info = await readyLine(child);
      assert.ok(info.port > 0);
      assert.equal(info.bind, '127.0.0.1');
      assert.equal((await json('http://127.0.0.1:' + info.port, '/__fcc/hello')).version, '0.2.0');
      return { loopback: true, portAssignedByOS: true, version: '0.2.0' };
    });
  }

  if (values.native) {
    await check('native-windows-launcher', async () => {
      assert.ok(values.clientRoot, '--native requires an extracted portable client');
      const smoke = path.join(temp, 'native-smoke');
      const data = path.join(temp, 'native-profile');
      await exec(path.join(clientRoot, 'FVTT-Cache-Client.exe'),
        ['--smoke', smoke, '--data-dir', data, '--smoke-game-url', local],
        { windowsHide: true, timeout: 60_000, env: { ...process.env, TEMP: temp, TMP: temp } });
      const error = await fs.readFile(path.join(smoke, 'native-error.txt'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      assert.equal(error, null);
      const launcher = JSON.parse(await readJSON(path.join(smoke, 'native-smoke.json')));
      const game = JSON.parse(await readJSON(path.join(smoke, 'native-game.json')));
      assert.match(launcher.title, /FVTT/);
      assert.equal(launcher.servers, 0);
      assert.equal(game.title, 'Foundry test fixture');
      assert.equal(game.url, local + '/join');
      const screens = ['native-ui.png', 'native-game.png'];
      for (const name of screens) assert.ok((await fs.stat(path.join(smoke, name))).size > 100);
      return { launcher: launcher.title, startsWithEmptyProfiles: true, webView2GameWindow: true, capturedPngs: screens.length };
    });
  }
  report.status = 'PASS';
} catch (error) {
  report.error = error.message;
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  report.cleanup = 'PASS';
  for (const close of cleanup.reverse()) {
    try { await close(); } catch (error) { report.cleanup = 'FAIL'; console.error(error.message); }
  }
  try {
    const [parent, directory] = await Promise.all([fs.realpath(tempParent), fs.realpath(temp)]);
    assert.ok(parent !== directory && inside(parent, directory));
    await fs.rm(directory, { recursive: true, maxRetries: 5 });
  } catch (error) {
    report.cleanup = 'FAIL';
    console.error(error.message);
  }
  if (report.cleanup === 'FAIL') { report.status = 'FAIL'; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  if (values.report) await atomic(path.resolve(values.report), JSON.stringify(report, null, 2) + '\n');
}
