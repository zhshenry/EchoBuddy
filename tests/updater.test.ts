import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rebootReminder } from '../electron/reboot-reminder';
import { createConnection } from 'node:net';
import type { AppUpdater } from 'electron-updater';
import { AppUpdates } from '../electron/updater';
import { checkInstaller, prepareWindowsUpdate } from '../electron/update-stage';

function fixture(allow = false, automatic = true, stage?: ConstructorParameters<typeof AppUpdates>[6], blocked = () => false) {
  const driver = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true,
    checkForUpdates: async (): Promise<any> => { driver.emit('update-not-available'); return {}; },
    quitAndInstall: () => { installs++; },
  });
  let installs = 0;
  const updates = new AppUpdates('0.3.1', driver as unknown as AppUpdater, () => {}, blocked, allow, automatic, stage);
  return { driver, updates, installs: () => installs };
}

const stagedRelease = { version: '0.4.4', echoBuddyStage: 1, downloadedFile: 'setup.exe' };

test('reboot reminder follows this installation, user dismissal and Windows marker removal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'echo-reboot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'reboot-required.id');
  const installed = join(dir, 'speech-service.id');
  const first = '{d49ea415-ebd5-47ba-ae3a-ae59d73fca46}';
  const second = '{e49ea415-ebd5-47ba-ae3a-ae59d73fca47}';
  const launch = () => rebootReminder(dir, dir);
  writeFileSync(installed, first);
  assert.equal(launch().status, undefined);
  writeFileSync(marker, first);
  const reminder = launch();
  assert.equal(reminder.status, 'notice');
  reminder.dismiss('notice');
  assert.equal(launch().status, 'card');
  reminder.dismiss('card');
  reminder.dismiss('notice'); // the overlay timer must not undo a click in settings
  assert.equal(reminder.status, undefined);
  assert.equal(launch().status, undefined);
  writeFileSync(installed, second);
  assert.equal(launch().status, undefined);
  writeFileSync(marker, second);
  assert.equal(launch().status, 'notice');
  launch().dismiss('card');
  unlinkSync(marker);
  assert.equal(launch().status, undefined);
  assert.equal(existsSync(join(dir, 'reboot-reminder.txt')), false);
});

test('a changed installer in the SDK cache is rejected before requesting elevation', async () => {
  await assert.rejects(checkInstaller('package.json', 'mismatched', new AbortController().signal), /checksum/);
});

test('the app waits for a live Windows installer acknowledgement before quitting', { skip: process.platform !== 'win32', timeout: 5000 }, async () => {
  const controller = new AbortController();
  let quits = 0;
  try {
    const restart = await prepareWindowsUpdate(controller.signal, () => assert.fail('unexpected disconnect'), token => {
      const client = createConnection('\\\\.\\pipe\\EchoBuddy-stage-' + token);
      client.on('connect', () => client.write('R'));
      client.on('data', data => {
        assert.equal(data.toString(), 'C');
        assert.equal(quits, 0);
        client.end('A');
      });
    }, () => { quits++; });
    assert.equal(quits, 0);
    await restart();
    assert.equal(quits, 1);
  } finally { controller.abort(); }
});

test('preparation cannot open an elevation prompt during recording and can be revoked while waiting', async () => {
  let launches = 0;
  const { driver, updates } = fixture(true, true, async () => { launches++; return async () => {}; }, () => true);
  driver.emit('update-downloaded', stagedRelease);
  assert.equal(updates.snapshot().phase, 'preparing');
  assert.match(updates.snapshot().message, /结束后/);
  updates.setAllowPrerelease(false);
  await updates.check();
  assert.equal(launches, 0);
  assert.equal(updates.snapshot().phase, 'latest');
});

test('only a verified prepared update can restart, once and while idle', async () => {
  let prepared!: (restart: () => Promise<void>) => void, restarts = 0, busy = false;
  const { driver, updates, installs } = fixture(false, true, () => new Promise(resolve => { prepared = resolve; }), () => busy);
  driver.emit('update-downloaded', stagedRelease);
  assert.equal(updates.snapshot().phase, 'preparing');
  assert.equal(updates.install(), false);
  assert.equal(updates.isInstalling(), false);
  prepared(async () => { restarts++; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.snapshot().phase, 'ready');
  assert.equal(updates.snapshot().prepared, true);
  busy = true;
  assert.equal(updates.install(), false);
  busy = false;
  assert.equal(updates.install(), true);
  assert.equal(updates.install(), false);
  assert.equal(restarts, 1);
  assert.equal(installs(), 0);
});

test('revocation cancels preparation, discards late readiness and never installs on quit', async () => {
  let prepared!: (restart: () => Promise<void>) => void, cancelled = false;
  const { driver, updates } = fixture(false, true, (_, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { cancelled = true; });
    prepared = resolve;
  }));
  driver.emit('update-downloaded', stagedRelease);
  updates.setAutomaticUpdates(false);
  prepared(async () => assert.fail('obsolete'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.equal(updates.snapshot().phase, 'idle');
  assert.equal(updates.install(), false);
});

test('denied elevation, lost installer and failed restart leave the current app usable', async () => {
  for (const failure of ['prepare', 'connection', 'restart']) {
    let lost!: () => void;
    const { driver, updates } = fixture(false, true, async (_, __, disconnect) => {
      lost = disconnect;
      if (failure === 'prepare') throw new Error('denied');
      return async () => { throw new Error('closed'); };
    });
    driver.emit('update-downloaded', stagedRelease);
    await new Promise(resolve => setImmediate(resolve));
    if (failure === 'connection') lost();
    if (failure === 'restart') assert.equal(updates.install(), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(updates.snapshot().phase, 'error');
    assert.equal(updates.isInstalling(), false);
    assert.equal(updates.install(), false);
  }
});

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
