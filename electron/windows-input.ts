import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { recordFeedbackEvent } from './feedback-service';
import type { ObservedText } from '../shared/word-learning';
import { EDIT_RESULT_MAX, EDIT_SOURCE_MAX, type SelectedText } from '../shared/voice-edit';

export type WriteResult = 'written' | 'moved' | 'partial' | 'paste-unconfirmed' | 'unavailable';
export type CaptureResult = 'captured' | 'paste-on-stop' | 'unavailable';
export interface ShortcutCaptureSession {
  stop(): void;
}

export class WindowsInput {
  private child?: ChildProcessWithoutNullStreams;
  private finish?: (value: string) => void;
  private requests = Promise.resolve('ok');

  constructor(private readonly executable: string) {}

  async overlayInputReady(handle: Buffer): Promise<boolean | undefined> {
    const value = await this.ask('overlay-input ' + Buffer.from(handle).reverse().toString('hex'));
    return value === 'ready' ? true : value === 'hidden' ? false : undefined;
  }

  captureShortcut(
    handle: Buffer,
    callbacks: { onKey: (shortcut: string) => void; onCancel: () => void },
    delayMs = 15,
  ): ShortcutCaptureSession {
    const hex = Buffer.from(handle).reverse().toString('hex');
    let child: ChildProcessWithoutNullStreams | undefined;
    let stopped = false;
    let settled = false;
    let ready = false;

    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      const proc = child;
      child = undefined;
      if (!proc) return;
      try { proc.stdin.end('stop\n'); } catch { /* ignore */ }
      setTimeout(() => {
        if (!proc.killed) {
          try { proc.kill(); } catch { /* ignore */ }
        }
      }, 200).unref();
    };

    const timer = setTimeout(() => {
      if (stopped) return;
      try {
        const proc = spawn(this.executable, [String(process.pid), '--capture-shortcut', hex], { windowsHide: true });
        child = proc;
        proc.stderr.resume();
        createInterface({ input: proc.stdout }).on('line', raw => {
          if (stopped || settled || child !== proc) return;
          const line = raw.trim();
          if (line === 'ready') { ready = true; return; }
          if (line.startsWith('key ')) {
            settled = true;
            stop();
            callbacks.onKey(line.slice(4));
            return;
          }
          if (line === 'cancelled') {
            settled = true;
            stop();
            callbacks.onCancel();
            return;
          }
          if (line === 'unavailable') stop();
        });
        proc.on('exit', () => {
          if (child === proc) child = undefined;
          if (!stopped && !settled && ready) {
            settled = true;
            callbacks.onCancel();
          }
        });
        proc.on('error', () => {
          if (child === proc) child = undefined;
        });
        proc.stdin.on('error', () => {});
      } catch {
        // Fall back silently to renderer keydown capture.
      }
    }, delayMs);
    timer.unref();

    return { stop };
  }

  async capture(shortcut?: string, streaming = false): Promise<CaptureResult> {
    const value = await this.ask(this.captureCommand(streaming ? 'capture-stream' : 'capture', shortcut));
    const result = value === 'captured-tsf' ? 'captured' : value === 'captured' || value === 'paste-on-stop' ? value : 'unavailable';
    recordFeedbackEvent({ stage: 'input:capture', status: value === 'captured-tsf' ? value : result,
      errorCode: value === 'INPUT_TIMEOUT' || value === 'INPUT_DISCONNECTED' ? value : undefined });
    return result;
  }
  private captureCommand(command: string, shortcut?: string): string {
    if (shortcut) {
      const parts = shortcut.split('+');
      const key = parts.pop()!;
      const code = key === 'Space' ? 0x20 : key.length > 1 ? 0x6f + Number(key.slice(1)) : key.charCodeAt(0);
      // Win32 MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN.
      const modifiers = Number(parts.includes('Alt')) | (Number(parts.includes('Ctrl')) << 1) |
        (Number(parts.includes('Shift')) << 2) | (Number(parts.includes('Win')) << 3);
      command += ` ${code} ${modifiers}`;
    }
    return command;
  }
  async readSelection(shortcut?: string): Promise<SelectedText> {
    const value = await this.ask(this.captureCommand('select', shortcut));
    const prefix = value.startsWith('selected ') ? 'selected ' : value.startsWith('copy-selected ') ? 'copy-selected ' : '';
    const hex = prefix ? value.slice(prefix.length) : '';
    return hex && hex.length <= EDIT_SOURCE_MAX * 4 && hex.length % 4 === 0 && /^[\da-f]+$/i.test(hex)
      ? { status: 'selected', text: Buffer.from(hex, 'hex').toString('utf16le'), replaceable: prefix === 'selected ' } : { status: 'unavailable' };
  }
  async replaceSelection(text: string): Promise<WriteResult> {
    if (!this.child || !text || text.length > EDIT_RESULT_MAX) return 'moved';
    const value = await this.ask('replace ' + Buffer.from(text, 'utf16le').toString('hex'));
    const result = value === 'written-edit' ? 'written' : value === 'moved' ? 'moved' : 'partial';
    recordFeedbackEvent({ stage: 'input:replace-selection', status: result });
    return result;
  }
  clearSelection(): void { if (this.child) void this.ask('end-edit').catch(() => {}); }
  async insert(text: string, original: boolean): Promise<WriteResult> {
    const command = original ? 'insert' : 'current';
    // TSF can wait for key release and a reply before falling back to guarded paste
    // (2.9 s preparation, 850 ms confirmation, then clipboard restoration).
    const value = await this.ask(command + ' ' + Buffer.from(text, 'utf16le').toString('hex'), 7000);
    const lost = value === 'INPUT_TIMEOUT' || value === 'INPUT_DISCONNECTED';
    const moved = ['moved-focus', 'moved-watch', 'moved-editor', 'moved-range', 'moved-modifiers'].includes(value);
    // A lost reply can follow a successful paste. Keep the text for review, never replay it.
    const result = lost ? 'partial' : moved ? 'moved' : value === 'written-tsf' ? 'written' :
      value === 'written' || value === 'moved' || value === 'partial' || value === 'paste-unconfirmed' ? value : 'unavailable';
    recordFeedbackEvent({ stage: 'input:' + command, status: value === 'written-tsf' ? value : result,
      errorCode: lost || moved ? value : undefined });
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

  close(reason: 'INPUT_DISCONNECTED' | 'INPUT_TIMEOUT' = 'INPUT_DISCONNECTED'): void {
    const child = this.child;
    this.child = undefined;
    if (child) child.kill();
    this.finish?.(reason);
  }

  private ask(command: string, timeoutMs = 4000): Promise<string> {
    const result = this.requests.then(() => new Promise<string>(resolve => {
      const child = this.child ?? this.start();
      const timeout = setTimeout(() => this.close('INPUT_TIMEOUT'), timeoutMs);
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
