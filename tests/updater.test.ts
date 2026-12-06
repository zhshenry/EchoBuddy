import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { AppUpdater } from 'electron-updater';
import { AppUpdates } from '../electron/updater';

function fixture(allow = false, automatic = true) {
  const driver = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true,
    checkForUpdates: async (): Promise<any> => { driver.emit('update-not-available'); return {}; },
    quitAndInstall: () => { installs++; },
  });
  let installs = 0;
  const updates = new AppUpdates('0.3.1', driver as unknown as AppUpdater, () => {}, () => false, allow, automatic);
  return { driver, updates, installs: () => installs };
}

test('preview reception defaults off even on an RC, and never enables downgrade or install on quit', () => {
  const { driver, updates } = fixture();
  assert.equal(updates.snapshot().autoUpdate, true);
  assert.equal(updates.snapshot().allowPrerelease, false);
  assert.equal(driver.allowPrerelease, false);
  assert.equal(driver.allowDowngrade, false);
  assert.equal(driver.autoInstallOnAppQuit, false);
});

test('turning the channel off revokes a downloaded RC and starts a stable check', async () => {
  const { driver, updates, installs } = fixture(true);
  driver.emit('update-downloaded', { version: '0.3.2-rc.1' });
  assert.equal(updates.snapshot().phase, 'ready');
  assert.equal(updates.setAllowPrerelease(false), true);
  assert.equal(updates.install(), false);
  assert.equal(updates.snapshot().version, '');
  await updates.check();
  assert.equal(updates.snapshot().phase, 'latest');
  assert.equal(driver.allowPrerelease, false);
  assert.equal(driver.allowDowngrade, false);
  assert.equal(installs(), 0);
});

test('switching while checking cancels the old download and ignores its late success before rechecking', async () => {
  const { driver, updates } = fixture(true);
  let resolveCheck!: (value: any) => void, rejectDownload!: (error: Error) => void;
  const downloadPromise = new Promise<string[]>((_resolve, reject) => { rejectDownload = reject; });
  let checks = 0, cancelled = 0;
  driver.checkForUpdates = () => {
    checks++;
    if (checks === 1) return new Promise(resolve => { resolveCheck = resolve; });
    driver.emit('update-not-available');
    return Promise.resolve({});
  };
  const checking = updates.check();
  updates.setAllowPrerelease(false);
  driver.emit('update-available', { version: '0.3.2-rc.1' });
  driver.emit('update-downloaded', { version: '0.3.2-rc.1' });
  assert.equal(updates.install(), false);
  resolveCheck({ cancellationToken: { cancel: () => { cancelled++; rejectDownload(new Error('cancelled')); } }, downloadPromise });
  await checking;
  assert.equal(cancelled, 1);
  assert.equal(checks, 2);
  assert.equal(updates.snapshot().phase, 'latest');
  assert.equal(updates.snapshot().version, '');
});

test('switching during a download waits for cancellation before using the same SDK again', async () => {
  const { driver, updates } = fixture(true);
  let rejectDownload!: (error: Error) => void;
  let checks = 0, cancelled = false;
  driver.checkForUpdates = async () => {
    if (++checks > 1) { assert.equal(cancelled, true); driver.emit('update-not-available'); return {}; }
    driver.emit('update-available', { version: '0.3.2-rc.2' });
    return { cancellationToken: { cancel: () => { cancelled = true; rejectDownload(new Error('cancelled')); } },
      downloadPromise: new Promise((_resolve, reject) => { rejectDownload = reject; }) };
  };
  const first = updates.check();
  await Promise.resolve();
  updates.setAllowPrerelease(false);
  driver.emit('error', new Error('old download error'));
  await first;
  assert.equal(checks, 2);
  assert.equal(updates.snapshot().phase, 'latest');
});

test('an installation in progress cannot change the subscription or restart twice', () => {
  const { driver, updates, installs } = fixture(true);
  driver.emit('update-downloaded', { version: '0.3.2-rc.1' });
  assert.equal(updates.install(), true);
  assert.equal(updates.setAllowPrerelease(false), false);
  assert.equal(updates.setAutomaticUpdates(false), false);
  assert.equal(updates.install(), false);
  assert.equal(updates.snapshot().allowPrerelease, true);
  assert.equal(installs(), 1);
});

test('disabled automatic updates skip background checks but manual checks still download and require confirmation', async () => {
  const { driver, updates, installs } = fixture(false, false);
  let checks = 0;
  driver.checkForUpdates = async () => {
    checks++;
    assert.equal(driver.autoDownload, true);
    driver.emit('update-available', { version: '0.3.2' });
    driver.emit('update-downloaded', { version: '0.3.2' });
    return {};
  };
  await updates.checkAutomatically();
  assert.equal(checks, 0);
  assert.match(updates.snapshot().message, /自动更新已关闭/);
  await updates.check();
  assert.equal(checks, 1);
  assert.equal(updates.snapshot().phase, 'ready');
  assert.equal(updates.snapshot().autoUpdate, false);
  assert.equal(installs(), 0);
  assert.equal(driver.autoInstallOnAppQuit, false);
  assert.equal(updates.install(), true);
  assert.equal(installs(), 1);
});

test('disabled automatic updates ignore unsolicited SDK events until a manual check starts', () => {
  const { driver, updates } = fixture(false, false);
  driver.emit('update-available', { version: '0.3.2' });
  driver.emit('update-downloaded', { version: '0.3.2' });
  driver.emit('error', new Error('old cached update'));
  assert.equal(updates.snapshot().phase, 'idle');
  assert.equal(updates.snapshot().version, '');
  assert.equal(updates.install(), false);
});

test('turning automatic updates off rejects a pending check and its late results without starting another check', async () => {
  const { driver, updates } = fixture();
  let resolveCheck!: (value: any) => void;
  let checks = 0, cancelled = 0;
  driver.checkForUpdates = () => { checks++; return new Promise(resolve => { resolveCheck = resolve; }); };
  const checking = updates.checkAutomatically();
  assert.equal(updates.setAutomaticUpdates(false), true);
  assert.equal(driver.autoDownload, false);
  driver.emit('update-available', { version: '0.3.2' });
  driver.emit('update-downloaded', { version: '0.3.2' });
  resolveCheck({ cancellationToken: { cancel: () => { cancelled++; } } });
  await checking;
  await updates.checkAutomatically();
  driver.emit('update-downloaded', { version: '0.3.2' });
  assert.equal(checks, 1);
  assert.equal(cancelled, 1);
  assert.equal(updates.snapshot().phase, 'idle');
  assert.equal(updates.snapshot().version, '');
  assert.equal(updates.install(), false);
});

test('turning automatic updates off cancels a running download and revokes a staged installer', async () => {
  const { driver, updates, installs } = fixture();
  let rejectDownload!: (error: Error) => void;
  let cancelled = 0;
  driver.checkForUpdates = async () => {
    driver.emit('update-available', { version: '0.3.2' });
    return { cancellationToken: { cancel: () => { cancelled++; rejectDownload(new Error('cancelled')); } },
      downloadPromise: new Promise((_resolve, reject) => { rejectDownload = reject; }) };
  };
  const checking = updates.checkAutomatically();
  await Promise.resolve();
  updates.setAutomaticUpdates(false);
  driver.emit('update-downloaded', { version: '0.3.2' });
  driver.emit('error', new Error('late download failure'));
  await checking;
  assert.equal(cancelled, 1);
  assert.equal(updates.snapshot().phase, 'idle');
  assert.equal(updates.install(), false);
  assert.equal(installs(), 0);

  const staged = fixture();
  staged.driver.emit('update-downloaded', { version: '0.3.2' });
  staged.updates.setAutomaticUpdates(false);
  assert.equal(staged.updates.snapshot().version, '');
  assert.equal(staged.updates.install(), false);
});

test('prerelease preference remains independent and enabling automatic updates checks immediately', async () => {
  const { driver, updates } = fixture(false, false);
  let checks = 0;
  driver.checkForUpdates = async () => { checks++; driver.emit('update-not-available'); return {}; };
  updates.setAllowPrerelease(true);
  await updates.checkAutomatically();
  assert.equal(checks, 0);
  assert.equal(driver.allowPrerelease, true);
  await updates.check();
  assert.equal(checks, 1);
  updates.setAutomaticUpdates(true);
  await updates.checkAutomatically();
  assert.equal(checks, 2);
  assert.equal(updates.snapshot().allowPrerelease, true);
  assert.equal(driver.allowDowngrade, false);
});

test('enabling automatic updates preserves an installer obtained by a manual check', async () => {
  const { driver, updates } = fixture(false, false);
  let checks = 0;
  driver.checkForUpdates = async () => { checks++; driver.emit('update-downloaded', { version: '0.3.2' }); return {}; };
  await updates.check();
  updates.setAutomaticUpdates(true);
  assert.equal(checks, 1);
  assert.equal(updates.snapshot().phase, 'ready');
  assert.equal(updates.snapshot().version, '0.3.2');
});

test('a manual check requested while an obsolete automatic check is ending runs after it finishes', async () => {
  const { driver, updates } = fixture();
  let resolveCheck!: (value: any) => void;
  let checks = 0;
  driver.checkForUpdates = () => {
    if (++checks === 1) return new Promise(resolve => { resolveCheck = resolve; });
    driver.emit('update-not-available');
    return Promise.resolve({});
  };
  const checking = updates.checkAutomatically();
  updates.setAutomaticUpdates(false);
  const manual = updates.check();
  resolveCheck({});
  await Promise.all([checking, manual]);
  assert.equal(checks, 2);
  assert.equal(updates.snapshot().autoUpdate, false);
  assert.equal(updates.snapshot().phase, 'latest');
});
