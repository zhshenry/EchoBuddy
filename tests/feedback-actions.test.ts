import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { FeedbackService } from '../electron/feedback-service';
import { feedbackStatus, type FeedbackBridge, type FeedbackCliInstallState, type FeedbackDelivery, type FeedbackLoginState, type FeedbackRecord } from '../shared/feedback';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dom = new Window({ url: 'https://echobuddy.local/settings' });
for (const name of ['document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLButtonElement', 'HTMLDialogElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'Blob', 'File', 'FileReader', 'DataTransfer', 'Event', 'KeyboardEvent'] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom[name] });
}
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom });
Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 16) });
Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: (handle: number) => clearTimeout(handle) });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { FeedbackPanel } = await import('../src/views/FeedbackPanel');

const online = { mode: 'auto' as const, channel: 'online' as const, company: false, online: true, receiver: 'maintainer', cliAvailable: false, checkedAt: '2026-12-04T02:00:00.000Z' };
const welink = { ...online, channel: 'welink' as const, company: true, receiver: 'z00545972', cliAvailable: false };

function bridge(service: FeedbackService, delivery: FeedbackDelivery, extra: Partial<FeedbackBridge> = {}): FeedbackBridge {
  return {
    prepare: async (description, page, images) => service.prepare(description, page, images),
    list: async () => service.list(),
    remove: async id => { service.remove(id); },
    images: async id => service.images(id),
    delivery: async () => delivery,
    setMode: async () => delivery,
    chooseCli: async () => delivery, resetCli: async () => delivery,
    installCli: async () => delivery, onCliInstallState: () => () => {},
    checkLogin: async () => ({ phase: 'ready', message: 'WeLink 命令行已登录。' }), login: async () => ({ phase: 'required', message: '请扫码。' }),
    cancelLogin: async () => ({ phase: 'cancelled', message: '已结束。' }), openLoginUrl: async () => {},
    openLoginTerminal: async () => ({ phase: 'external', message: '请在命令行中扫码。' }), onLoginState: () => () => {},
    send: async () => { throw new Error('unused'); },
    refresh: async () => { throw new Error('unused'); },
    export: async () => false,
    copy: async () => {},
    copyWelink: async () => { throw new Error('unused'); },
    ...extra,
  };
}

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

async function waitFor(read: () => boolean) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (read()) return;
    await settle();
  }
  assert.equal(read(), true, document.body.textContent ?? '');
}

async function click(element: Element) {
  await act(async () => { (element as HTMLElement).click(); });
  await settle();
}

function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  assert.ok(found, label);
  return found as HTMLButtonElement;
}

function labels(selector: string): string[] {
  return [...document.querySelectorAll(selector)].map(item => item.textContent?.trim() ?? '');
}

async function mount(api: FeedbackBridge) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(FeedbackPanel, { api, product: 'EchoBuddy', context: 'settings-feedback' })); });
  await settle();
  return { root, async unmount() { await act(async () => { root.unmount(); }); host.remove(); } };
}

async function openRecord(title: string) {
  const opener = [...document.querySelectorAll('.feedback-history-open')].find(item => item.textContent?.includes(title));
  assert.ok(opener, title);
  await click(opener);
  await waitFor(() => (document.querySelector('h2')?.textContent ?? '').includes('核对反馈内容'));
}

test('network change events bypass cached detection and update the preview without sending', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-network-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('detection must not submit'); });
  const record = service.prepare('切换网络时保留预览', 'settings-feedback');
  const probes: Array<boolean | undefined> = [];
  let route: FeedbackDelivery = online, sends = 0;
  const view = await mount(bridge(service, online, {
    delivery: async force => { probes.push(force); return route; },
    send: async () => { sends++; throw new Error('requires explicit confirmation'); },
  }));
  try {
    await openRecord('切换网络时保留预览');
    assert.match(document.querySelector('.feedback-recipient')?.textContent ?? '', /在线反馈服务.*查询处理状态/);
    for (const event of ['online', 'offline']) {
      route = event === 'online' ? welink : online;
      await act(async () => { window.dispatchEvent(new Event(event)); });
      await settle();
      assert.equal(probes.at(-1), true);
      assert.match(document.querySelector('.feedback-recipient')?.textContent ?? '',
        event === 'online' ? /WeLink 维护人 z00545972.*完整反馈包/ : /在线反馈服务/);
      assert.equal(document.querySelector('.feedback-preview .feedback-primary')?.textContent?.trim(), event === 'online' ? '确认发送摘要' : '确认发送');
    }
    assert.equal(sends, 0); assert.equal(service.list().find(item => item.payload.feedbackId === record.payload.feedbackId)?.status, 'local');
  } finally { await view.unmount(); }
  const count = probes.length;
  window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('offline'));
  assert.equal(probes.length, count);
});

test('rechecking hides previous handoff details and a saved manual preference never forces a login or send', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-network-recheck-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  service.prepare('手动选择测试', 'settings-feedback');
  let reads = 0, logins = 0, sends = 0;
  let finish!: (value: FeedbackDelivery) => void;
  const view = await mount(bridge(service, welink, {
    delivery: async () => {
      if (++reads === 1) return { ...welink, mode: 'intranet' };
      if (reads === 2) return new Promise<FeedbackDelivery>(resolve => { finish = resolve; });
      throw new Error('WeLink');
    },
    checkLogin: async () => { logins++; throw new Error('must not log in'); },
    send: async () => { sends++; throw new Error('must not send'); },
  }));
  try {
    await openRecord('手动选择测试');
    assert.match(document.body.textContent ?? '', /WeLink 维护人/);
    await click(button('重新检测'));
    assert.deepEqual(labels('.feedback-detection'), ['正在检测…']);
    assert.doesNotMatch(document.body.textContent ?? '', /内网|公网|WeLink|z00545972|一键安装|仅保存在本机/i);
    assert.equal(button('确认发送').disabled, true);
    await act(async () => { finish({ ...welink, mode: 'intranet', company: false, cliPath: 'welink-cli.exe', cliAvailable: true }); });
    await settle();
    assert.doesNotMatch(document.body.textContent ?? '', /内网|公网|WeLink|z00545972/i);
    assert.match(document.body.textContent ?? '', /所选方式不可用/);
    assert.equal(button('确认发送').disabled, true);
    await click(button('重新检测'));
    assert.deepEqual(labels('.feedback-network'), ['反馈通道不可用']);
    assert.doesNotMatch(document.body.textContent ?? '', /内网|公网|WeLink|z00545972/i);
    assert.equal(logins, 0);
    assert.equal(sends, 0);
  } finally { await view.unmount(); }
});

test('preview keeps return and one primary action, and reaches the other actions from more', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', '0.3.1', async () => { throw new Error('menu actions must not send'); });
  const local = service.prepare('本机一条反馈', 'settings-feedback');
  const handed = service.prepare('已经保存反馈包', 'settings-feedback');
  const downloads = mkdtempSync(join(tmpdir(), 'feedback-actions-downloads-'));
  t.after(() => rmSync(downloads, { recursive: true, force: true }));
  await service.savePackage(handed.payload.feedbackId, downloads, 'maintainer');
  let copied = '';
  let exported = '';
  let welinkCopies = 0;
  localStorage.setItem('feedback-draft:EchoBuddy', '预览时留着的草稿');
  const view = await mount(bridge(service, online, {
    copy: async id => { copied = id; },
    export: async id => { exported = id; return true; },
    copyWelink: async () => { welinkCopies += 1; throw new Error('online preview has no WeLink action'); },
  }));
  try {
    await waitFor(() => (document.body.textContent ?? '').includes('我的反馈（2）'));
    const refresh = document.querySelector('.feedback-history-refresh');
    assert.ok(refresh instanceof HTMLButtonElement);
    assert.equal(refresh.textContent, '刷新状态');
    const headingButtons = [...document.querySelectorAll('.feedback-history-heading > button')];
    assert.equal(headingButtons.length, 2);
    assert.match(headingButtons[0]?.textContent ?? '', /我的反馈（2）/);
    assert.equal(headingButtons[1], refresh);
    assert.equal(refresh.closest('.feedback-preview'), null);
    assert.equal(refresh.closest('.feedback-actions'), null);

    await openRecord('本机一条反馈');
    assert.deepEqual(labels('.feedback-preview .feedback-actions > button'), ['返回填写', '更多', '确认发送']);
    assert.deepEqual(labels('.feedback-more-menu button'), ['复制反馈', '保存反馈包', '删除本条反馈']);
    assert.equal(labels('.feedback-preview .feedback-actions > button').includes('刷新状态'), false);
    const more = button('更多');
    assert.equal(more.getAttribute('aria-haspopup'), 'menu');
    assert.equal(document.getElementById(more.getAttribute('popovertarget') ?? '')?.classList.contains('feedback-more-menu'), true);

    await click(button('复制反馈'));
    await waitFor(() => (document.body.textContent ?? '').includes('已复制反馈内容，尚未发送。'));
    assert.equal(copied, local.payload.feedbackId);
    assert.equal(feedbackStatus(service.list().find(item => item.payload.feedbackId === local.payload.feedbackId)!), '本机保存，待发送');

    await click(button('保存反馈包'));
    await waitFor(() => (document.body.textContent ?? '').includes('反馈包已保存，尚未因此发送。'));
    assert.equal(exported, local.payload.feedbackId);
    assert.doesNotMatch(document.body.textContent ?? '', /内网|公网|WeLink/i);
    assert.equal(welinkCopies, 0);

    await click(button('返回填写'));
    await waitFor(() => document.querySelector('textarea') !== null);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '预览时留着的草稿');

    await openRecord('已经保存反馈包');
    assert.deepEqual(labels('.feedback-more-menu button'), ['复制反馈', '保存反馈包', '删除本条反馈']);
    const previewDelete = button('删除本条反馈');
    assert.equal(previewDelete.closest('.feedback-more-menu') instanceof HTMLElement, true);
    await click(previewDelete);
    const confirm = document.querySelector('dialog');
    assert.ok(confirm instanceof HTMLDialogElement && confirm.open);
    assert.match(confirm.textContent ?? '', /只会从这台设备移除这条反馈记录/);
    assert.match(confirm.textContent ?? '', /不会撤回已经提交到反馈服务的报告/);
    await click(button('取消', confirm));
    assert.equal(confirm.open, false);
    assert.equal(service.list().length, 2);
    assert.equal(document.querySelector('.feedback-preview') !== null, true);
    assert.match(document.body.textContent ?? '', /已经保存反馈包/);
  } finally { await view.unmount(); }
});

test('WeLink summary stays in the more menu when that handoff is available', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-actions-welink-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', '0.3.1', async () => { throw new Error('must not send'); });
  const record = service.prepare('内网反馈', 'settings-feedback');
  let opened = false;
  const view = await mount(bridge(service, welink, {
    delivery: async () => opened ? online : welink,
    copyWelink: async id => {
      assert.equal(id, record.payload.feedbackId);
      opened = true;
      return { record: service.list()[0], opened: false };
    },
  }));
  try {
    await waitFor(() => (document.body.textContent ?? '').includes('我的反馈（1）'));
    await openRecord('内网反馈');
    assert.deepEqual(labels('.feedback-preview .feedback-actions > button'), ['返回填写', '更多', '确认发送摘要']);
    assert.deepEqual(labels('.feedback-more-menu button'), ['复制反馈', '保存反馈包', '复制摘要并打开 WeLink', '删除本条反馈']);
    await click(button('复制摘要并打开 WeLink'));
    await waitFor(() => (document.body.textContent ?? '').includes('摘要已复制。请手动打开 WeLink'));
    assert.equal(opened, true);
    await click(button('重新检测'));
    assert.doesNotMatch(document.body.textContent ?? '', /WeLink|z00545972/i);
    assert.equal(service.list()[0]?.status, 'local');
  } finally { await view.unmount(); }
});

test('WeLink CLI selection, cancellation and reset update the preview without sending or accepting stale checks', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-cli-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  service.prepare('选择命令行工具', 'settings-feedback');
  const path = String.raw`D:\Softwares\UniAssistant\resources\bundled\opencode\welink-cli.exe`;
  const selected = { ...welink, cliAvailable: true, cliPath: path, cliSelectedPath: path };
  let choices = 0, resets = 0, reads = 0, sends = 0;
  let stale!: (value: FeedbackDelivery) => void;
  const view = await mount(bridge(service, welink, {
    delivery: async () => ++reads === 1 ? welink : new Promise<FeedbackDelivery>(resolve => { stale = resolve; }),
    chooseCli: async () => {
      if (++choices === 1) return welink; // Native dialog cancelled.
      window.dispatchEvent(new Event('focus'));
      return selected;
    },
    resetCli: async () => { resets++; return welink; },
    send: async () => { sends++; throw new Error('must not send'); },
  }));
  try {
    await openRecord('选择命令行工具');
    assert.equal(button('确认发送摘要').disabled, true);
    await click(button('选择命令行工具'));
    assert.equal(button('确认发送摘要').disabled, true);
    await click(button('选择命令行工具'));
    assert.match(document.body.textContent ?? '', /已找到 WeLink 命令行工具，发送前会检查登录状态/);
    assert.equal(document.querySelector('.feedback-cli-path')?.textContent, `手动选择：${path}`);
    assert.equal(button('确认发送摘要').disabled, false);
    await act(async () => { stale(welink); });
    await settle();
    assert.equal(button('确认发送摘要').disabled, false);
    await click(button('恢复自动查找'));
    assert.equal(button('确认发送摘要').disabled, true);
    assert.equal(document.querySelector('.feedback-cli-path'), null);
    assert.equal(resets, 1); assert.equal(sends, 0);
    assert.equal(service.list()[0].status, 'local');
  } finally { await view.unmount(); }
});

test('a stale saved CLI path explains automatic fallback and rejected selections leave the current tool usable', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-cli-stale-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  service.prepare('检查工具路径', 'settings-feedback');
  const automatic = { ...welink, cliAvailable: true, cliPath: String.raw`E:\WeClaw Desktop\resources\bundled\opencode\welink-cli.exe`,
    cliSelectedPath: String.raw`D:\Removed\welink-cli.exe` };
  let route: FeedbackDelivery = automatic;
  const view = await mount(bridge(service, automatic, {
    delivery: async () => route,
    chooseCli: async () => { throw new Error('请选择存在的 welink-cli.exe 文件。'); },
  }));
  try {
    assert.doesNotMatch(document.body.textContent ?? '', /WeLink|z00545972/i);
    await openRecord('检查工具路径');
    assert.match(document.body.textContent ?? '', /已保存的工具路径已失效。当前使用自动找到的工具/);
    assert.match(document.querySelector('.feedback-cli-path')?.textContent ?? '', /^自动找到/);
    await click(button('重新选择工具'));
    assert.match(document.body.textContent ?? '', /请选择存在的 welink-cli.exe 文件/);
    assert.match(document.querySelector('.feedback-cli-path')?.textContent ?? '', /^自动找到/);
    route = online;
    await click(button('重新检测'));
    assert.doesNotMatch(document.body.textContent ?? '', /WeLink|z00545972/i);
  } finally { await view.unmount(); }
});

test('one-click installation shows live progress and enables a local preview without logging in or sending', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-install-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  service.prepare('安装工具测试', 'settings-feedback');
  let current: FeedbackDelivery = welink, installs = 0, sends = 0, unsubscribed = false;
  let notify!: (state: FeedbackCliInstallState) => void;
  let finish!: (value: FeedbackDelivery) => void;
  const view = await mount(bridge(service, welink, {
    delivery: async () => current,
    onCliInstallState: callback => { notify = callback; return () => { unsubscribed = true; }; },
    installCli: () => {
      installs++; notify({ phase: 'checking', message: '正在查询版本…' });
      return new Promise(resolve => { finish = resolve; });
    },
    send: async () => { sends++; throw new Error('must not send'); },
  }));
  try {
    await openRecord('安装工具测试');
    assert.equal(button('确认发送摘要').disabled, true);
    assert.match(document.body.textContent ?? '', /一键安装需要连接公司内网或 VPN/);
    await click(button('一键安装工具'));
    assert.equal(button('安装中…').disabled, true);
    assert.equal(button('选择命令行工具').disabled, true);
    await act(async () => { notify({ phase: 'downloading', message: '正在下载工具 1.0.20…', version: '1.0.20' }); });
    assert.match(document.querySelector('.feedback-cli [role="status"]')?.textContent ?? '', /正在下载工具/);
    await act(async () => {
      const state = { phase: 'done' as const, message: '工具 1.0.20 已安装。', version: '1.0.20' };
      current = { ...welink, cliAvailable: true, cliPath: String.raw`C:\UserData\tools\welink\welink-cli.exe`, cliInstall: state };
      notify(state); finish(current);
    });
    await waitFor(() => !button('确认发送摘要').disabled);
    assert.match(document.body.textContent ?? '', /发送前会检查登录状态/);
    assert.equal(labels('.feedback-cli-controls button').includes('一键安装工具'), false);
    assert.equal(installs, 1); assert.equal(sends, 0);
    assert.equal(service.list()[0].status, 'local'); assert.equal(service.list()[0].handoff, undefined);
  } finally { await view.unmount(); }
  assert.equal(unsubscribed, true);
});

test('installation failure remains actionable and retry uses the same installation entry', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-install-retry-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  let current: FeedbackDelivery = welink, calls = 0;
  const view = await mount(bridge(service, welink, {
    delivery: async () => current,
    installCli: async () => {
      calls++;
      current = calls === 1 ? { ...welink, cliInstall: { phase: 'error', message: '无法连接公司软件源，请连接公司内网或 VPN 后重试。' } }
        : { ...welink, cliAvailable: true, cliPath: String.raw`C:\UserData\tools\welink\welink-cli.exe`, cliInstall: { phase: 'done', message: '工具已安装。' } };
      return current;
    },
  }));
  try {
    await click(button('一键安装工具'));
    assert.match(document.querySelector('.feedback-cli [role="alert"]')?.textContent ?? '', /公司软件源/);
    assert.equal(button('重试安装').disabled, false);
    assert.equal(button('选择命令行工具').disabled, false);
    await click(button('重试安装'));
    assert.equal(document.querySelector('.feedback-cli [role="alert"]'), null);
    assert.match(document.body.textContent ?? '', /工具已安装/);
    assert.doesNotMatch(document.body.textContent ?? '', /WeLink|z00545972/i);
    assert.equal(calls, 2);
  } finally { await view.unmount(); }
});

test('QR login updates in place, stale results cannot hide success, and only explicit send delivers the preview', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-qr-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not upload'); });
  const record = service.prepare('扫码后再确认发送', 'settings-feedback');
  const delivery = { ...welink, cliAvailable: true, cliPath: 'fixture.exe' };
  let state: FeedbackLoginState = { phase: 'required', message: '尚未登录，请扫码。' };
  let notify!: (value: FeedbackLoginState) => void, scans = 0, sends = 0, unsubscribed = false;
  let finishLogin!: (value: FeedbackLoginState) => void;
  const api = bridge(service, delivery, {
    delivery: async () => ({ ...delivery, login: state }),
    checkLogin: async () => state,
    onLoginState: callback => { notify = callback; return () => { unsubscribed = true; }; },
    login: () => {
      scans++;
      state = { phase: 'waiting', message: '请用手机 WeLink 扫码。', qr: 'data:image/svg+xml;base64,PHN2Zy8+' };
      notify(state); return new Promise(resolve => { finishLogin = resolve; });
    },
    send: async id => { sends++; return service.list().find(item => item.payload.feedbackId === id)!; },
  });
  const view = await mount(api);
  try {
    await openRecord('扫码后再确认发送');
    assert.equal(button('确认发送摘要').disabled, true);
    await click(button('扫码登录'));
    assert.ok(document.querySelector('.feedback-login-qr'));
    assert.equal((document.querySelector('.feedback-preview .feedback-primary') as HTMLButtonElement).disabled, true); assert.equal(sends, 0);
    assert.equal(button('选择命令行工具').disabled, true);
    await act(async () => { state = { phase: 'scanned', message: '已扫码，请在手机上确认。' }; notify(state); });
    assert.equal(document.querySelector('.feedback-login-qr'), null);
    assert.equal((document.querySelector('.feedback-preview .feedback-primary') as HTMLButtonElement).disabled, true);
    await act(async () => {
      state = { phase: 'ready', message: 'WeLink 命令行已登录。' }; notify(state);
      finishLogin({ phase: 'waiting', message: '过时的等待扫码状态。' });
    });
    assert.equal(button('确认发送摘要').disabled, false); assert.equal(sends, 0);
    assert.equal(scans, 1); assert.equal(service.list()[0].handoff, undefined);
    await click(button('确认发送摘要'));
    assert.equal(sends, 1); assert.equal(service.list()[0].payload.feedbackId, record.payload.feedbackId);
  } finally { await view.unmount(); }
  assert.equal(unsubscribed, true);
});

test('QR failure keeps retry and browser/terminal fallbacks usable; closing the page cancels only its active scan', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-qr-fallback-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', 'test', async () => { throw new Error('must not send'); });
  const delivery = { ...welink, cliAvailable: true, cliPath: 'fixture.exe' };
  let state: FeedbackLoginState = { phase: 'required', message: '请扫码。' }, links = 0, terminals = 0, cancels = 0;
  const view = await mount(bridge(service, delivery, {
    checkLogin: async () => state,
    login: async () => { state = { phase: 'waiting', message: '请打开登录页。', url: 'https://scan.example.test' }; return state; },
    openLoginUrl: async () => { links++; },
    openLoginTerminal: async () => { terminals++; state = { phase: 'external', message: '在命令行中扫码。' }; return state; },
    cancelLogin: async () => { cancels++; return { phase: 'cancelled', message: '已结束。' }; },
  }));
  try {
    await click(button('扫码登录'));
    await click(button('在浏览器中扫码')); assert.equal(links, 1);
    await click(button('在命令行窗口中登录')); assert.equal(terminals, 1);
    assert.match(document.body.textContent ?? '', /在命令行中扫码/);
    await click(button('扫码登录'));
    assert.ok(button('结束本次扫码'));
  } finally { await view.unmount(); }
  assert.equal(cancels, 1);
});

test('refresh status queries submitted records once and leaves unsent local records unchanged', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-refresh-'));
  const downloads = mkdtempSync(join(tmpdir(), 'feedback-refresh-downloads-'));
  t.after(() => { rmSync(directory, { recursive: true, force: true }); rmSync(downloads, { recursive: true, force: true }); });
  const calls: Array<{ method: string; url: string }> = [];
  let pendingId = '';
  const request: typeof fetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(url) });
    if (method !== 'POST') {
      const feedbackId = String(url).split('/').pop();
      return Response.json({ feedbackId, status: 'submitted', progress: 'in-progress' });
    }
    const body = init?.body;
    const feedbackId = typeof body === 'string'
      ? JSON.parse(body).feedbackId as string
      : JSON.parse(String((body as FormData).get('feedback'))).feedbackId as string;
    const status = feedbackId === pendingId ? 'pending' : 'submitted';
    return Response.json({ feedbackId, status }, { status: status === 'pending' ? 202 : 200 });
  };
  const draft = new FeedbackService(directory, 'echobuddy', '0.3.1', request);
  const local = draft.prepare('只在本机的反馈', 'settings-feedback');
  const saved = draft.prepare('只保存了反馈包', 'settings-feedback');
  await draft.savePackage(saved.payload.feedbackId, downloads, 'maintainer');
  const sent = draft.prepare('摘要已发出', 'settings-feedback');
  await draft.handoff(sent.payload.feedbackId, downloads, 'z00545972', {
    check: async () => undefined,
    send: async () => ({ state: 'sent' as const }),
  });
  const waiting = draft.prepare('等待转交的反馈', 'settings-feedback');
  pendingId = waiting.payload.feedbackId;
  await draft.send(waiting.payload.feedbackId);
  const submitted = draft.prepare('已经提交的反馈', 'settings-feedback');
  await draft.send(submitted.payload.feedbackId);
  const images = draft.prepare('图片还没上传', 'settings-feedback', [{ name: 'shot.png', source: 'file', data: png }]);
  await draft.send(images.payload.feedbackId);
  const failed = draft.prepare('转交失败的反馈', 'settings-feedback');
  const snapshot = draft.list();
  const failedRow = snapshot.find(item => item.payload.feedbackId === failed.payload.feedbackId);
  assert.ok(failedRow);
  failedRow.status = 'failed';
  failedRow.error = '接收端未能转交，请保存反馈包交给维护人。';
  writeFileSync(join(directory, 'feedback-history.json'), JSON.stringify(snapshot));
  const service = new FeedbackService(directory, 'echobuddy', '0.3.1', request);
  const queried: string[] = [];
  const sends: string[] = [];
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  const originalInterval = window.setInterval;
  const intervals: Array<{ delay: number; fn: TimerHandler }> = [];
  window.setInterval = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
    intervals.push({ delay: Number(delay), fn });
    return originalInterval(fn, delay as number, ...args);
  }) as typeof window.setInterval;
  localStorage.setItem('feedback-draft:EchoBuddy', '刷新时留着的草稿');
  const view = await mount(bridge(service, online, {
    send: async id => { sends.push(id); throw new Error('list refresh must not send'); },
    refresh: async id => {
      queried.push(id);
      if (queried.length === 1) await hold;
      return service.refresh(id);
    },
  }));
  try {
    await waitFor(() => (document.body.textContent ?? '').includes('我的反馈（7）') && (document.body.textContent ?? '').includes('重新检测'));
    assert.equal(queried.length, 0);
    assert.ok(intervals.length >= 1);
    assert.ok(intervals.every(timer => timer.delay === 30000));
    await act(async () => { for (const timer of intervals) (timer.fn as () => void)(); });
    await settle();
    assert.equal(queried.length, 0);
    assert.equal(sends.length, 0);

    await click(document.querySelector('.feedback-history-disclosure')!);
    assert.equal(document.querySelector('.feedback-history-disclosure')?.getAttribute('aria-expanded'), 'true');
    await openRecord('只在本机的反馈');
    const localBefore = service.list().find(item => item.payload.feedbackId === local.payload.feedbackId);
    const savedBefore = service.list().find(item => item.payload.feedbackId === saved.payload.feedbackId);
    const failedBefore = service.list().find(item => item.payload.feedbackId === failed.payload.feedbackId);
    const cursor = calls.length;
    const refreshButton = button('刷新状态');
    await act(async () => { refreshButton.click(); });
    await waitFor(() => refreshButton.textContent === '正在刷新…');
    assert.equal(refreshButton.disabled, true);
    assert.equal(refreshButton.getAttribute('aria-busy'), 'true');
    assert.equal(document.querySelector('.feedback-actions .feedback-primary')?.textContent?.trim(), '确认发送');
    assert.equal((document.body.textContent ?? '').includes('正在刷新…'), true);
    assert.equal((document.body.textContent ?? '').includes('已提交，待处理'), true);
    assert.equal(calls.length, cursor);
    assert.equal(sends.length, 0);
    assert.equal(document.querySelector('.feedback-history-disclosure')?.getAttribute('aria-expanded'), 'true');

    await act(async () => { release(); });
    await waitFor(() => refreshButton.textContent === '刷新状态' && (document.body.textContent ?? '').includes('处理中'));
    assert.equal(refreshButton.getAttribute('aria-busy'), null);
    assert.equal(refreshButton.disabled, false);
    assert.deepEqual(queried.slice().sort(), [images.payload.feedbackId, submitted.payload.feedbackId, waiting.payload.feedbackId, sent.payload.feedbackId].sort());
    assert.equal(sends.length, 0);
    const during = calls.slice(cursor);
    assert.equal(during.length, 4);
    assert.ok(during.every(call => call.method === 'GET'));
    assert.deepEqual(new Set(during.map(call => call.url.split('/').pop())), new Set(queried));
    const body = document.body.textContent ?? '';
    assert.match(body, /只在本机的反馈/);
    assert.match(body, /本机保存，待发送/);
    assert.match(body, /反馈包已保存，待转交/);
    assert.match(body, /转交失败/);
    assert.match(body, /反馈已提交，图片待上传/);
    assert.match(body, /处理中/);
    assert.equal(body.includes('已提交，待处理'), false);
    assert.equal(body.includes('已接收，等待转交'), false);
    assert.equal(body.includes('摘要已发送，反馈包待转交'), false);
    assert.equal(body.includes('部分反馈状态暂时无法刷新'), false);
    assert.deepEqual(service.list().find(item => item.payload.feedbackId === local.payload.feedbackId), localBefore);
    assert.deepEqual(service.list().find(item => item.payload.feedbackId === saved.payload.feedbackId), savedBefore);
    assert.deepEqual(service.list().find(item => item.payload.feedbackId === failed.payload.feedbackId), failedBefore);
    assert.equal(feedbackStatus(service.list().find(item => item.payload.feedbackId === submitted.payload.feedbackId)!), '处理中');
    assert.equal(feedbackStatus(service.list().find(item => item.payload.feedbackId === images.payload.feedbackId)!), '反馈已提交，图片待上传');
    assert.equal(document.querySelector('.feedback-history-disclosure')?.getAttribute('aria-expanded'), 'true');
    assert.equal(localStorage.getItem('feedback-draft:EchoBuddy'), '刷新时留着的草稿');
    await click(button('返回填写'));
    await waitFor(() => document.querySelector('textarea') !== null);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '刷新时留着的草稿');
    assert.equal(service.list().length, 7);
  } finally {
    release();
    window.setInterval = originalInterval;
    await view.unmount();
  }
});
