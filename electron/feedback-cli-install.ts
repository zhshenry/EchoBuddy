// Adapted from AI HUB-Huawei's core/company-assistant/welink-install.js (MIT).
// See assets/licenses/ai-hub-huawei.txt and docs/requirements/feedback.md for the source.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FeedbackCliInstallState } from '../shared/feedback';

export const WELINK_CLI_REGISTRY = 'https://cmc.centralrepo.rnd.huawei.com/artifactory/api/npm/product_npm/';
const PACKAGE_NAME = '@welink/welink-cli';
class InstallError extends Error {}

function metadata(body: Buffer): { version: string; url: string; hash: string } {
  let info;
  try { info = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new InstallError('公司软件源返回的包信息无效，请确认公司网络后重试。'); }
  const version = info?.['dist-tags']?.latest;
  if (typeof version !== 'string' || version.length > 64 || !/^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i.test(version))
    throw new InstallError('公司软件源没有提供可用的版本号。');
  const dist = info.versions?.[version]?.dist;
  const hash = String(dist?.integrity ?? '').match(/^sha512-([A-Za-z0-9+/]{86}==)$/)?.[1];
  if (!hash) throw new InstallError('公司软件源缺少安装包校验值，已停止安装。');
  let url: URL;
  try { url = new URL(dist?.tarball); } catch { throw new InstallError('公司软件源没有提供有效的安装包地址。'); }
  if (url.origin !== new URL(WELINK_CLI_REGISTRY).origin || url.username || url.password)
    throw new InstallError('安装包地址不属于指定的公司软件源，已停止安装。');
  return { version, url: url.href, hash };
}

function executable(archive: Buffer, version: string): Buffer {
  let tar: Buffer;
  try { tar = gunzipSync(archive, { maxOutputLength: 256 * 1024 * 1024 }); }
  catch { throw new InstallError('安装包无法解开，已停止安装。'); }
  let exe: Buffer | undefined, manifest: Buffer | undefined;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start: number, length: number) => header.subarray(start, start + length).toString('utf8').split('\0')[0].trim();
    const sizeText = field(124, 12), checksum = field(148, 8);
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    const size = parseInt(sizeText, 8), end = offset + 512 + Math.ceil(size / 512) * 512;
    if (!/^[0-7]+$/.test(sizeText) || !/^[0-7]+$/.test(checksum) || parseInt(checksum, 8) !== sum ||
      !Number.isSafeInteger(size) || size < 0 || end > tar.length) throw new InstallError('安装包内容不完整或已损坏。');
    const prefix = field(345, 155), name = (prefix ? prefix + '/' : '') + field(0, 100);
    if (header[156] === 0 || header[156] === 48) {
      if (name === 'package/welink-cli.exe') {
        if (exe) throw new InstallError('安装包包含重复的命令行程序。');
        exe = tar.subarray(offset + 512, offset + 512 + size);
      }
      if (name === 'package/package.json') {
        if (manifest) throw new InstallError('安装包包含重复的包信息。');
        manifest = tar.subarray(offset + 512, offset + 512 + size);
      }
    }
    offset = end;
  }
  let info;
  try { info = JSON.parse(manifest?.toString('utf8').replace(/^\uFEFF/, '') ?? ''); }
  catch { throw new InstallError('安装包缺少有效的包信息。'); }
  if (info?.name !== PACKAGE_NAME || info?.version !== version) throw new InstallError('安装包名称或版本与软件源不一致。');
  if (!exe || exe.length < 2 || exe[0] !== 0x4d || exe[1] !== 0x5a) throw new InstallError('安装包里没有 Windows 版 welink-cli.exe。');
  return exe;
}

const verifyCli = (file: string): Promise<void> => new Promise((resolve, reject) => {
  execFile(file, ['--version'], { windowsHide: true, timeout: 15000, maxBuffer: 256 * 1024 }, error => error ? reject(error) : resolve());
});

export class FeedbackCliInstaller {
  private readonly directory: string;
  private state: FeedbackCliInstallState = { phase: 'idle' };
  private active?: Promise<FeedbackCliInstallState>;
  constructor(directory: string, private readonly request: typeof fetch = fetch,
    private readonly onState: (state: FeedbackCliInstallState) => void = () => {}, private readonly verify = verifyCli) {
    this.directory = resolve(directory);
  }
  snapshot(): FeedbackCliInstallState { return { ...this.state }; }
  private set(state: FeedbackCliInstallState): void {
    this.state = state;
    try { this.onState(this.snapshot()); } catch { /* Closing the settings window must not interrupt installation. */ }
  }
  private async download(url: string, limit: number, timeout: number): Promise<Buffer> {
    let response: Response;
    try { response = await this.request(url, { redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json, application/octet-stream' } }); }
    catch { throw new InstallError('无法连接公司软件源，请连接公司内网或 VPN 后重试。'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new InstallError(response.status === 407 ? '下载代理要求认证，请登录公司代理后重试。'
        : [401, 403].includes(response.status) ? '公司软件源要求登录或拒绝访问，请检查公司网络后重试。'
          : `公司软件源暂时不可用（HTTP ${response.status}），请稍后重试。`);
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel().catch(() => {});
      throw new InstallError('下载内容大小超出限制，已停止安装。');
    }
    if (!response.body) throw new InstallError('公司软件源没有返回下载内容。');
    const reader = response.body.getReader(), chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          throw new InstallError('下载内容大小超出限制，已停止安装。');
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, size);
    } catch (error) {
      if (error instanceof InstallError) throw error;
      throw new InstallError('下载中断，请检查公司网络后重试。');
    } finally { reader.releaseLock(); }
  }
  private async perform(): Promise<FeedbackCliInstallState> {
    const job = join(this.directory, '.install-' + randomUUID());
    this.set({ phase: 'checking', message: '正在查询 WeLink 命令行工具版本…' });
    try {
      const meta = metadata(await this.download(new URL('@welink%2fwelink-cli', WELINK_CLI_REGISTRY).href, 8 * 1024 * 1024, 30000));
      this.set({ phase: 'downloading', message: `正在下载 WeLink 命令行工具 ${meta.version}…`, version: meta.version });
      const archive = await this.download(meta.url, 100 * 1024 * 1024, 180000);
      this.set({ phase: 'verifying', message: '正在校验并检查程序能否运行…', version: meta.version });
      if (createHash('sha512').update(archive).digest('base64') !== meta.hash) throw new InstallError('安装包校验不通过，已停止安装，请重试。');
      const data = executable(archive, meta.version);
      await mkdir(job, { recursive: true });
      const trial = join(job, 'welink-cli.exe');
      await writeFile(trial, data, { flag: 'wx' });
      try { await this.verify(trial); }
      catch { throw new InstallError('下载的程序无法运行，可能被安全软件拦截。请重试或手动选择工具。'); }
      await rename(trial, join(this.directory, 'welink-cli.exe'));
      this.set({ phase: 'done', message: `WeLink 命令行工具 ${meta.version} 已安装，发送前会检查登录状态。`, version: meta.version });
    } catch (error) {
      this.set({ phase: 'error', message: error instanceof InstallError ? error.message : '安装未完成，请确认安装目录可写后重试，或手动选择工具。' });
    } finally {
      if (dirname(job) === this.directory) await rm(job, { recursive: true, force: true }).catch(() => {});
    }
    return this.snapshot();
  }
  install(): Promise<FeedbackCliInstallState> {
    return this.active ??= this.perform().finally(() => { this.active = undefined; });
  }
}
