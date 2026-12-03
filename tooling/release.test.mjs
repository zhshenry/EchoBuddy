import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareVersions, publicationVersion, releaseVersion } from './release-version.mjs';
import { inspectReleaseFiles, releaseFiles, writeReleaseChecksums } from './release-assets.mjs';
import { latestPublishedRc, stablePackage, verifyStablePackages } from './release-source.mjs';
import { patchRcUpdater } from './rc-updater.mjs';

test('RC publication is the default; formal versions need an explicit stable operation', () => {
  assert.equal(publicationVersion('0.3.2-rc.1').channel, 'rc');
  assert.equal(publicationVersion('0.3.2', true).channel, 'latest');
  assert.throws(() => publicationVersion('0.3.2'));
  assert.throws(() => publicationVersion('0.3.2-rc.1', true));
  for (const value of ['0.3.2-beta.1', '0.3.2-rc.0', '0.3.2-rc.01', '00.3.2', '0.3.2-rc.1+changed', '0.3.2-rc.1\n']) assert.throws(() => releaseVersion(value));
  assert.ok(compareVersions('0.3.2-rc.10', '0.3.2-rc.2') > 0);
  assert.ok(compareVersions('0.3.2', '0.3.2-rc.10') > 0);
});

test('promotion selects the highest published RC and only changes the root package versions', () => {
  const release = (tag_name, draft = false, prerelease = true) => ({ tag_name, draft, prerelease });
  assert.equal(latestPublishedRc([release('v0.3.2-rc.2'), release('v0.3.2-rc.10'), release('v0.4.0-rc.1', true), release('v0.3.2', false, false)]).tag_name, 'v0.3.2-rc.10');
  const pkg = { version: '0.3.2-rc.10', dependencies: { example: '1.0.0' } };
  const lock = { version: pkg.version, packages: { '': { version: pkg.version }, example: { version: '1.0.0' } } };
  const stable = stablePackage(pkg, '0.3.2');
  const stableLock = { ...lock, version: '0.3.2', packages: { ...lock.packages, '': { version: '0.3.2' } } };
  verifyStablePackages(pkg, stable, lock, stableLock, '0.3.2');
  assert.throws(() => stablePackage(pkg, '0.3.3'));
  assert.throws(() => verifyStablePackages(pkg, { ...stable, dependencies: {} }, lock, stableLock, '0.3.2'));
});

for (const version of ['0.3.2-rc.1', '0.3.2']) test(`release files and hashes: ${version}`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'echobuddy-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = releaseFiles(version), bytes = Buffer.from('synthetic installer');
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  await writeFile(join(directory, files[0]), bytes);
  await writeFile(join(directory, files[1]), 'synthetic blockmap');
  await writeFile(join(directory, files[2]), `version: ${version}\nfiles:\n  - url: ${files[0]}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${files[0]}\nsha512: ${sha512}\n`);
  await writeReleaseChecksums(directory, version);
  assert.equal((await inspectReleaseFiles(directory, version)).length, 4);
  assert.equal(files[2], version.includes('-rc.') ? 'rc.yml' : 'latest.yml');
  await writeFile(join(directory, files[0]), 'modified installer');
  await assert.rejects(inspectReleaseFiles(directory, version), /SHA512/);
  await writeFile(join(directory, files[0]), bytes);
  await writeFile(join(directory, files[1]), 'modified blockmap');
  await assert.rejects(inspectReleaseFiles(directory, version), /SHA256/);
});

test('SDK compatibility fails closed if its targeted selection changes', () => {
  assert.throws(() => patchRcUpdater('different SDK'));
});
