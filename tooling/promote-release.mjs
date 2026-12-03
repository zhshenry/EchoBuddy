import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestPublishedRc, releaseRepository, stablePackage } from './release-source.mjs';
import { compareVersions, releaseVersion } from './release-version.mjs';
import { releaseFiles } from './release-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (command, args) => execFileSync(command, args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
const origin = run('git', ['remote', 'get-url', 'origin']);
if (![`https://github.com/${releaseRepository}.git`, `https://github.com/${releaseRepository}`, `git@github.com:${releaseRepository}.git`].includes(origin)) throw new Error('发布仓库不匹配。');
const releases = JSON.parse(run('gh', ['api', '--paginate', '--slurp', `repos/${releaseRepository}/releases?per_page=100`])).flat();
const source = latestPublishedRc(releases), parsed = releaseVersion(source.tag_name.slice(1));
for (const release of releases.filter(release => !release.draft && !release.prerelease)) {
  if (compareVersions(parsed.base, release.tag_name.replace(/^v/, '')) <= 0) throw new Error('来源 RC 已被正式版接续，不能重复或回退转正式。');
}
const files = releaseFiles(parsed.version);
if (source.assets?.length !== files.length || files.some(name => !source.assets.some(asset => asset.name === name && asset.state === 'uploaded' && /^sha256:[a-f0-9]{64}$/.test(asset.digest)))) throw new Error('来源 RC 缺少完整的已校验发行资产。');
run('git', ['fetch', 'origin', `refs/tags/${source.tag_name}`]);
const commit = run('git', ['rev-parse', 'FETCH_HEAD^{commit}']);
const directory = join(root, 'release', `stable-${parsed.base}-from-rc-${parsed.rc}`);
if (existsSync(directory)) throw new Error('正式版准备目录已存在，请检查后继续：' + directory);
const branch = `codex/stable-${parsed.base}-from-rc-${parsed.rc}`;
run('git', ['worktree', 'add', '-b', branch, directory, commit]);
const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
if (pkg.version !== parsed.version) throw new Error('RC tag 与包内版本不一致。');
writeFileSync(join(directory, 'package.json'), JSON.stringify(stablePackage(pkg, parsed.base), null, 2) + '\n');
const lockPath = join(directory, 'package-lock.json'), lock = JSON.parse(readFileSync(lockPath, 'utf8'));
lock.version = parsed.base;
if (lock.packages?.['']) lock.packages[''].version = parsed.base;
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
mkdirSync(join(directory, 'release', 'metadata'), { recursive: true });
writeFileSync(join(directory, 'release', 'metadata', 'source-rc.json'), JSON.stringify({ sourceTag: source.tag_name, sourceCommit: commit, sourceReleaseId: source.id, version: parsed.base }, null, 2) + '\n');
console.log('已从冻结 RC 源码准备正式版，需重新构建并验收新安装包：', directory, branch);
