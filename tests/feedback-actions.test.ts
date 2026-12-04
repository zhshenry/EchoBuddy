import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { FeedbackService } from '../electron/feedback-service';
import { feedbackStatus, type FeedbackBridge, type FeedbackDelivery, type FeedbackRecord } from '../shared/feedback';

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
    assert.equal(welinkCopies, 0);

    await click(button('返回填写'));
    await waitFor(() => document.querySelector('textarea') !== null);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '预览时留着的草稿');

    await openRecord('已经保存反馈包');
    assert.deepEqual(labels('.feedback-more-menu button'), ['复制反馈', '保存反馈包', '复制摘要并打开 WeLink', '删除本条反馈']);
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
    assert.equal(service.list()[0]?.status, 'local');
  } finally { await view.unmount(); }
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
