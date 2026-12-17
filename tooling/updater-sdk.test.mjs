import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { rcUpdaterPlugin } from './rc-updater.mjs';

const require = createRequire(import.meta.url);
const directory = mkdtempSync(join(tmpdir(), 'echobuddy-sdk-'));
const bundle = join(directory, 'sdk.cjs');
await build({ stdin: { contents: 'module.exports={NsisUpdater:require("electron-updater").NsisUpdater,ElectronHttpExecutor:require("electron-updater/out/electronHttpExecutor.js").ElectronHttpExecutor}', resolveDir: process.cwd() },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], define: { 'process.resourcesPath': JSON.stringify(join(directory, 'resources')) }, plugins: [rcUpdaterPlugin], logLevel: 'silent' });
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'electron' ? { autoUpdater: new EventEmitter() } : originalLoad.call(this, name, ...args); };
const { NsisUpdater, ElectronHttpExecutor } = require(bundle);
test.after(() => { Module._load = originalLoad; });
const controllerBundle = join(directory, 'controller.cjs');
await build({ entryPoints: ['electron/updater.ts'], outfile: controllerBundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const { AppUpdates } = require(controllerBundle);
test.after(() => rmSync(directory, { recursive: true, force: true }));
const sha512 = value => createHash('sha512').update(value).digest('base64');

for (const scenario of [
  { name: 'stage-capable release prepares verified bytes without quitting', staged: true, feed: ['0.3.1'], expected: '0.3.1' },
  { name: 'stable skips RC', feed: ['0.3.2-rc.1', '0.3.1'], expected: '0.3.1' },
  { name: 'stable subscribes to RC', allow: true, feed: ['0.3.2-rc.1', '0.3.1'], expected: '0.3.2-rc.1' },
  { name: 'RC receives next RC', allow: true, current: '0.3.2-rc.1', feed: ['0.3.2-rc.2', '0.3.1'], expected: '0.3.2-rc.2' },
  { name: 'subscribed RC receives formal release', allow: true, current: '0.3.2-rc.2', stable: '0.3.2', feed: ['0.3.2', '0.3.2-rc.2'], expected: '0.3.2' },
  { name: 'unsubscribed RC waits without downgrade', current: '0.3.2-rc.1', feed: ['0.3.2-rc.2', '0.3.1'], expected: null },
  { name: 'unsubscribed RC receives formal release', current: '0.3.2-rc.2', stable: '0.3.2', feed: ['0.3.2', '0.3.2-rc.2'], expected: '0.3.2' },
  { name: 'subscribed stable still receives formal release', allow: true, stable: '0.3.3', feed: ['0.3.3', '0.3.2-rc.2'], expected: '0.3.3' },
  { name: 'changed installer bytes cannot reach install', allow: true, feed: ['0.3.2-rc.1', '0.3.1'], expected: '0.3.2-rc.1', corrupt: true },
  { name: 'manual RC download with automatic updates disabled', automatic: false, allow: true, feed: ['0.3.2-rc.1', '0.3.1'], expected: '0.3.2-rc.1' },
  { name: 'elevated installer shows progress and reopens the app', admin: true, feed: ['0.3.1'], expected: '0.3.1' },
]) test(`real NSIS SDK: ${scenario.name}`, { timeout: 15000 }, async t => {
  const { current = '0.3.0', stable = '0.3.1', allow = false, automatic = true, feed, expected, corrupt = false, admin = false } = scenario;
  const profile = mkdtempSync(join(directory, 'profile-'));
  mkdirSync(join(profile, 'data'));
  const config = join(profile, 'app-update.yml');
  writeFileSync(config, 'provider: github\nowner: zhshenry\nrepo: EchoBuddy\nupdaterCacheDirName: echobuddy-fixture\n');
  const bytes = Buffer.alloc(32768, 73), received = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    received.push(path);
    if (path === '/zhshenry/EchoBuddy/releases.atom') res.end('<feed xmlns="http://www.w3.org/2005/Atom">' + feed.map(version => `<entry><title>v${version}</title><link href="https://github.com/zhshenry/EchoBuddy/releases/tag/v${version}"/><content>Fixture</content></entry>`).join('') + '</feed>');
    else if (path === '/zhshenry/EchoBuddy/releases/latest') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ tag_name: 'v' + stable })); }
    else if (/\/download\/v[^/]+\/(rc|latest)\.yml$/.test(path)) {
      const version = /\/download\/v([^/]+)\//.exec(path)[1];
      if (!path.endsWith(version.includes('-rc.') ? '/rc.yml' : '/latest.yml')) { res.writeHead(404).end(); return; }
      const name = `EchoBuddy-Setup-${version}-x64.exe`;
      res.end(`version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512(bytes)}\n    size: ${bytes.length}\n    isAdminRightsRequired: ${admin}\npath: ${name}\nsha512: ${sha512(bytes)}\nechoBuddyStage: ${scenario.staged ? 1 : 0}\n`);
    } else if (path.endsWith(`/EchoBuddy-Setup-${expected}-x64.exe`)) { res.setHeader('content-length', bytes.length); res.end(corrupt ? Buffer.alloc(bytes.length, 74) : bytes); }
    else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  class LoopbackExecutor extends ElectronHttpExecutor {
    createRequest(options, callback) {
      assert.equal(options.hostname, 'github.com');
      return request({ ...options, protocol: 'http:', hostname: '127.0.0.1', port: server.address().port }, callback);
    }
    addRedirectHandlers() {}
  }
  let installations = 0, quits = 0, quitHandlers = 0;
  const handoffs = [];
  const errors = [];
  const driver = new NsisUpdater(null, { version: current, name: 'EchoBuddy', isPackaged: true, appUpdateConfigPath: config,
    userDataPath: join(profile, 'data'), baseCachePath: join(profile, 'cache'), whenReady: async () => {}, onQuit: () => { quitHandlers++; }, quit: () => { quits++; } });
  driver.httpExecutor = new LoopbackExecutor();
  driver.setFeedURL({ provider: 'github', owner: 'zhshenry', repo: 'EchoBuddy' });
  driver.logger = { info() {}, warn() {}, error() {}, debug() {} };
  driver.on('error', error => errors.push(String(error)));
  driver.spawnLog = (file, args) => { installations++; handoffs.push({ file, args }); assert.equal(sha512(readFileSync(admin ? args[0] : file)), sha512(bytes)); return Promise.resolve(); };
  const updates = new AppUpdates(current, driver, () => {}, () => false, allow, automatic, async info => {
    assert.equal(scenario.staged, true);
    assert.equal(sha512(readFileSync(info.downloadedFile)), sha512(bytes));
    return async () => { quits++; };
  });
  if (!automatic) {
    await updates.checkAutomatically();
    assert.equal(received.length, 0);
    assert.equal(updates.snapshot().autoUpdate, false);
  }
  await updates.check();
  assert.equal(installations, 0);
  assert.equal(quits, 0);
  assert.equal(quitHandlers, 0);
  if (!expected) {
    assert.equal(updates.snapshot().phase, 'latest');
    assert.equal(received.some(path => path.endsWith('.exe')), false);
    return;
  }
  assert.equal(updates.snapshot().phase, corrupt ? 'error' : 'ready');
  if (scenario.staged) {
    assert.equal(updates.snapshot().prepared, true);
    assert.equal(updates.install(), true);
    assert.equal(quits, 1);
    assert.equal(installations, 0);
    return;
  }
  assert.ok(received.includes(`/zhshenry/EchoBuddy/releases/download/v${expected}/${expected.includes('-rc.') ? 'rc' : 'latest'}.yml`));
  if (corrupt) { assert.equal(updates.install(), false); assert.match(errors.join('\n'), /checksum/i); }
  else {
    assert.equal(updates.snapshot().version, expected);
    assert.equal(updates.install(), true);
    await delay(10);
    assert.equal(installations, 1);
    assert.equal(handoffs[0].file, admin ? join(directory, 'resources', 'elevate.exe') : driver.installerPath);
    assert.deepEqual(handoffs[0].args, [...(admin ? [driver.installerPath] : []), '--updated', '--force-run']);
    assert.equal(quits, 1);
  }
});
