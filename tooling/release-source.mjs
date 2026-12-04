import { compareVersions, releaseVersion } from './release-version.mjs';

export const releaseRepository = 'zhshenry/EchoBuddy';

export function latestPublishedRc(releases) {
  const candidates = releases.filter(value => {
    try { return !value.draft && value.prerelease === true && value.tag_name.startsWith('v') && releaseVersion(value.tag_name.slice(1)).prerelease; }
    catch { return false; }
  }).sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)));
  if (!candidates.length) throw new Error('尚无可转正式的已发布 RC。');
  return candidates[0];
}

export function stablePackage(source, version) {
  const rc = releaseVersion(source.version), stable = releaseVersion(version);
  if (!rc.prerelease || stable.prerelease || rc.base !== stable.base) throw new Error('正式版本必须对应来源 RC。');
  return { ...source, version };
}

export function verifyStablePackages(original, current, originalLock, currentLock, version) {
  const expected = stablePackage(original, version);
  const lock = structuredClone(originalLock);
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  if (JSON.stringify(current) !== JSON.stringify(expected) || JSON.stringify(currentLock) !== JSON.stringify(lock)) {
    throw new Error('转正式只允许更改 package.json 和锁文件中的根版本号。');
  }
}
