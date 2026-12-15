import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { FeedbackCli, discoverWindowsCliRoots } from '../electron/feedback-cli';

function directory(t: { after(fn: () => void): void }) {
  const path = mkdtempSync(join(tmpdir(), 'feedback-cli-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function executable(root: string, ...parts: string[]) {
  const path = join(root, ...parts, 'welink-cli.exe');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'fixture, never executed');
  return path;
}
const environment = (root: string) => ({ ProgramFiles: join(root, 'Program Files'), PATH: '' });

test('custom installation roots locate a bundled CLI without knowing its drive or parent directories', async t => {
  const root = directory(t), install = join(root, '自定义 软件', 'UniAssistant');
  const expected = executable(install, 'resources', 'bundled', 'opencode');
  const cli = new FeedbackCli(root, [], environment(root), async () => [join(root, 'missing'), install]);
  assert.equal(cli.resolve(), undefined);
  await cli.refresh();
  assert.equal(cli.resolve(), expected);
});

test('existing resource, PATH and default WeClaw installations remain available and folders are not executables', async t => {
  const root = directory(t), resources = join(root, 'resources'), bin = join(root, 'tools');
  const bundled = executable(resources, 'welink'), fromPath = executable(bin);
  const fromWeClaw = executable(environment(root).ProgramFiles, 'WeClaw Desktop', 'resources', 'bundled', 'opencode');
  const cli = new FeedbackCli(root, [resources], { ...environment(root), PATH: `"${bin}"` }, async () => []);
  assert.equal(cli.resolve(), bundled);
  assert.equal(new FeedbackCli(root, [], { ...environment(root), PATH: relative(process.cwd(), bin) }, async () => []).resolve(), fromPath);
  rmSync(bundled);
  assert.equal(cli.resolve(), fromPath);
  rmSync(fromPath);
  assert.equal(cli.resolve(), fromWeClaw);
  rmSync(fromWeClaw);
  mkdirSync(fromWeClaw);
  assert.equal(cli.resolve(), undefined);
});

test('a legacy default installation does not suppress discovery of custom installations', async t => {
  const root = directory(t), install = join(root, 'Softwares', 'UniAssistant');
  const legacy = executable(environment(root).ProgramFiles, 'WeClaw Desktop', 'resources', 'bundled', 'opencode');
  const custom = executable(install, 'resources', 'bundled', 'opencode');
  const cli = new FeedbackCli(root, [], environment(root), async () => [install]);
  assert.equal(cli.resolve(), legacy);
  await cli.refresh();
  assert.equal(cli.resolve(), custom);
});

test('manual selection persists, takes priority and can be reset to automatic discovery', async t => {
  const root = directory(t), resources = join(root, 'resources');
  const bundled = executable(resources, 'welink'), selected = executable(root, 'portable tool');
  const cli = new FeedbackCli(root, [resources], environment(root), async () => []);
  cli.select(selected);
  assert.equal(cli.resolve(), selected);
  const restarted = new FeedbackCli(root, [resources], environment(root), async () => []);
  assert.equal(restarted.selectedPath, selected);
  assert.equal(restarted.resolve(), selected);
  restarted.select();
  assert.equal(restarted.selectedPath, undefined);
  assert.equal(restarted.resolve(), bundled);
  assert.equal(new FeedbackCli(root, [resources], environment(root), async () => []).selectedPath, undefined);
});

test('a removed manual CLI falls back to a discovered installation and bad selections do not replace it', async t => {
  const root = directory(t), install = join(root, 'WeClaw Desktop');
  const selected = executable(root, 'portable'), automatic = executable(install, 'resources', 'bundled', 'opencode');
  const cli = new FeedbackCli(root, [], environment(root), async () => [install]);
  cli.select(selected);
  assert.throws(() => cli.select(join(root, 'SKILL.md')), /welink-cli\.exe/);
  assert.throws(() => cli.select(join(root, 'missing', 'welink-cli.exe')), /welink-cli\.exe/);
  assert.equal(cli.resolve(), selected);
  rmSync(selected);
  await cli.refresh();
  assert.equal(cli.selectedPath, selected);
  assert.equal(cli.resolve(), automatic);
});

test('system discovery is deduplicated, cached and retried explicitly or after expiry', async t => {
  const root = directory(t); let calls = 0, now = 0;
  let finish!: (roots: string[]) => void;
  const cli = new FeedbackCli(root, [], environment(root), () => {
    calls++;
    return new Promise<string[]>(resolve => { finish = resolve; });
  }, () => now);
  const first = cli.refresh(), duplicate = cli.refresh(true);
  assert.equal(calls, 1);
  finish([]); await Promise.all([first, duplicate]);
  await cli.refresh(); assert.equal(calls, 1);
  const forced = cli.refresh(true); assert.equal(calls, 2); finish([]); await forced;
  now += 600001;
  const expired = cli.refresh(); assert.equal(calls, 3); finish([]); await expired;
});

test('unavailable discovery and corrupt preferences do not prevent manual selection', async t => {
  const root = directory(t);
  writeFileSync(join(root, 'welink-cli.json'), '{invalid');
  const cli = new FeedbackCli(root, [], environment(root), async () => { throw new Error('PowerShell unavailable'); });
  await cli.refresh(); assert.equal(cli.resolve(), undefined);
  const selected = executable(root, 'manual');
  cli.select(selected); assert.equal(cli.resolve(), selected);
});

test('Windows discovery reads registry and process paths with a fixed noninteractive command and parses UTF-8 JSON', { skip: process.platform !== 'win32' }, async () => {
  const roots = ['D:\\Softwares\\UniAssistant', 'E:\\中文 软件\\WeClaw Desktop'];
  assert.deepEqual(await discoverWindowsCliRoots(async (exe, args) => {
    assert.equal(exe, 'powershell.exe');
    assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
    assert.match(args[3], /Uninstall/);
    assert.match(args[3], /App Paths/);
    assert.match(args[3], /Get-Process/);
    return '\uFEFF' + JSON.stringify(roots);
  }), roots);
  assert.deepEqual(await discoverWindowsCliRoots(async () => 'not JSON'), []);
  assert.deepEqual(await discoverWindowsCliRoots(async () => { throw new Error('blocked'); }), []);
});

test('Windows query extracts custom install locations, icon paths, App Paths and running executables', { skip: process.platform !== 'win32' }, async () => {
  const fixtures = String.raw`
function Get-ItemProperty {
  [CmdletBinding()] param([string]$Path)
  if ($Path -like '*Uninstall*') {
    [PSCustomObject]@{ DisplayName = 'UniAssistant'; InstallLocation = 'D:\Softwares\UniAssistant' }
    [PSCustomObject]@{ DisplayName = 'WeClaw Desktop'; DisplayIcon = '"E:\Custom Programs\WeClaw Desktop\WeClaw Desktop.exe",0' }
    [PSCustomObject]@{ DisplayName = 'Unrelated'; InstallLocation = 'C:\Unrelated' }
  } else {
    [PSCustomObject]@{ PSChildName = 'welink-cli.exe'; '(default)' = '"F:\Portable CLI\welink-cli.exe"' }
  }
}
function Get-Process {
  [CmdletBinding()] param([string[]]$Name)
  [PSCustomObject]@{ Path = 'G:\Running\UniAssistant\UniAssistant.exe' }
}
`;
  let failure: Error | undefined;
  const roots = await discoverWindowsCliRoots((exe, args) => new Promise((resolve, reject) => {
    execFile(exe, [...args.slice(0, 3), fixtures + args[3]], { windowsHide: true, timeout: 10000 }, (error, stdout, stderr) => {
      if (error || stderr) { failure = error ?? new Error(String(stderr)); reject(failure); }
      else resolve(String(stdout));
    });
  }));
  assert.equal(failure, undefined);
  assert.deepEqual(roots, [String.raw`D:\Softwares\UniAssistant`, String.raw`E:\Custom Programs\WeClaw Desktop`, String.raw`F:\Portable CLI`, String.raw`G:\Running\UniAssistant`]);
});
