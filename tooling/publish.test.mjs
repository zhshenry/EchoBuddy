import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inspectReleaseFiles, releaseFiles, writeReleaseChecksums } from './release-assets.mjs';
import { publishRelease } from './publish-release.mjs';

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'echobuddy-publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const version = options.stable ? '0.3.2' : '0.3.2-rc.2';
  const directory = join(root, 'release', 'installer', options.stable ? 'latest' : 'rc');
  await mkdir(directory, { recursive: true });
  const files = releaseFiles(version), bytes = Buffer.from('synthetic installer');
  const sha = createHash('sha512').update(bytes).digest('base64');
  await writeFile(join(directory, files[0]), bytes);
  await writeFile(join(directory, files[1]), 'blockmap');
  await writeFile(join(directory, files[2]), `version: ${version}\nfiles:\n  - url: ${files[0]}\n    sha512: ${sha}\n    size: ${bytes.length}\npath: ${files[0]}\nsha512: ${sha}\n`);
  await writeReleaseChecksums(directory, version);
  const assets = await inspectReleaseFiles(directory, version);
  const remote = assets.map(({ name, size, sha256 }) => ({ name, size, state: 'uploaded', digest: 'sha256:' + sha256 }));
  const original = { name: 'echobuddy', version: '0.3.2-rc.2', dependencies: { original: '1.0.0' } };
  const originalLock = { version: original.version, packages: { '': { version: original.version } } };
  await writeFile(join(root, 'package.json'), JSON.stringify({ ...original, version }));
  await writeFile(join(root, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
  const notes = join(root, 'notes.md');
  await writeFile(notes, '本次候选的更新说明');
  const sourceCommit = 'a'.repeat(40), commit = 'b'.repeat(40), writes = [];
  await writeFile(join(directory, 'build.json'), JSON.stringify({ version, sourceCommit: options.wrongBuild ? sourceCommit : commit,
    cleanSource: !options.dirtyBuild, assets: assets.map(({ name, sha256 }) => ({ name, sha256 })) }));
  if (options.stable) {
    await mkdir(join(root, 'release', 'metadata'), { recursive: true });
    await writeFile(join(root, 'release', 'metadata', 'source-rc.json'), JSON.stringify({ sourceTag: 'v0.3.2-rc.2', sourceCommit, sourceReleaseId: 9, version }));
  }
  const run = (command, args) => {
    if (command === 'git') {
      if (args[0] === 'status') return options.dirty ? ' M electron/main.ts' : '';
      if (args[0] === 'remote') return 'https://github.com/zhshenry/EchoBuddy.git';
      if (args[0] === 'ls-remote') return options.movedTag ? sourceCommit + '\trefs/tags/v' + version : '';
      if (args[0] === 'rev-parse') return args[1] === 'HEAD' ? commit : sourceCommit;
      if (args[0] === 'fetch') return '';
      if (args[0] === 'diff') return options.productChanges ? 'electron/main.ts' : 'package.json\npackage-lock.json';
      if (args[0] === 'show') return JSON.stringify(args[1].endsWith(':package-lock.json') ? originalLock : original);
    }
    if (command === 'gh') {
      if (args[0] === 'release') { writes.push(args); return ''; }
      const endpoint = args.at(-1);
      if (endpoint.includes('/commits/')) return JSON.stringify({ sha: commit });
      if (endpoint.endsWith('/releases/tags/v' + version) && writes.length === 2) return JSON.stringify({
        tag_name: 'v' + version, draft: false, prerelease: !options.stable, assets: options.badPublic ? remote.slice(1) : remote });
      if (endpoint.endsWith('/releases?per_page=100') && writes.length) return JSON.stringify([[{ tag_name: 'v' + version, draft: true,
        assets: options.corruptRemote ? remote.map(item => ({ ...item, digest: 'sha256:' + '0'.repeat(64) })) : remote }]]);
      if (endpoint.endsWith('/releases?per_page=100')) return JSON.stringify([[{ tag_name: 'v0.3.1', draft: false, prerelease: false },
        ...(options.previous ?? []),
        ...(options.stable ? [{ id: 9, tag_name: 'v0.3.2-rc.2', draft: false, prerelease: true }] : []),
        ...(options.duplicate ? [{ tag_name: 'v' + version, draft: false, prerelease: true }] : [])]]);
    }
    throw new Error('Unexpected command in isolated test: ' + command + ' ' + args.join(' '));
  };
  return { root, notes, run, writes, assets, remote };
}

test('RC assets remain a draft until all uploaded hashes match, then publish without changing Latest', async t => {
  const context = await fixture(t);
  const result = await publishRelease(context);
  assert.equal(result.prerelease, true);
  assert.equal(context.writes.length, 2);
  assert.ok(context.writes[0].includes('--draft'));
  assert.ok(context.writes[0].includes('--prerelease'));
  assert.ok(context.writes[1].includes('--draft=false'));
  assert.ok(context.writes[1].includes('--latest=false'));
});

for (const option of ['dirty', 'duplicate', 'movedTag', 'wrongBuild', 'dirtyBuild']) test(`publication refuses ${option} without writing a release`, async t => {
  const context = await fixture(t, { [option]: true });
  await assert.rejects(publishRelease(context));
  assert.equal(context.writes.length, 0);
});

test('remote asset mismatch never publishes the draft', async t => {
  const context = await fixture(t, { corruptRemote: true });
  await assert.rejects(publishRelease(context), /草稿资产校验失败/);
  assert.equal(context.writes.length, 1);
  assert.ok(context.writes[0].includes('--draft'));
});

test('verified publication prunes only matching old pairs, build copies and successful test output', async t => {
  const previous = [];
  const ctx = await fixture(t, { previous });
  const base = join(ctx.root, 'release');
  async function put(name, data = 'keep') {
    const file = join(base, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
    return file;
  }
  async function pair(folder, version, corrupt = false) {
    const [exe, map] = releaseFiles(version);
    return [await put(folder + '/' + exe, 'synthetic installer'), await put(folder + '/' + map, corrupt ? 'changed' : 'blockmap')];
  }
  const old = '0.3.2-rc.1', version = '0.3.2-rc.2';
  previous.push({ tag_name: 'v' + old, draft: false, prerelease: true,
    assets: ctx.remote.map(item => ({ ...item, name: item.name.replace(version, old) })) });
  const remove = [...await pair('installer/rc', old), ...await pair('archive/' + old + '/installer', old),
    ...await pair('build/rc', version), await put('build/rc/win-unpacked/resources/app/package.json', JSON.stringify({ version })),
    await put('word-learning-validation/isolated-test/Chromium/Code Cache/data'),
    await put('qa-v' + version + '/installer-payload/app-64.7z')];
  const keep = [...ctx.assets.map(a => a.file), ...await pair('build/rc', old, true), ...await pair('installer/latest', '0.3.1'),
    ...await pair('installer/rc', '0.3.2-rc.3'), await put('archive/' + old + '/installer/SHA256SUMS.txt'),
    await put('qa-v' + version + '/ci-proof/installer-proof.json', JSON.stringify({ version, installerSha256: ctx.assets[0].sha256, uninstall: true })),
    await put('word-learning-validation/report.json'), await put('other/Cache/data')];
  await publishRelease(ctx);
  for (const file of keep) assert.ok(existsSync(file), file);
  for (const file of remove) assert.ok(!existsSync(file), file);
});

test('cleanup skips linked profiles and retains payloads without matching acceptance', async t => {
  const ctx = await fixture(t);
  const base = join(ctx.root, 'release'), qa = join(base, 'qa-v0.3.2-rc.2');
  const payload = join(qa, 'installer-payload'), outside = join(base, 'other');
  await mkdir(payload, { recursive: true });
  await writeFile(join(qa, 'installer-proof.json'), JSON.stringify({ version: '0.3.2-rc.2', installerSha256: 'wrong', uninstall: true }));
  await mkdir(join(outside, 'Cache'), { recursive: true });
  try { await symlink(outside, join(base, 'input-validation'), 'junction'); }
  catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.diagnostic('Directory junctions unavailable in this environment');
  }
  await publishRelease(ctx);
  assert.ok(existsSync(join(outside, 'Cache')));
  assert.ok(existsSync(payload));
});

test('failed public readback leaves all local output intact without repeating publication', async t => {
  const ctx = await fixture(t, { badPublic: true });
  const cache = join(ctx.root, 'release/input-validation/Cache');
  await mkdir(cache, { recursive: true });
  await publishRelease(ctx);
  assert.equal(ctx.writes.length, 2);
  assert.ok(existsSync(cache));
});

test('formal publication needs --stable and its frozen RC, and rejects product changes', async t => {
  const context = await fixture(t, { stable: true });
  await assert.rejects(publishRelease(context), /默认只发布 RC/);
  assert.equal(context.writes.length, 0);
  await publishRelease({ ...context, stable: true });
  assert.ok(context.writes[1].includes('--prerelease=false'));
  assert.ok(context.writes[1].includes('--latest=true'));
  const changed = await fixture(t, { stable: true, productChanges: true });
  await assert.rejects(publishRelease({ ...changed, stable: true }), /夹带/);
  assert.equal(changed.writes.length, 0);
});
