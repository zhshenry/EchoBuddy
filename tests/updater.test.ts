import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { AppUpdater } from 'electron-updater';
import { AppUpdates } from '../electron/updater';

function fixture(allow = false) {
  const driver = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true,
    checkForUpdates: async (): Promise<any> => { driver.emit('update-not-available'); return {}; },
    quitAndInstall: () => { installs++; },
  });
  let installs = 0;
  const updates = new AppUpdates('0.3.1', driver as unknown as AppUpdater, () => {}, () => false, allow);
  return { driver, updates, installs: () => installs };
}

test('preview reception defaults off even on an RC, and never enables downgrade or install on quit', () => {
  const { driver, updates } = fixture();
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
  assert.equal(updates.install(), false);
  assert.equal(updates.snapshot().allowPrerelease, true);
  assert.equal(installs(), 1);
});
