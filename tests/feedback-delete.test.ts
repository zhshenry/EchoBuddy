import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { FeedbackService } from '../electron/feedback-service';
import type { FeedbackBridge } from '../shared/feedback';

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

const delivery = { mode: 'auto' as const, channel: 'online' as const, company: false, online: true, receiver: 'maintainer', cliAvailable: false, checkedAt: '2026-12-03T02:00:00.000Z' };

function bridge(service: FeedbackService, remove: (id: string) => Promise<void> = async id => { service.remove(id); }): FeedbackBridge {
  return {
    prepare: async (description, page, images) => service.prepare(description, page, images),
    list: async () => service.list(),
    remove, images: async id => service.images(id),
    delivery: async () => delivery, setMode: async () => delivery,
    chooseCli: async () => delivery, resetCli: async () => delivery,
    installCli: async () => delivery, onCliInstallState: () => () => {},
    checkLogin: async () => ({ phase: 'required', message: '请扫码。' }), login: async () => ({ phase: 'required', message: '请扫码。' }),
    cancelLogin: async () => ({ phase: 'cancelled', message: '已结束。' }), openLoginUrl: async () => {},
    openLoginTerminal: async () => ({ phase: 'external', message: '请在命令行中扫码。' }), onLoginState: () => () => {},
    send: async () => { throw new Error('unused'); }, refresh: async () => { throw new Error('unused'); },
    export: async () => false, copy: async () => {}, copyWelink: async () => { throw new Error('unused'); },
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

async function mount(api: FeedbackBridge) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(FeedbackPanel, { api, product: 'EchoBuddy', context: 'settings-feedback' })); });
  await settle();
  return { root, async unmount() { await act(async () => { root.unmount(); }); host.remove(); } };
}

async function addDraft(name: string) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  assert.ok(input);
  const file = new dom.File([png], name, { type: 'image/png' });
  const transfer = new dom.DataTransfer();
  transfer.items.add(file);
  const tracked = input as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } };
  tracked._valueTracker?.setValue('unchanged');
  input.files = transfer.files as unknown as FileList;
  await act(async () => { input.dispatchEvent(new dom.Event('change', { bubbles: true }) as unknown as Event); });
  await waitFor(() => (document.body.textContent ?? '').includes('01-draft.png'));
}

test('deleting a saved feedback confirms first, returns to the untouched draft, and can empty the list', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-delete-ui-'));
  const downloads = mkdtempSync(join(tmpdir(), 'feedback-delete-downloads-'));
  t.after(() => { rmSync(directory, { recursive: true, force: true }); rmSync(downloads, { recursive: true, force: true }); });
  const service = new FeedbackService(directory, 'echobuddy', '0.3.1', async () => { throw new Error('delete must not send'); });
  const kept = service.prepare('较早的反馈', 'settings-feedback', [{ name: 'keep.png', source: 'file', data: png }]);
  const removed = service.prepare('要删除的反馈', 'settings-feedback', [{ name: 'shot.png', source: 'file', data: png }]);
  const removedImage = join(directory, 'attachments', removed.payload.feedbackId, '01-shot.png');
  const keptImage = join(directory, 'attachments', kept.payload.feedbackId, '01-keep.png');
  const exported = (await service.savePackage(removed.payload.feedbackId, downloads, 'maintainer')).handoff?.packagePath ?? '';
  localStorage.setItem('feedback-draft:EchoBuddy', '还没提交的草稿');
  const view = await mount(bridge(service));
  try {
    await addDraft('draft.png');
    await waitFor(() => (document.body.textContent ?? '').includes('我的反馈（2）'));
    const rowDelete = document.querySelector('.feedback-history-delete');
    assert.ok(rowDelete);
    await click(rowDelete);
    assert.equal(document.querySelector('.feedback-preview'), null);
    assert.match(document.querySelector('h2')?.textContent ?? '', /问题描述/);
    const confirm = document.querySelector('dialog');
    assert.ok(confirm instanceof HTMLDialogElement && confirm.open);
    const copy = confirm.textContent ?? '';
    assert.match(copy, /只会从这台设备移除这条反馈记录/);
    assert.match(copy, /应用数据目录中这条反馈的图片/);
    assert.match(copy, /不会撤回已经提交到反馈服务的报告/);
    assert.match(copy, /不会撤回已经发出的摘要/);
    assert.match(copy, /不会自动删除此前保存到下载文件夹的反馈包/);
    await click(button('取消', confirm));
    assert.equal(confirm.open, false);
    assert.equal(service.list().length, 2);
    assert.equal(existsSync(removedImage), true);
    await click(rowDelete);
    await act(async () => {
      const cancel = new Event('cancel', { cancelable: true });
      confirm.dispatchEvent(cancel);
      if (!cancel.defaultPrevented) confirm.close();
    });
    await settle();
    assert.equal(confirm.open, false);
    assert.equal(service.list().length, 2);
    assert.equal(existsSync(exported), true);

    const openRemoved = [...document.querySelectorAll('.feedback-history-open')].find(item => item.textContent?.includes('要删除的反馈'));
    assert.ok(openRemoved);
    await click(openRemoved);
    await waitFor(() => (document.querySelector('h2')?.textContent ?? '').includes('核对反馈内容'));
    const previewDelete = button('删除本条反馈');
    assert.equal(previewDelete.closest('.feedback-more-menu') instanceof HTMLElement, true);
    assert.equal(previewDelete.closest('.feedback-actions'), null);
    assert.equal(previewDelete.classList.contains('feedback-primary'), false);
    assert.ok(document.querySelector('.feedback-actions .feedback-primary'));
    await click(previewDelete);
    assert.equal(confirm.open, true);
    await click(confirm.querySelector('.settings-confirm')!);
    await waitFor(() => document.querySelector('textarea') !== null && (document.body.textContent ?? '').includes('我的反馈（1）'));
    assert.equal(document.querySelector('.feedback-preview'), null);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '还没提交的草稿');
    assert.match(document.body.textContent ?? '', /01-draft\.png/);
    assert.equal(localStorage.getItem('feedback-draft:EchoBuddy'), '还没提交的草稿');
    assert.equal(existsSync(removedImage), false);
    assert.equal(existsSync(join(directory, 'attachments', removed.payload.feedbackId)), false);
    assert.equal(existsSync(keptImage), true);
    assert.equal(existsSync(exported), true);
    assert.deepEqual(service.list().map(item => item.payload.feedbackId), [kept.payload.feedbackId]);
    assert.equal((document.body.textContent ?? '').includes('要删除的反馈'), false);
    assert.match(document.body.textContent ?? '', /较早的反馈/);

    await click(document.querySelector('.feedback-history-delete')!);
    await click(document.querySelector('.settings-confirm')!);
    await waitFor(() => (document.body.textContent ?? '').includes('还没有反馈记录。'));
    assert.match(document.body.textContent ?? '', /我的反馈（0）/);
    assert.equal(service.list().length, 0);
    assert.equal(existsSync(keptImage), false);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '还没提交的草稿');
    assert.match(document.body.textContent ?? '', /01-draft\.png/);
    assert.equal(existsSync(exported), true);
  } finally { await view.unmount(); }
});

test('a failed delete stays on screen and keeps the saved feedback', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-delete-fail-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new FeedbackService(directory, 'echobuddy', '0.3.1', async () => { throw new Error('unused'); });
  const record = service.prepare('删不掉的反馈', 'settings-feedback');
  let attempts = 0;
  localStorage.setItem('feedback-draft:EchoBuddy', '失败时也留着的草稿');
  const view = await mount(bridge(service, async () => { attempts += 1; throw new Error('无法更新本机反馈记录，请重试。'); }));
  try {
    await waitFor(() => (document.body.textContent ?? '').includes('我的反馈（1）'));
    await click(document.querySelector('.feedback-history-delete')!);
    const confirm = document.querySelector('dialog');
    assert.ok(confirm instanceof HTMLDialogElement && confirm.open);
    await click(confirm.querySelector('.settings-confirm')!);
    await waitFor(() => (confirm.textContent ?? '').includes('无法更新本机反馈记录，请重试。'));
    assert.equal(confirm.open, true);
    assert.match(document.body.textContent ?? '', /删不掉的反馈/);
    assert.match(document.body.textContent ?? '', /我的反馈（1）/);
    assert.equal(attempts, 1);
    assert.equal(service.list()[0]?.payload.feedbackId, record.payload.feedbackId);
    await click(button('取消', confirm));
    assert.equal(confirm.open, false);
    assert.equal(service.list().length, 1);
    assert.equal((document.querySelector('textarea') as HTMLTextAreaElement).value, '失败时也留着的草稿');
  } finally { await view.unmount(); }
});
