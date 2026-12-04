import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { recordFeedbackEvent } from './feedback-service';
import type { ObservedText } from '../shared/word-learning';

export type WriteResult = 'written' | 'moved' | 'partial' | 'paste-unconfirmed' | 'unavailable';
export type CaptureResult = 'captured' | 'paste-on-stop' | 'unavailable';

export class WindowsInput {
  private child?: ChildProcessWithoutNullStreams;
  private finish?: (value: string) => void;
  private requests = Promise.resolve('ok');

  constructor(private readonly executable: string) {}

  async capture(shortcut?: string, streaming = false): Promise<CaptureResult> {
    let command = streaming ? 'capture-stream' : 'capture';
    if (shortcut) {
      const parts = shortcut.split('+');
      const key = parts.pop()!;
      const code = key === 'Space' ? 0x20 : key.length > 1 ? 0x6f + Number(key.slice(1)) : key.charCodeAt(0);
      // Win32 MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN.
      const modifiers = Number(parts.includes('Alt')) | (Number(parts.includes('Ctrl')) << 1) |
        (Number(parts.includes('Shift')) << 2) | (Number(parts.includes('Win')) << 3);
      command += ` ${code} ${modifiers}`;
    }
    const value = await this.ask(command);
    const result = value === 'captured-tsf' ? 'captured' : value === 'captured' || value === 'paste-on-stop' ? value : 'unavailable';
    recordFeedbackEvent({ stage: 'input:capture', status: value === 'captured-tsf' ? value : result });
    return result;
  }
  async insert(text: string, original: boolean): Promise<WriteResult> {
    const command = original ? 'insert' : 'current';
    const value = await this.ask(command + ' ' + Buffer.from(text, 'utf16le').toString('hex'));
    const result = value === 'written-tsf' ? 'written' : value === 'written' || value === 'moved' || value === 'partial' || value === 'paste-unconfirmed' ? value : 'unavailable';
    recordFeedbackEvent({ stage: 'input:' + command, status: value === 'written-tsf' ? value : result });
    return result;
  }
  clear(): void { if (this.child) void this.ask('clear'); }

  async observe(): Promise<ObservedText> {
    if (!this.child) return { status: 'stopped' };
    const value = await this.ask('observe');
    if (value === 'watching') return { status: 'active' };
    const hex = value.startsWith('observed ') ? value.slice(9) : null;
    return hex !== null && hex.length <= 16384 && hex.length % 4 === 0 && /^[\da-f]*$/i.test(hex)
      ? { status: 'active', text: Buffer.from(hex, 'hex').toString('utf16le') } : { status: 'stopped' };
  }

  async stopObservation(): Promise<void> { if (this.child) await this.ask('unobserve'); }

  close(): void {
    const child = this.child;
    this.child = undefined;
    if (child) child.kill();
    this.finish?.('unavailable');
  }

  private ask(command: string): Promise<string> {
    const result = this.requests.then(() => new Promise<string>(resolve => {
      const child = this.child ?? this.start();
      const timeout = setTimeout(() => this.close(), 4000);
      this.finish = value => {
        this.finish = undefined;
        clearTimeout(timeout);
        resolve(value);
      };
      child.stdin.write(command + '\n', error => {
        if (error && this.child === child) this.close();
      });
    }));
    this.requests = result.catch(() => 'unavailable');
    return this.requests;
  }

  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(this.executable, [String(process.pid)], { windowsHide: true });
    this.child = child;
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.child === child) this.finish?.(line.trim());
    });
    const lost = () => { if (this.child === child) this.close(); };
    child.on('exit', lost);
    child.on('error', lost);
    child.stdin.on('error', lost);
    return child;
  }
}
