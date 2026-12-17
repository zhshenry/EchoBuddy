import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicationVersion } from './release-version.mjs';
import { inspectReleaseFiles, releaseFiles, writeReleaseChecksums } from './release-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { version } = require('../package.json');
const { channel } = publicationVersion(version, process.argv.includes('--stable'));
const git = args => execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
const sourceCommit = git(['rev-parse', 'HEAD']);
const cleanSource = !git(['status', '--porcelain']);
const electronDist = dirname(require('electron'));
const build = spawnSync(process.execPath, [
  '--require', join(root, 'tooling/installer-template.cjs'),
  require.resolve('electron-builder/out/cli/cli.js'), '--win', 'nsis', '--x64', '--publish', 'never',
  `--config.electronDist=${electronDist}`,
  `--config.directories.output=release/build/${channel}`,
  `--config.publish.channel=${channel}`, '--config.generateUpdatesFilesForAllChannels=false',
], { cwd: root, stdio: 'inherit', windowsHide: true });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

const release = join(root, 'release');
const output = join(release, 'build', channel);
const current = join(release, 'installer', channel);
const files = releaseFiles;
appendFileSync(join(output, channel + '.yml'), '\nechoBuddyStage: 1\n');
await writeReleaseChecksums(output, version);
await inspectReleaseFiles(output, version);

mkdirSync(current, { recursive: true });
const previous = join(current, channel + '.yml');
const oldVersion = existsSync(previous) ?
  /^version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?)\s*$/m.exec(readFileSync(previous, 'utf8'))?.[1] : undefined;
if (oldVersion && oldVersion !== version) {
  const archive = join(release, 'archive', oldVersion, 'installer');
  mkdirSync(archive, { recursive: true });
  for (const name of files(oldVersion)) copyFileSync(join(current, name), join(archive, name));
}
for (const name of files(version)) copyFileSync(join(output, name), join(current, name));
const assets = await inspectReleaseFiles(current, version);
writeFileSync(join(current, 'build.json'), JSON.stringify({ version, sourceCommit,
  cleanSource: cleanSource && sourceCommit === git(['rev-parse', 'HEAD']) && !git(['status', '--porcelain']),
  assets: assets.map(({ name, sha256 }) => ({ name, sha256 })) }, null, 2) + '\n');
console.log('EchoBuddy installer and update metadata:', current);
