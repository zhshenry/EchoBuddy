import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { FeedbackWelink } from '../electron/feedback-welink';
import { FeedbackWelinkLogin } from '../electron/feedback-welink-login';
import { welinkLoginOutput } from '../electron/feedback-welink-qr';
import type { WelinkAuth } from '../electron/feedback-welink';

function qr(size = 21, borderExtra = 0): string {
  const matrix = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => x === 0 || y === 0 || x === size - 1 || y === size - 1 || (x + y) % 3 === 0));
  const border = '+' + '-'.repeat(size + borderExtra) + '+';
  const rows: string[] = [];
  for (let y = 0; y < size; y += 2) rows.push('|' + matrix[y].map((black, x) => black ? matrix[y + 1]?.[x] ? '█' : '▀' : matrix[y + 1]?.[x] ? '▄' : ' ').join('') + '|');
  return [border, ...rows, border].join('\n');
}
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null;
  constructor(readonly pid: number) { super(); }
  close(code = 0) { this.exitCode = code; this.emit('close', code); }
}
const ready: WelinkAuth = { state: 'ready', message: 'WeLink 命令行已登录。' };
const required: WelinkAuth = { state: 'required', message: '尚未登录，请扫码。' };
function fixture(t: { after(fn: () => Promise<unknown>): void }, auth: (exe?: string) => Promise<WelinkAuth> = async () => required) {
  const children: Child[] = [], stopped: number[] = [], terminal: string[] = [];
  const login = new FeedbackWelinkLogin(() => 'fixture.exe', auth, () => {}, {
    spawn: exe => { assert.equal(exe, 'fixture.exe'); const child = new Child(100 + children.length); children.push(child); return child as unknown as ChildProcess; },
    stop: process => { stopped.push(process.pid!); children.find(child => child.pid === process.pid)!.close(); },
    terminal: async exe => { terminal.push(exe); },
  });
  t.after(() => login.cancel());
  return { login, children, stopped, terminal };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('complete Unicode QR blocks become an SVG with quiet space; partial output does not become an image', () => {
  const code = qr(21, 3), partial = code.slice(0, code.lastIndexOf('\n'));
  assert.equal(welinkLoginOutput(partial).qr, undefined);
  const state = welinkLoginOutput('\u001b[32m' + code + '\u001b[0m');
  assert.equal(state.phase, 'waiting'); assert.ok(state.qr?.startsWith('data:image/svg+xml;base64,'));
  const svg = Buffer.from(state.qr!.split(',')[1], 'base64').toString('utf8');
  assert.match(svg, /viewBox="0 0 29 29"/); assert.match(svg, /M4 4h1v1h-1z/);
  assert.equal(svg.includes('<script'), false);
  const latest = welinkLoginOutput(code + '\n' + qr(25));
  assert.match(Buffer.from(latest.qr!.split(',')[1], 'base64').toString('utf8'), /viewBox="0 0 33 33"/);
});
test('login links are HTTPS pages, telemetry errors do not hide a QR, and private output is never returned', () => {
  const state = welinkLoginOutput(qr() + '\n[WARN] Telemetry: report error: token=private-value\nIf QR code is not displayed correctly, open this URL to scan:\nhttps://scan.example.test/login');
  assert.equal(state.phase, 'waiting'); assert.ok(state.qr); assert.equal(state.url, 'https://scan.example.test/login');
  assert.ok(!JSON.stringify(state).includes('private-value'));
  assert.equal(welinkLoginOutput('http://scan.example.test/login').url, undefined);
  assert.equal(welinkLoginOutput('https://name:password@scan.example.test/login').url, undefined);
  assert.equal(welinkLoginOutput('token=private-value\n\uFFFD').qr, undefined);
  assert.equal(welinkLoginOutput(qr() + '\nScan successful').phase, 'scanned');
  assert.equal(welinkLoginOutput(qr() + '\nQR code timed out').phase, 'error');
});
test('valid login is reused without starting a QR process; unknown and contradictory status cannot prove login', async t => {
  const f = fixture(t, async () => ready);
  assert.equal((await f.login.check()).phase, 'ready');
  assert.equal((await f.login.start()).phase, 'ready'); assert.equal(f.children.length, 0);
  for (const stdout of ['UID: abc', 'Status: not authenticated\nRefresh Token: valid', 'User Token: INVALID\nStatus: authenticated', 'User Token: \nStatus: authenticated']) {
    const client = new FeedbackWelink(() => 'fixture.exe', async () => ({ code: 0, stdout, stderr: '' }));
    assert.equal((await client.auth()).state, 'required');
  }
  const desktop = new FeedbackWelink(() => 'fixture.exe', async () => ({ code: 0, stdout: 'User Token: valid', stderr: 'Cannot connect to WeLink PC' }));
  assert.equal((await desktop.auth()).state, 'desktop');
});
test('UTF-8 streaming preserves split block characters; phone scan still needs a separate status verification', async t => {
  let authenticated = false, checks = 0;
  const f = fixture(t, async () => { checks++; return authenticated ? ready : required; });
  const starting = f.login.start(), bytes = Buffer.from(qr());
  for (let offset = 0; offset < bytes.length; offset += 5) f.children[0].stdout.write(bytes.subarray(offset, offset + 5));
  assert.equal((await starting).phase, 'waiting');
  f.children[0].stdout.write('\nScan successful\n');
  assert.equal(f.login.snapshot().phase, 'scanned'); assert.equal(checks, 0);
  authenticated = true; f.children[0].close(); await settle();
  assert.equal(f.login.snapshot().phase, 'ready'); assert.equal(checks, 1); assert.equal(f.login.snapshot().qr, undefined);
});
test('exit zero and a success-looking login line do not replace auth status', async t => {
  const f = fixture(t);
  const starting = f.login.start();
  f.children[0].stdout.write(qr() + '\nLogin successful\n'); await starting;
  f.children[0].close(0); await settle();
  assert.equal(f.login.snapshot().phase, 'error');
});
test('a confirmed status can finish a login whose CLI is still waiting', async t => {
  const f = fixture(t, async () => ready);
  const starting = f.login.start(); f.children[0].stdout.write(qr()); await starting;
  assert.equal((await f.login.check()).phase, 'ready');
  assert.deepEqual(f.stopped, [100]); assert.equal(f.login.snapshot().qr, undefined);
});
test('restart closes only its prior child and stale output cannot replace the new QR', async t => {
  const f = fixture(t);
  const first = f.login.start(); f.children[0].stdout.write(qr()); await first;
  const restarted = f.login.start(true); await settle();
  assert.deepEqual(f.stopped, [100]); assert.equal(f.children.length, 2);
  f.children[1].stdout.write(qr(25)); await restarted;
  const current = f.login.snapshot();
  f.children[0].stderr.write('Cannot connect to WeLink PC');
  assert.deepEqual(f.login.snapshot(), current);
});
test('cancelling clears the QR and cannot mark login confirmed', async t => {
  let checks = 0;
  const f = fixture(t, async () => { checks++; return ready; });
  const starting = f.login.start(); f.children[0].stdout.write(qr()); await starting;
  assert.equal((await f.login.cancel()).phase, 'cancelled');
  assert.equal(checks, 0); assert.equal(f.login.snapshot().qr, undefined); assert.deepEqual(f.stopped, [100]);
});
test('a late status check cannot override a newer QR flow', async t => {
  let finish!: (value: WelinkAuth) => void;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  const checking = f.login.check();
  const starting = f.login.start(); f.children[0].stdout.write(qr()); await starting;
  finish(ready); await checking;
  assert.equal(f.login.snapshot().phase, 'waiting');
});
test('no QR after sixty seconds and scan expiry stop the owned process with an actionable error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const starting = f.login.start(); t.mock.timers.tick(60001); await starting; await settle();
  assert.equal(f.login.snapshot().phase, 'error'); assert.match(f.login.snapshot().message, /60 秒/);
  assert.deepEqual(f.stopped, [100]);
  const next = f.login.start(true); f.children[1].stdout.write(qr()); await next;
  t.mock.timers.tick(5 * 60000 + 1); await settle();
  assert.match(f.login.snapshot().message, /超时/); assert.deepEqual(f.stopped, [100, 101]);
});
test('desktop connection failure and excessive output end the flow without leaking diagnostics', async t => {
  const f = fixture(t);
  const first = f.login.start(); f.children[0].stderr.write('Cannot connect to WeLink PC token=private-value'); await first;
  assert.equal(f.login.snapshot().phase, 'error'); assert.match(f.login.snapshot().message, /本机 WeLink/);
  assert.ok(!JSON.stringify(f.login.snapshot()).includes('private-value'));
  const next = f.login.start(true); f.children[1].stdout.write('private-value'.repeat(25000)); await next;
  assert.match(f.login.snapshot().message, /超出限制/);
});
test('terminal fallback closes the managed QR first and later checks can confirm external login', async t => {
  let authenticated = false;
  const f = fixture(t, async () => authenticated ? ready : required);
  const first = f.login.start(); f.children[0].stdout.write(qr()); await first;
  assert.equal((await f.login.openTerminal()).phase, 'external');
  assert.deepEqual(f.stopped, [100]); assert.deepEqual(f.terminal, ['fixture.exe']);
  authenticated = true;
  assert.equal((await f.login.check()).phase, 'ready');
});
