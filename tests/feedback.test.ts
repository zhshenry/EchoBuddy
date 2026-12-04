import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FeedbackService, FEEDBACK_ORIGIN } from '../electron/feedback-service';
import { feedbackCanRefreshStatus, feedbackStatus, feedbackEvents, type FeedbackRecord } from '../shared/feedback';

function fixture(t: { after(fn: () => void): void }, request: typeof fetch, product: 'onosan_workbench' | 'cmo_workbench' | 'echobuddy' = 'onosan_workbench') {
  const directory = mkdtempSync(join(tmpdir(), 'feedback-client-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, service: new FeedbackService(directory, product, '1.2.3', request) };
}
test('preview redacts diagnostics and description before saving, copying or sending; every product identifies itself', t => {
  for (const product of ['onosan_workbench', 'cmo_workbench', 'echobuddy'] as const) {
    const { service } = fixture(t, async () => { throw new Error('must not send during preview'); }, product);
    service.record({ stage: 'submit', selectedItemIds: ['private-A'], targetId: 'private-B', itemId: 'private-A' });
    const record = service.prepare('password=secret-value\nC:\\Users\\henry\\private.txt\nme@example.com', 'settings-about');
    const value = service.payload(record.payload.feedbackId);
    for (const secret of ['secret-value', 'henry', 'me@example.com', 'private-A', 'private-B']) assert.ok(!value.includes(secret));
    assert.equal(record.payload.product, product);
    assert.equal(record.status, 'local');
    assert.equal(service.list().length, 1);
    assert.deepEqual(feedbackEvents([{ selectedItemIds: ['A'], targetId: 'B', itemId: 'A' }])[0], { selectedItemIds: ['item-1'], targetId: 'item-2', itemId: 'item-1' });
  }
});
test('unknown POST outcome survives restart; retry checks the same id and never blindly creates a new report', async t => {
  let posts = 0;
  const f = fixture(t, async (url, options) => {
    assert.equal(url, FEEDBACK_ORIGIN + '/api/feedback'); assert.equal(options?.method, 'POST'); posts++;
    throw new Error('response lost');
  });
  const record = f.service.prepare('合成测试', 'settings-about');
  assert.ok((await f.service.send(record.payload.feedbackId)).error);
  const restarted = new FeedbackService(f.directory, 'onosan_workbench', '1.2.3', async url => {
    assert.equal(url, FEEDBACK_ORIGIN + '/api/feedback/' + record.payload.feedbackId);
    return Response.json({ feedbackId: record.payload.feedbackId, status: 'submitted' });
  });
  assert.equal((await restarted.send(record.payload.feedbackId)).status, 'submitted');
  assert.equal(posts, 1);
});
test('concurrent sends share one delivery and an unavailable status check does not trigger another POST', async t => {
  let posts = 0;
  const { service } = fixture(t, async (_url, options) => {
    if (options?.method === 'POST') { posts++; await new Promise(resolve => setTimeout(resolve, 10)); return Response.json({ feedbackId: id, status: 'pending' }, { status: 202 }); }
    throw new Error('offline');
  });
  const id = service.prepare('合成测试', 'test').payload.feedbackId;
  await Promise.all([service.send(id), service.send(id)]);
  await service.send(id);
  assert.equal(posts, 1);
});
test('malformed receipts cannot mark a report sent; progress needs an explicit fixed version', async t => {
  const { service } = fixture(t, async () => new Response('not json', { status: 200 }));
  const record = service.prepare('合成测试', 'test');
  const result = await service.send(record.payload.feedbackId);
  assert.equal(result.status, 'pending'); assert.ok(result.error);
  assert.equal(feedbackStatus({ ...record, status: 'submitted' }), '已提交，待处理');
  assert.equal(feedbackStatus({ ...record, status: 'submitted', progress: 'resolved' }), '已提交，待处理');
  assert.equal(feedbackStatus({ ...record, status: 'submitted', progress: 'resolved', fixVersion: 'v3.1.1' }), '已解决 · v3.1.1');
});
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('removing a saved feedback drops only that history entry and its app-data images', async t => {
  const downloads = mkdtempSync(join(tmpdir(), 'feedback-downloads-'));
  t.after(() => rmSync(downloads, { recursive: true, force: true }));
  const { directory, service } = fixture(t, async () => { throw new Error('delete must not send'); }, 'echobuddy');
  const kept = service.prepare('留下这一条', 'settings-feedback', [{ name: 'keep.png', source: 'file', data: png }]);
  const removed = service.prepare('删除这一条', 'settings-feedback', [{ name: 'shot.png', source: 'file', data: png }]);
  const removedId = removed.payload.feedbackId;
  const removedImage = join(directory, 'attachments', removedId, '01-shot.png');
  const keptImage = join(directory, 'attachments', kept.payload.feedbackId, '01-keep.png');
  assert.equal(existsSync(removedImage), true);
  const saved = await service.savePackage(removedId, downloads, 'maintainer');
  const exported = saved.handoff?.packagePath ?? '';
  assert.equal(existsSync(exported), true);
  const extra = join(downloads, 'notes.txt');
  writeFileSync(extra, 'keep');
  service.remove(removedId);
  assert.equal(existsSync(removedImage), false);
  assert.equal(existsSync(join(directory, 'attachments', removedId)), false);
  assert.equal(existsSync(exported), true);
  assert.equal(existsSync(extra), true);
  assert.equal(existsSync(keptImage), true);
  assert.equal(Buffer.compare(Buffer.from(service.images(kept.payload.feedbackId)[0].data), png), 0);
  assert.deepEqual(service.list().map(item => item.payload.feedbackId), [kept.payload.feedbackId]);
  const restarted = new FeedbackService(directory, 'echobuddy', '1.2.3', async () => { throw new Error('unused'); });
  assert.deepEqual(restarted.list().map(item => item.payload.feedbackId), [kept.payload.feedbackId]);
  assert.equal(existsSync(join(directory, 'feedback-events.json')), true);
  const stored = JSON.parse(readFileSync(join(directory, 'feedback-history.json'), 'utf8')) as { payload: { feedbackId: string } }[];
  assert.deepEqual(stored.map(item => item.payload.feedbackId), [kept.payload.feedbackId]);
});

test('invalid or unknown feedback ids are rejected and the saved history stays', t => {
  const { service } = fixture(t, async () => { throw new Error('unused'); });
  const record = service.prepare('留下这一条', 'settings-feedback');
  const id = record.payload.feedbackId;
  for (const value of ['', 'not-an-id', '../attachments', `${id}/../../etc/passwd`, 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', null, undefined, 0]) {
    assert.throws(() => service.remove(value), /反馈编号无效。/);
  }
  assert.throws(() => service.remove('00000000-0000-4000-8000-000000000000'), /找不到本机反馈记录。/);
  assert.deepEqual(service.list().map(item => item.payload.feedbackId), [id]);
});

test('a record that is still sending cannot be removed, and deletion is local after it finishes', async t => {
  let id = '';
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { directory, service } = fixture(t, async () => {
    await gate;
    return Response.json({ feedbackId: id, status: 'submitted' });
  });
  id = service.prepare('发送中的反馈', 'settings-feedback').payload.feedbackId;
  const pending = service.send(id);
  assert.throws(() => service.remove(id), /这条反馈正在处理，请稍后再删除。/);
  assert.equal(service.list().length, 1);
  release();
  assert.equal((await pending).status, 'submitted');
  service.remove(id);
  assert.deepEqual(service.list(), []);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'feedback-history.json'), 'utf8')), []);
});

test('a history or image failure does not claim a feedback record is gone', t => {
  const { directory, service } = fixture(t, async () => { throw new Error('unused'); }, 'echobuddy');
  const record = service.prepare('删不掉的反馈', 'settings-feedback', [{ name: 'shot.png', source: 'file', data: png }]);
  const id = record.payload.feedbackId;
  const folder = join(directory, 'attachments', id);
  const image = join(folder, '01-shot.png');
  // Directory chmod cannot deny deletion on Windows (or for a privileged Unix runner).
  // Inject the attachment failure, then use a real path collision for the history write.
  const removal = t.mock.method(service as unknown as { removeAttachments(id: string): void }, 'removeAttachments', () => { throw new Error('attachment deletion denied'); });
  assert.throws(() => service.remove(id), /无法删除本机反馈图片，记录仍保留。/);
  assert.equal(service.list()[0]?.payload.feedbackId, id);
  assert.equal(existsSync(image), true);
  const stored = JSON.parse(readFileSync(join(directory, 'feedback-history.json'), 'utf8')) as { payload: { feedbackId: string } }[];
  assert.equal(stored[0]?.payload.feedbackId, id);
  removal.mock.restore();
  mkdirSync(join(directory, 'feedback-history.json.tmp'));
  assert.throws(() => service.remove(id), /无法更新本机反馈记录，请重试。/);
  assert.equal(service.list()[0]?.payload.feedbackId, id);
  assert.equal(existsSync(image), true);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'feedback-history.json'), 'utf8')), stored);
});

test('status refresh can query submitted records and sent handoffs, and skips unsent local records', () => {
  const base = {
    payload: {
      feedbackId: '00000000-0000-4000-8000-000000000001', product: 'echobuddy' as const, appVersion: '0.3.1', description: '测试',
      diagnostics: { platform: 'win32', arch: 'x64', osVersion: '10', electronVersion: '', nodeVersion: '', page: 'settings-feedback', events: [] },
    },
    createdAt: '2026-12-04T00:00:00.000Z',
  };
  const handoff = (state: NonNullable<FeedbackRecord['handoff']>['state']): NonNullable<FeedbackRecord['handoff']> =>
    ({ state, receiver: 'z00545972', packagePath: 'package.json' });
  const record = (status: FeedbackRecord['status'], extra: Partial<FeedbackRecord> = {}): FeedbackRecord => ({ ...base, status, ...extra });
  assert.equal(feedbackCanRefreshStatus(record('local')), false);
  assert.equal(feedbackCanRefreshStatus(record('local', { handoff: handoff('saved') })), false);
  assert.equal(feedbackCanRefreshStatus(record('failed')), false);
  assert.equal(feedbackCanRefreshStatus(record('failed', { handoff: handoff('sent') })), false);
  assert.equal(feedbackCanRefreshStatus(record('local', { handoff: handoff('sent') })), true);
  assert.equal(feedbackCanRefreshStatus(record('local', { handoff: handoff('sending') })), true);
  assert.equal(feedbackCanRefreshStatus(record('local', { handoff: handoff('unconfirmed') })), true);
  assert.equal(feedbackCanRefreshStatus(record('pending')), true);
  assert.equal(feedbackCanRefreshStatus(record('submitted')), true);
  assert.equal(feedbackCanRefreshStatus(record('submitted', {
    attachments: [{ name: '01-a.png', label: '图', type: 'image/png', bytes: 8 }],
  })), true);
});

test('large diagnostic metadata is bounded before the user previews the exact upload', t => {
  const { service } = fixture(t, async () => { throw new Error('preview must not send'); });
  for (let index = 0; index < 100; index++) service.record({ stage: '测'.repeat(160), tool: '测'.repeat(160), errorCode: '测'.repeat(160), messageId: '测'.repeat(160) });
  const report = service.prepare('说明'.repeat(2000), 'test');
  assert.ok(report.payload.diagnostics.events.length < 100);
  assert.ok(Buffer.byteLength(service.payload(report.payload.feedbackId), 'utf8') < 65536);
});
