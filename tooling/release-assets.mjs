import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { releaseVersion } from './release-version.mjs';

const { load } = createRequire(import.meta.url)('js-yaml');
export function releaseFiles(version) {
  const { channel } = releaseVersion(version), setup = `EchoBuddy-Setup-${version}-x64.exe`;
  return [setup, setup + '.blockmap', channel + '.yml', 'SHA256SUMS.txt'];
}

export async function hashFile(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

async function verifyMetadata(directory, version) {
  const files = releaseFiles(version);
  const metadata = load(await readFile(join(directory, files[2]), 'utf8'));
  const entry = metadata?.files?.[0];
  if (metadata?.version !== version || metadata.files?.length !== 1 || entry?.url !== files[0] || metadata.path !== files[0]) {
    throw new Error('更新元数据的版本或安装包名称不匹配。');
  }
  const digest = await hashFile(join(directory, files[0]), 'sha512', 'base64');
  if (entry.sha512 !== digest || metadata.sha512 !== digest || entry.size !== (await stat(join(directory, files[0]))).size) {
    throw new Error('更新元数据的安装包 SHA512 或大小不匹配。');
  }
  for (const file of files.slice(0, 3)) if (!(await stat(join(directory, file))).size) throw new Error('发行文件为空：' + file);
  return files;
}

export async function writeReleaseChecksums(directory, version) {
  const files = await verifyMetadata(directory, version);
  const lines = await Promise.all(files.slice(0, 3).map(async file => `${await hashFile(join(directory, file))}  ${file}`));
  await writeFile(join(directory, files[3]), lines.join('\n') + '\n');
}

export async function inspectReleaseFiles(directory, version) {
  const files = await verifyMetadata(directory, version);
  const expected = await Promise.all(files.slice(0, 3).map(async file => `${await hashFile(join(directory, file))}  ${file}`));
  if ((await readFile(join(directory, files[3]), 'utf8')).replace(/\r\n/g, '\n').trim() !== expected.join('\n')) throw new Error('发行文件 SHA256 校验失败。');
  return Promise.all(files.map(async name => ({ name, file: join(directory, name), size: (await stat(join(directory, name))).size, sha256: await hashFile(join(directory, name)) })));
}
