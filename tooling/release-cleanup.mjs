import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashFile, releaseFiles } from './release-assets.mjs';
import { compareVersions, releaseVersion } from './release-version.mjs';

const caches = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'GrShaderCache', 'ShaderCache', 'GPUPersistentCache']);

// Only enter real directories under the build root. Never follow a test profile junction.
function local(path) {
  return existsSync(path) && !lstatSync(path).isSymbolicLink() && realpathSync.native(path) === path;
}

function cleanCaches(dir) {
  if (!local(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (!local(path)) continue;
    if (caches.has(entry.name)) rmSync(path, { recursive: true });
    else cleanCaches(path);
  }
}

async function removeMatchingPair(dir, version, remote) {
  const files = releaseFiles(version).slice(0, 2);
  for (const name of files) {
    const path = join(dir, name);
    if (!local(path)) return;
    const asset = remote.assets?.find(item => item.name === name && item.state === 'uploaded');
    if (!asset || asset.size !== lstatSync(path).size || asset.digest !== 'sha256:' + await hashFile(path)) return;
  }
  for (const name of files) unlinkSync(join(dir, name));
}

export async function cleanupPublishedRelease(root, parsed, assets, published, previous) {
  const { version, channel, prerelease } = parsed;
  if (published.tag_name !== 'v' + version || published.draft !== false || published.prerelease !== prerelease ||
      published.assets?.length !== assets.length || assets.some(asset => !published.assets.some(item =>
        item.state === 'uploaded' && item.name === asset.name && item.size === asset.size && item.digest === 'sha256:' + asset.sha256))) {
    throw new Error('公开发行资产未通过校验。');
  }
  const release = resolve(realpathSync.native(root), 'release');
  const build = join(release, 'build', channel);
  const current = join(release, 'installer', channel);
  const receipt = join(current, 'build.json');
  if (!local(receipt) || JSON.parse(readFileSync(receipt, 'utf8')).version !== version) throw new Error('本地构建版本已变化。');
  for (const remote of previous) {
    if (remote.draft !== false || remote.prerelease !== prerelease || !remote.tag_name.startsWith('v')) continue;
    const old = releaseVersion(remote.tag_name.slice(1));
    if (old.channel !== channel || compareVersions(old.version, version) >= 0) continue;
    for (const dir of [current, build, join(release, 'archive', old.version, 'installer')]) {
      await removeMatchingPair(dir, old.version, remote);
    }
  }
  await removeMatchingPair(build, version, published);
  const unpacked = join(build, 'win-unpacked');
  const pkg = join(unpacked, 'resources', 'app', 'package.json');
  if (local(unpacked) && local(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).version === version) {
    rmSync(unpacked, { recursive: true });
  }
  const qa = join(release, 'qa-v' + version);
  const proof = [join(qa, 'ci-proof', 'installer-proof.json'), join(qa, 'installer-proof.json')].find(local);
  if (proof) {
    const result = JSON.parse(readFileSync(proof, 'utf8'));
    if (result.version === version && result.installerSha256 === assets[0].sha256 && result.uninstall === true) {
      const payload = join(qa, 'installer-payload');
      if (local(payload)) rmSync(payload, { recursive: true });
      cleanCaches(qa);
    }
  }
  for (const name of ['input-validation', 'word-learning-validation']) cleanCaches(join(release, name));
}
