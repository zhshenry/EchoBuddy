import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { execFile, type ExecFileException, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { FeedbackDelivery, FeedbackMode } from '../shared/feedback';
import { FEEDBACK_ORIGIN } from './feedback-service';

export const W3_PROBE = 'w3.huawei.com';
export const IDATA_PROBE = 'https://hiwen.huawei.com/api/idata/getIpInfo';
export const FEEDBACK_MAINTAINER = 'z00545972';
const CACHE_MS = 30000;
const topology = (interfaces: ReturnType<typeof networkInterfaces>) => JSON.stringify(Object.entries(interfaces).sort(([a], [b]) => a.localeCompare(b))
  .map(([name, addresses]) => [name, addresses?.filter(item => !item.internal).map(item => item.address).sort()]));
type PingRunner = (file: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void) => unknown;

function localIPv4(interfaces: ReturnType<typeof networkInterfaces>): string | undefined {
  const addresses = Object.values(interfaces).flatMap(items => items ?? [])
    .filter(item => !item.internal && item.family === 'IPv4' && isIPv4(item.address))
    .map(item => item.address).filter(address => {
      const [first, second] = address.split('.').map(Number);
      return first > 0 && first < 224 && first !== 127 && !(first === 169 && second === 254);
    });
  const priority = (address: string) => {
    const [first, second] = address.split('.').map(Number);
    return first === 10 || first === 172 && second >= 16 && second <= 31 ? 0 : first === 192 && second === 168 ? 1 : 2;
  };
  return addresses.sort((a, b) => priority(a) - priority(b))[0];
}

export class FeedbackNetwork {
  private mode: FeedbackMode = 'auto';
  private cached?: { company: boolean; online: boolean; checkedAt: string; topology: string };
  private active?: { topology: string; result: Promise<FeedbackDelivery> };
  private readonly path: string;
  constructor(directory: string, private readonly request: typeof fetch = fetch,
    private readonly cliAvailable: () => boolean = () => false, private readonly clock = Date.now,
    private readonly interfaces = networkInterfaces, private readonly runPing: PingRunner = execFile) {
    mkdirSync(directory, { recursive: true });
    this.path = join(directory, 'feedback-mode.json');
    try {
      const saved = existsSync(this.path) && JSON.parse(readFileSync(this.path, 'utf8'));
      if (['auto', 'online', 'intranet'].includes(saved)) this.mode = saved;
    } catch { /* A damaged preference must not prevent feedback. */ }
  }
  private snapshot(): FeedbackDelivery {
    const cached = this.cached?.topology === topology(this.interfaces()) ? this.cached : undefined;
    const company = cached?.company ?? false, online = cached?.online ?? false;
    return { mode: this.mode, company, online, checkedAt: cached?.checkedAt,
      channel: this.mode === 'intranet' || this.mode === 'auto' && company ? 'welink'
        : this.mode === 'online' || this.mode === 'auto' && online ? 'online' : 'unavailable',
      receiver: FEEDBACK_MAINTAINER, cliAvailable: this.cliAvailable() };
  }
  setMode(value: unknown): FeedbackDelivery {
    if (typeof value !== 'string' || !['auto', 'online', 'intranet'].includes(value)) throw new Error('反馈方式无效。');
    writeFileSync(this.path + '.tmp', JSON.stringify(value), { mode: 0o600 });
    renameSync(this.path + '.tmp', this.path);
    this.mode = value as FeedbackMode;
    return this.snapshot();
  }
  read(force = false): Promise<FeedbackDelivery> {
    const interfaces = this.interfaces(), key = topology(interfaces);
    if (this.active?.topology === key) return this.active.result;
    if (this.cached?.topology !== key) this.cached = undefined;
    if (!force && this.cached?.topology === key && this.clock() - Date.parse(this.cached.checkedAt) < CACHE_MS) return Promise.resolve(this.snapshot());
    const result: Promise<FeedbackDelivery> = Promise.all([this.pingW3(), this.probeIdata(localIPv4(interfaces)), this.probe(FEEDBACK_ORIGIN + '/health')])
      .then(([w3, idata, online]) => {
        if (this.active?.result !== result || topology(this.interfaces()) !== key) return this.read();
        this.cached = { company: w3 || idata, online, checkedAt: new Date(this.clock()).toISOString(), topology: key };
        return this.snapshot();
      }).finally(() => { if (this.active?.result === result) this.active = undefined; });
    this.active = { topology: key, result };
    return result;
  }
  private pingW3(): Promise<boolean> {
    return new Promise(resolve => {
      try {
        this.runPing(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'PING.EXE'), ['-4', '-n', '1', '-w', '1000', W3_PROBE],
          { encoding: 'utf8', windowsHide: true, shell: false, timeout: 2500, maxBuffer: 16 * 1024 }, (error, stdout) => {
            // Windows may exit 0 for an unreachable destination. A real IPv4 echo reply includes TTL.
            const ttl = stdout.match(/\bttl[=:\s]+(\d{1,3})\b/i)?.[1];
            resolve(!error && !!ttl && Number(ttl) > 0 && Number(ttl) <= 255);
          });
      } catch { resolve(false); }
    });
  }
  private async probeIdata(ip?: string): Promise<boolean> {
    if (!ip) return false;
    return this.probe(IDATA_PROBE + '?ip=' + encodeURIComponent(ip), true);
  }
  private async probe(url: string, idata = false): Promise<boolean> {
    try {
      const response = await this.request(url, { method: 'GET', signal: AbortSignal.timeout(3000), redirect: 'error',
        credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return false;
      const body = await response.json();
      if (!idata) return body?.ok === true;
      return !!body && !Array.isArray(body) && body.ok !== false && body.success !== false &&
        (body.code === undefined || [0, '0', 200, '200'].includes(body.code)) &&
        typeof body.network_l1 === 'string' && !!body.network_l1.trim();
    } catch { return false; }
  }
}
