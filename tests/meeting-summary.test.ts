import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { MeetingSummaries, formatMeetingSummary, parseMeetingSummary, transcriptRevision } from '../electron/meeting/summary';
import type { ModelClient } from '../electron/text-service';
import type { MeetingLine, MeetingRecord } from '../shared/meeting-contracts';
import type { MeetingSummaryContent, MeetingSummaryState } from '../shared/text-processing';

const lines: MeetingLine[] = [
  { id: 'line-a', startMs: 1000, endMs: 5000, source: 'microphone', speaker: 0, text: '请我先完成测试，周五发布。' },
  { id: 'line-b', startMs: 6000, endMs: 8000, source: 'system', speaker: 1, text: '先不要发布，测试结果还没有确认。' },
];
const content: MeetingSummaryContent = {
  overview: { text: '讨论发布安排。', sourceLineIds: ['line-a', 'line-b'] },
  decisions: [], tasks: [{ text: '{{speaker:0}} 先完成测试。', sourceLineIds: ['line-a'], ownerSpeakerId: 0, dueText: null }],
  openQuestions: [{ text: '发布安排尚有分歧。', sourceLineIds: ['line-b'] }],
};
async function fixture(t: TestContext, source = structuredClone(lines)) {
  const directory = await mkdtemp(join(tmpdir(), 'echobuddy-ai-summary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record: MeetingRecord = { id: randomUUID(), title: '测试会议', createdAt: Date.now(), sources: ['microphone', 'system'],
    language: 'auto', durationMs: 10000, processedMs: 10000, status: 'ready', warning: '', error: '', speakerNames: { 0: '小王' } };
  let exists = true;
  const calls: object[][] = [], states: MeetingSummaryState[] = [];
  let request: ModelClient['request'] = async () => JSON.stringify(content);
  const client: ModelClient = { model: 'fixture-model', cacheKey: 'fixture-config', request: (...args) => request(...args) };
  const detail = async () => exists ? { record, lines: source } : null;
  const store = { directory: (_id: string) => directory, get: (_id: string) => exists ? record : undefined };
  function create() {
    return new MeetingSummaries(store, detail, { snapshot: () => ({ ...client, request: (...args) => { calls.push(JSON.parse(args[0][1].content)); return request(...args); } }) }, () => ({}), state => states.push(state));
  }
  const summaries = create();
  return { summaries, create, record, source, directory, calls, states, respond: (next: ModelClient['request']) => { request = next; }, remove: () => { exists = false; } };
}

test('summary validation rejects invented references and leaves unsupported owner/date unconfirmed', () => {
  assert.throws(() => parseMeetingSummary(JSON.stringify({ ...content, overview: { text: '编造', sourceLineIds: ['missing'] } }), lines));
  const parsed = parseMeetingSummary(JSON.stringify({ ...content,
    decisions: [{ text: '无出处的结论', sourceLineIds: ['missing'] }],
    tasks: [{ ...content.tasks[0], ownerSpeakerId: 'invented', dueText: '明年1月1日' }],
  }), lines);
  assert.deepEqual(parsed.decisions, []);
  assert.equal(parsed.tasks[0].ownerSpeakerId, null); assert.equal(parsed.tasks[0].dueText, null);
  assert.equal(parseMeetingSummary(JSON.stringify({ ...content, tasks: [{ ...content.tasks[0], dueText: '周五' }] }), lines).tasks[0].dueText, '周五');
});

test('successful summary persists separately, survives restart, and live names update without another model call', async t => {
  const f = await fixture(t);
  await f.summaries.generate(f.record.id);
  const state = await f.summaries.state(f.record.id);
  assert.equal(state.phase, 'idle'); assert.equal(state.summary?.content.overview.text, content.overview.text);
  assert.equal(state.stale, false); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0][0], { id: 'line-a', startMs: 1000, speakerId: 0, name: '小王', text: lines[0].text });
  const saved = JSON.parse(await readFile(join(f.directory, 'summary.json'), 'utf8'));
  assert.deepEqual(saved, state.summary);
  assert.ok(formatMeetingSummary(saved, f.record, f.source, {}).includes('小王 先完成测试'));
  f.record.speakerNames = { 0: '王工' };
  assert.ok(formatMeetingSummary(saved, f.record, f.source, {}).includes('王工 先完成测试'));
  const reloaded = await f.create().state(f.record.id);
  assert.equal(reloaded.stale, false); assert.equal(f.calls.length, 1);
  await assert.rejects(access(join(f.directory, 'summary-progress.json')));
  f.source[1].text = '改为下周一发布。';
  assert.equal((await f.summaries.state(f.record.id)).stale, true);
});

test('regeneration failure or cancellation preserves the last successful summary and transcript state', async t => {
  const f = await fixture(t); await f.summaries.generate(f.record.id);
  const first = await readFile(join(f.directory, 'summary.json'), 'utf8');
  f.respond(async () => { throw new Error('offline'); });
  await f.summaries.generate(f.record.id);
  assert.equal(await readFile(join(f.directory, 'summary.json'), 'utf8'), first);
  assert.match((await f.summaries.state(f.record.id)).error, /不可用/);
  let resolve!: (text: string) => void, ready!: () => void;
  const started = new Promise<void>(done => { ready = done; });
  f.respond(() => { ready(); return new Promise(done => { resolve = done; }); });
  const generation = f.summaries.generate(f.record.id); await started;
  const cancelled = f.summaries.cancel(f.record.id); resolve(JSON.stringify(content));
  await Promise.all([generation, cancelled]);
  assert.equal(await readFile(join(f.directory, 'summary.json'), 'utf8'), first);
  assert.match((await f.summaries.state(f.record.id)).error, /已取消/);
  assert.equal(f.record.status, 'ready');
});

test('changed transcripts and deleted meetings cannot receive a late summary', async t => {
  for (const change of ['changed', 'deleted']) {
    const f = await fixture(t); let resolve!: (text: string) => void, ready!: () => void;
    const started = new Promise<void>(done => { ready = done; });
    f.respond(() => { ready(); return new Promise(done => { resolve = done; }); });
    const generation = f.summaries.generate(f.record.id); await started;
    if (change === 'changed') f.source[0].text = '已更正原文。'; else f.remove();
    resolve(JSON.stringify(content)); await generation;
    await assert.rejects(access(join(f.directory, 'summary.json')));
  }
});

test('long meetings resume completed batches after failure and merge only original source references', async t => {
  const source = Array.from({ length: 3 }, (_, index) => ({ ...lines[0], id: `long-${index}`, text: '会议讨论。'.repeat(800) }));
  const f = await fixture(t, source);
  let count = 0;
  const makeSummary: ModelClient['request'] = async messages => {
    count++;
    if (count === 2) throw new Error('interrupted');
    const input = JSON.parse(messages[1].content);
    const ids = [...new Set(input.flatMap((item: any) => item.id ? [item.id] : item.sourceLineIds))] as string[];
    return JSON.stringify({ overview: { text: '汇总讨论。', sourceLineIds: ids }, decisions: [], tasks: [], openQuestions: [] });
  };
  f.respond(makeSummary); await f.summaries.generate(f.record.id);
  const cached = JSON.parse(await readFile(join(f.directory, 'summary-progress.json'), 'utf8'));
  assert.equal(Object.keys(cached.parts).length, 1);
  const callsBefore = f.calls.length;
  const resumed = f.create(); await resumed.generate(f.record.id);
  const state = await resumed.state(f.record.id);
  assert.equal(state.error, ''); assert.ok(state.summary);
  assert.equal(f.calls.length - callsBefore, 3);
  assert.ok(!f.calls[callsBefore].some((item: any) => item.id === 'long-0'));
  assert.ok(state.summary!.content.overview.sourceLineIds.every(id => source.some(line => line.id === id)));
});

test('transcript revision excludes display names and rejects premature summary generation', async t => {
  assert.equal(transcriptRevision(lines), transcriptRevision(structuredClone(lines)));
  const f = await fixture(t); f.record.status = 'transcribing';
  await f.summaries.generate(f.record.id);
  assert.equal(f.calls.length, 0); assert.match((await f.summaries.state(f.record.id)).error, /转写完成/);
});
