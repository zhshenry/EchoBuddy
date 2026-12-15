import { execFile, spawn, type ChildProcess } from 'node:child_process';
import type { FeedbackLoginState } from '../shared/feedback';
import type { WelinkAuth } from './feedback-welink';
import { welinkLoginOutput } from './feedback-welink-qr';

type LoginOptions = { spawn?: (exe: string) => ChildProcess; stop?: (child: ChildProcess) => void; terminal?: (exe: string) => Promise<void> };
type Session = {
  exe: string; generation: number; child: ChildProcess; output: string; stopped: boolean; closed: boolean;
  shown: () => void; done: Promise<void>; timers: ReturnType<typeof setTimeout>[];
};
function stopChild(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {
      if (child.exitCode === null) child.kill();
    });
  } else child.kill();
}
function terminalLogin(exe: string): Promise<void> {
  // The user explicitly requests an interactive window; only the launcher is hidden.
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    "Start-Process -FilePath powershell.exe -WindowStyle Normal -ArgumentList '-NoProfile','-NoExit','-Command','& $env:ECHOBUDDY_WELINK_CLI auth login'"],
  { windowsHide: true, timeout: 10000, env: { ...process.env, ECHOBUDDY_WELINK_CLI: exe } }, error => error ? reject(error) : resolve()));
}

export class FeedbackWelinkLogin {
  private state: FeedbackLoginState = { phase: 'unknown', message: '尚未检查 WeLink 命令行登录状态。' };
  private observed?: string;
  private generation = 0;
  private session?: Session;
  private starting?: Promise<FeedbackLoginState>;
  private checking?: { exe?: string; result: Promise<FeedbackLoginState> };
  constructor(private readonly executable: () => string | undefined, private readonly auth: (exe?: string) => Promise<WelinkAuth>,
    private readonly onState: (state: FeedbackLoginState) => void = () => {}, private readonly options: LoginOptions = {}) {
    this.observed = executable();
  }
  snapshot(): FeedbackLoginState {
    return this.observed === this.executable() ? { ...this.state } : { phase: 'unknown', message: '工具位置已变化，请重新检查登录状态。' };
  }
  running(): boolean { return !!this.session || !!this.starting; }
  private set(state: FeedbackLoginState): void {
    this.state = state;
    try { this.onState(this.snapshot()); } catch { /* A closed window must not interrupt cleanup. */ }
  }
  private async readAuth(exe?: string): Promise<WelinkAuth> {
    try { return await this.auth(exe); }
    catch { return { state: 'required', message: '无法确认 WeLink 登录状态，请重新检测或扫码。' }; }
  }
  check(): Promise<FeedbackLoginState> {
    const exe = this.executable();
    if (this.checking?.exe === exe && this.checking) return this.checking.result;
    const generation = this.generation;
    this.observed = exe;
    if (!this.session) this.set({ phase: 'checking', message: '正在检查 WeLink 命令行登录状态…' });
    const result = this.readAuth(exe).then(async status => {
      if (generation !== this.generation || exe !== this.executable()) return this.snapshot();
      if (status.state === 'ready') {
        if (this.session && !await this.stopSession(this.session)) return this.snapshot();
        if (generation === this.generation) this.set({ phase: 'ready', message: status.message });
      } else if (this.session) this.set({ ...this.state, message: '尚未确认登录，请完成手机确认后再检测。' });
      else this.set({ phase: status.state === 'desktop' ? 'error' : status.state === 'missing' ? 'unknown' : 'required', message: status.message });
      return this.snapshot();
    }).finally(() => { if (this.checking?.result === result) this.checking = undefined; });
    this.checking = { exe, result };
    return result;
  }
  private async stopSession(session: Session): Promise<boolean> {
    if (session.closed) return true;
    session.stopped = true; session.timers.forEach(clearTimeout); session.shown();
    try { (this.options.stop ?? stopChild)(session.child); } catch { /* Still require a confirmed close before restarting. */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closed = await Promise.race([session.done.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 8000); })]);
    clearTimeout(timer);
    if (!closed) this.set({ phase: 'error', message: '上一条登录命令尚未退出，请稍后再试。' });
    return closed;
  }
  start(restart = false): Promise<FeedbackLoginState> {
    if (this.starting) return this.starting;
    if (this.session && !restart || this.state.phase === 'ready' && !restart && this.observed === this.executable()) return Promise.resolve(this.snapshot());
    const generation = ++this.generation;
    this.starting = this.begin(generation).finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private async begin(generation: number): Promise<FeedbackLoginState> {
    if (this.session && !await this.stopSession(this.session)) return this.snapshot();
    if (generation !== this.generation) return this.snapshot();
    const exe = this.executable(); this.observed = exe;
    if (!exe) { this.set({ phase: 'unknown', message: '请先安装或选择 WeLink 命令行工具。' }); return this.snapshot(); }
    this.set({ phase: 'requesting', message: '正在获取 WeLink 登录二维码…' });
    let child: ChildProcess;
    try { child = (this.options.spawn ?? (file => spawn(file, ['auth', 'login'], { windowsHide: true })))(exe); }
    catch { this.set({ phase: 'error', message: '无法启动扫码登录，请重新选择工具后重试。' }); return this.snapshot(); }
    let shown!: () => void, closed!: () => void;
    const visible = new Promise<void>(resolve => { shown = resolve; });
    const session: Session = { exe, generation, child, output: '', stopped: false, closed: false, shown,
      done: new Promise<void>(resolve => { closed = resolve; }), timers: [] };
    this.session = session;
    const mine = () => generation === this.generation && exe === this.executable() && !session.stopped;
    const fail = (message: string) => {
      if (!mine()) return;
      this.set({ phase: 'error', message }); void this.stopSession(session);
    };
    session.timers.push(setTimeout(() => {
      if (!this.state.qr && !this.state.url && this.state.phase !== 'scanned') fail('60 秒内未取得二维码，请检查公司网络和本机 WeLink，或使用命令行登录。');
    }, 60000), setTimeout(() => fail('扫码登录已超时，请重新生成二维码。'), 5 * 60000));
    const output = (part: string) => {
      if (!mine()) return;
      session.output += part;
      if (session.output.length > 256 * 1024) { fail('登录输出超出限制，已停止本次扫码。'); return; }
      const state = welinkLoginOutput(session.output);
      this.set(state);
      if (state.qr || state.url || state.phase === 'scanned' || state.phase === 'error') shown();
      if (state.phase === 'error') void this.stopSession(session);
    };
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', output); child.stderr?.on('data', output);
    const finish = async (failed = false) => {
      if (session.closed) return;
      session.closed = true; session.timers.forEach(clearTimeout); shown(); closed();
      if (this.session === session) this.session = undefined;
      if (!mine()) return;
      if (failed) { this.set({ phase: 'error', message: '无法启动扫码登录，请重新选择工具后重试。' }); return; }
      const diagnostic = welinkLoginOutput(session.output);
      this.set({ phase: 'verifying', message: '正在核对 WeLink 登录结果…' });
      const status = await this.readAuth(exe);
      if (!mine()) return;
      this.set(status.state === 'ready' ? { phase: 'ready', message: status.message }
        : { phase: 'error', message: diagnostic.phase === 'error' ? diagnostic.message : status.message });
    };
    child.once('error', () => { void finish(true); });
    child.once('close', () => { void finish(); });
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([visible, session.done, new Promise<void>(resolve => { wait = setTimeout(resolve, 4000); })]);
    clearTimeout(wait);
    return this.snapshot();
  }
  async cancel(): Promise<FeedbackLoginState> {
    ++this.generation;
    this.set({ phase: 'cancelled', message: '正在结束本次扫码登录…' });
    if (!this.session || await this.stopSession(this.session)) this.set({ phase: 'cancelled', message: '本次扫码已结束，可重新检测登录状态。' });
    return this.snapshot();
  }
  async openTerminal(): Promise<FeedbackLoginState> {
    await this.cancel();
    if (this.session) return this.snapshot();
    const generation = this.generation;
    const exe = this.executable(); this.observed = exe;
    if (!exe) { this.set({ phase: 'unknown', message: '请先安装或选择 WeLink 命令行工具。' }); return this.snapshot(); }
    try {
      await (this.options.terminal ?? terminalLogin)(exe);
      if (generation === this.generation && exe === this.executable()) this.set({ phase: 'external', message: '请在命令行窗口中扫码，完成后回到这里检查登录状态。' });
    } catch { this.set({ phase: 'error', message: '无法打开登录窗口，请重新检测工具路径后重试。' }); }
    return this.snapshot();
  }
}
