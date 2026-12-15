import { execFile } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { feedbackMessageParts } from '../shared/feedback';

type CommandResult = { code: number | string | null; stdout: string; stderr: string };
type Runner = (exe: string, args: string[], timeout: number) => Promise<CommandResult>;
const run: Runner = (exe, args, timeout) => new Promise(resolve => {
  execFile(exe, args, { windowsHide: true, timeout, maxBuffer: 256 * 1024 }, (error, stdout, stderr) =>
    resolve({ code: error?.code ?? (error ? null : 0), stdout: String(stdout), stderr: String(stderr) }));
});
export type WelinkResult = { state: 'sent' | 'failed' | 'unknown'; error?: string; sentParts?: number; totalParts?: number };
export type WelinkAuth = { state: 'ready' | 'required' | 'desktop' | 'missing'; message: string };
export class FeedbackWelink {
  constructor(private readonly executable: () => string | undefined, private readonly runner: Runner = run) {}
  available(): boolean { return !!this.executable(); }
  async auth(exe = this.executable()): Promise<WelinkAuth> {
    if (!exe) return { state: 'missing', message: '未找到 WeLink 命令行工具。可复制摘要并打开 WeLink，将反馈包交给维护人。' };
    try {
      const result = await this.runner(exe, ['auth', 'status'], 10000);
      const raw = stripVTControlCharacters(result.stdout + '\n' + result.stderr);
      if (/cannot connect to WeLink PC|WeLink PC (?:not running|verification timeout)|WebSocket Connect Timeout/i.test(raw))
        return { state: 'desktop', message: '请先打开并登录本机 WeLink 桌面端，再重新检测或扫码。' };
      const token = raw.match(/^[ \t]*User Token:[ \t]*([^\r\n]*)/im)?.[1];
      const refresh = /^[ \t]*Refresh Token:[ \t]*valid\b/im.test(raw);
      if (result.code === 0 && !/^[ \t]*Status:[ \t]*not authenticated\b/im.test(raw) &&
        (token !== undefined ? /^valid\b/i.test(token) || /^expired\b/i.test(token) && refresh
          : refresh || /^[ \t]*Status:[ \t]*authenticated\b/im.test(raw)))
        return { state: 'ready', message: refresh && !/^valid\b/i.test(token ?? '') ? '已有可续期的 WeLink 登录，发送时由命令行自动续期。' : 'WeLink 命令行已登录。' };
    } catch { /* Do not expose CLI output, which may contain account credentials. */ }
    return { state: 'required', message: 'WeLink 命令行尚未登录或登录状态未确认。可扫码登录，或复制摘要后手动发送。' };
  }
  async check(): Promise<string | undefined> {
    const status = await this.auth();
    return status.state === 'ready' ? undefined : status.message;
  }
  async send(receiver: string, summary: string): Promise<WelinkResult> {
    const exe = this.executable();
    if (!exe) return { state: 'failed', error: '未找到 WeLink 命令行工具，请复制摘要后手动发送。' };
    const parts = feedbackMessageParts(summary);
    for (let index = 0; index < parts.length; index++) {
      const result = await this.sendPart(exe, receiver, parts[index]);
      if (result.state !== 'sent') return { ...result, sentParts: index, totalParts: parts.length,
        ...(index ? { state: 'unknown', error: `已确认发送 ${index}/${parts.length} 条摘要，第 ${index + 1} 条${result.state === 'failed' ? '未被接收' : '是否送达未知'}。请在 WeLink 核对，已停止自动重发。` } : {}) };
    }
    return { state: 'sent', sentParts: parts.length, totalParts: parts.length };
  }
  private async sendPart(exe: string, receiver: string, text: string): Promise<WelinkResult> {
    try {
      const result = await this.runner(exe, ['im', 'send-to-user', '--receiver', receiver, '--text', text], 30000);
      if (result.code !== 0) {
        if (/sign\/nonce\/timestamp|用户未登录|cannot connect to WeLink PC|not allow to send messages to self|proxy failed/i.test(result.stdout + result.stderr))
          return { state: 'failed', error: 'WeLink 未接收摘要，请确认客户端和命令行登录的是同一个账号，或手动发送给维护人。' };
        return { state: 'unknown' };
      }
      const receipt = JSON.parse(stripVTControlCharacters(result.stdout).trim());
      const code = receipt?.code ?? receipt?.resultCode ?? receipt?.error?.error_code;
      if (receipt?.ok === false || receipt?.success === false || code !== undefined && !['0', '200'].includes(String(code)))
        return { state: 'failed', error: 'WeLink 未接收摘要，可稍后重试或手动发送给维护人。' };
      if (receipt && typeof receipt === 'object' && (receipt.ok === true || receipt.success === true || ['0', '200'].includes(String(code)))) return { state: 'sent' };
    } catch { /* A timeout or unreadable receipt cannot prove whether the message arrived. */ }
    return { state: 'unknown' };
  }
}
