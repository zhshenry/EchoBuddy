import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectReleaseFiles } from './release-assets.mjs';
import { cleanupPublishedRelease } from './release-cleanup.mjs';
import { compareVersions, publicationVersion } from './release-version.mjs';
import { latestPublishedRc, releaseRepository, verifyStablePackages } from './release-source.mjs';

export async function publishRelease({ root, run, stable = false, notes }) {
  const gh = args => run('gh', args);
  const json = path => JSON.parse(readFileSync(path, 'utf8'));
  const pkg = json(join(root, 'package.json'));
  const parsed = publicationVersion(pkg.version, stable);
  if (!notes) throw new Error('请通过 --notes 指定本次更新说明文件。');
  notes = resolve(notes);
  if (!readFileSync(notes, 'utf8').trim()) throw new Error('更新说明不能为空。');
  if (run('git', ['status', '--porcelain'])) throw new Error('请先提交本次发行候选；发布只接受干净、冻结的源码提交。');
  const origin = run('git', ['remote', 'get-url', 'origin']);
  if (![ `https://github.com/${releaseRepository}.git`, `https://github.com/${releaseRepository}`, `git@github.com:${releaseRepository}.git` ].includes(origin)) throw new Error('发布仓库不匹配。');
  const commit = run('git', ['rev-parse', 'HEAD']);
  const remoteCommit = JSON.parse(gh(['api', `repos/${releaseRepository}/commits/${commit}`]));
  if (remoteCommit.sha !== commit) throw new Error('请先推送候选提交，再发布安装包。');
  const releases = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${releaseRepository}/releases?per_page=100`])).flat();
  const tag = 'v' + parsed.version;
  if (releases.some(release => release.tag_name === tag)) throw new Error('此版本已存在，禁止覆盖；修复后请递增 RC 序号。');
  const refs = run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split(/\r?\n/).filter(Boolean);
  const tagRef = refs.find(ref => ref.endsWith('^{}')) ?? refs[0];
  if (tagRef && tagRef.split('\t')[0] !== commit) throw new Error('远端 tag 未指向本次冻结提交。');
  for (const release of releases.filter(release => !release.draft)) {
    if (compareVersions(parsed.version, release.tag_name.replace(/^v/, '')) <= 0) throw new Error('候选版本必须高于已发布版本。');
  }
  if (!parsed.prerelease) {
    const source = json(join(root, 'release', 'metadata', 'source-rc.json'));
    const latest = latestPublishedRc(releases);
    if (source.sourceTag !== latest.tag_name || source.sourceReleaseId !== latest.id || source.version !== parsed.version) throw new Error('正式版必须来自最新已发布 RC。');
    run('git', ['fetch', 'origin', `refs/tags/${source.sourceTag}`]);
    if (run('git', ['rev-parse', 'FETCH_HEAD^{commit}']) !== source.sourceCommit) throw new Error('来源 RC tag 发生变化。');
    const changed = run('git', ['diff', '--name-only', source.sourceCommit, 'HEAD']).split(/\r?\n/).filter(Boolean);
    if (changed.some(file => !['package.json', 'package-lock.json'].includes(file))) throw new Error('转正式夹带了 RC 之后的产品改动。');
    verifyStablePackages(JSON.parse(run('git', ['show', `${source.sourceCommit}:package.json`])), pkg,
      JSON.parse(run('git', ['show', `${source.sourceCommit}:package-lock.json`])), json(join(root, 'package-lock.json')), parsed.version);
  }
  const directory = join(root, 'release', 'installer', parsed.channel);
  const assets = await inspectReleaseFiles(directory, parsed.version);
  const receipt = json(join(directory, 'build.json'));
  if (receipt.version !== parsed.version || receipt.sourceCommit !== commit || receipt.cleanSource !== true ||
      JSON.stringify(receipt.assets) !== JSON.stringify(assets.map(({ name, sha256 }) => ({ name, sha256 })))) {
    throw new Error('安装包不是从本次干净冻结提交构建，或构建后的文件已改变。');
  }
  const args = ['release', 'create', tag, ...assets.map(asset => asset.file), '--repo', releaseRepository, '--target', commit,
    '--draft', '--title', `EchoBuddy ${tag}`, '--notes-file', notes, '--latest=false'];
  if (parsed.prerelease) args.push('--prerelease');
  gh(args);
  const staged = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${releaseRepository}/releases?per_page=100`])).flat().find(release => release.tag_name === tag && release.draft);
  if (!staged || staged.assets?.length !== assets.length || assets.some(asset => !staged.assets.some(remote => remote.name === asset.name && remote.size === asset.size && remote.digest === 'sha256:' + asset.sha256))) {
    throw new Error('草稿资产校验失败，未公开发布；请检查草稿，不要覆盖已发布文件。');
  }
  gh(['release', 'edit', tag, '--repo', releaseRepository, '--draft=false', `--prerelease=${parsed.prerelease}`, `--latest=${!parsed.prerelease}`]);
  try {
    const published = JSON.parse(gh(['api', `repos/${releaseRepository}/releases/tags/${tag}`]));
    await cleanupPublishedRelease(root, parsed, assets, published, releases);
  } catch (error) {
    console.warn('发布命令已成功，本地清理未完成。请检查公开资产和本地文件，勿重复发布。', error.message);
  }
  return { tag, commit, prerelease: parsed.prerelease, assets };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const run = (command, args) => execFileSync(command, args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
  const notesAt = process.argv.indexOf('--notes');
  const result = await publishRelease({ root, run, stable: process.argv.includes('--stable'), notes: notesAt < 0 ? undefined : process.argv[notesAt + 1] });
  console.log('已发布：', `https://github.com/${releaseRepository}/releases/tag/${result.tag}`);
}
