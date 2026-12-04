import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { WordLearning } from '../electron/word-learning';
import { correctionCandidate, originalCorrection, validCorrection } from '../electron/word-candidates';
import { Dictation } from '../electron/dictation';
import type { Hotword } from '../shared/hotwords';
import type { LearningTranscript, ObservedText } from '../shared/word-learning';

function fixture(t: TestContext, existing: Hotword[] = []) {
  const directory = mkdtempSync(join(tmpdir(), 'echobuddy-learning-')), path = join(directory, 'word-learning.json');
  let words = structuredClone(existing), failure = false, observed: ObservedText = { status: 'stopped' }, stops = 0;
  const input = { observe: async () => observed, stopObservation: async () => { stops++; } };
  const save = (next: Hotword[]) => failure ? { error: '无法保存热词，请重试。' } : (words = next, { hotwords: words });
  const create = () => new WordLearning(path, input, () => words, save, () => {});
  const learning = create();
  t.after(() => { learning.stop(false); rmSync(directory, { recursive: true, force: true }); });
  return { learning, path, directory, input, create, words: () => words, edit: (value: ObservedText) => { observed = value; }, fail: (value: boolean) => { failure = value; }, stops: () => stops };
}
async function settle(t: TestContext, count = 3) { for (let index = 0; index < count; index++) { t.mock.timers.tick(500); await new Promise<void>(resolve => setImmediate(resolve)); } }
const source = { id: 'one', original: '我们请娄雨晨来开会。', observable: true };
const pair = { wrong: '娄雨晨', text: '楼宇晨' };

test('automatic candidates retain full Chinese names and Latin brand spellings', () => {
  for (const [before, after, expected] of [
    ['我们请娄雨晨来开会。', '我们请楼宇晨来开会。', pair],
    ['请王小明提交。', '请王晓明提交。', { wrong: '王小明', text: '王晓明' }],
    ['请欧阳霖参加。', '请欧阳琳参加。', { wrong: '欧阳霖', text: '欧阳琳' }],
    ['使用 we link 开会。', '使用 WeLink 开会。', { wrong: 'we link', text: 'WeLink' }],
  ] as const) assert.deepEqual(correctionCandidate(before, after), expected);
  assert.deepEqual(originalCorrection(source.original, { wrong: '楼雨晨', text: '楼宇晨' }), pair);
});

test('dates, amounts, punctuation, appends and ordinary rewriting cannot become automatic vocabulary', () => {
  for (const [before, after] of [
    ['下周一发布。', '下周二发布。'], ['预算12万元。', '预算13万元。'], ['金额伍佰元', '金额五百元'],
    ['他说很好。', '他说不错。'], ['今天去开会。', '今天先回家。'], ['hello there', 'hello here'], ['hello world', 'Hello world'],
    ['测试。', '测试！'], ['张三', '张三，准备开会'], ['准备开会', '准备'], ['Alpha\nBeta', 'Alpha Beta'],
  ]) assert.equal(correctionCandidate(before, after), null, before + ' -> ' + after);
  assert.equal(validCorrection({ wrong: 'Monday', text: 'Tuesday' }), null);
  assert.equal(validCorrection({ wrong: '2万元', text: '3万元' }), null);
  assert.deepEqual(validCorrection({ wrong: '分步式', text: '分布式' }), { wrong: '分步式', text: '分布式' });
});

test('manual correction is bound to this transcript, saves only a word pair, and supports undo after restart', t => {
  const f = fixture(t); f.learning.capture({ ...source, observable: false });
  f.learning.open('娄雨晨');
  assert.equal(f.learning.snapshot().source?.selected, '娄雨晨');
  assert.ok('error' in f.learning.remember('stale', pair));
  assert.ok('error' in f.learning.remember('one', { wrong: '其他名字', text: '楼宇晨' }));
  assert.ok('hotwords' in f.learning.remember('one', pair));
  assert.deepEqual(f.words(), [{ text: '楼宇晨', aliases: ['娄雨晨'] }]);
  assert.equal(f.learning.snapshot().editing, false);
  assert.ok(!readFileSync(f.path, 'utf8').includes(source.original));
  const reloaded = f.create(); const receipt = reloaded.snapshot().lastAdded!;
  assert.ok('hotwords' in reloaded.undo(receipt.id)); assert.deepEqual(f.words(), []);
});

test('learning merges existing aliases and refuses conflicts or overwriting later edits on undo', t => {
  const f = fixture(t, [{ text: '楼宇晨', aliases: ['娄宇晨'] }]); f.learning.capture({ ...source, observable: false });
  assert.ok('hotwords' in f.learning.remember(source.id, pair));
  assert.deepEqual(f.words()[0].aliases, ['娄宇晨', '娄雨晨']);
  const receipt = f.learning.snapshot().lastAdded!;
  f.words()[0].aliases.push('后来的编辑');
  assert.ok('error' in f.learning.undo(receipt.id));
  assert.ok(f.words()[0].aliases.includes('后来的编辑'));
  const conflict = fixture(t, [{ text: '其他人', aliases: ['娄雨晨'] }]); conflict.learning.capture({ ...source, observable: false });
  assert.ok('error' in conflict.learning.remember(source.id, pair));
  assert.equal(conflict.words().length, 1);
});

test('failed vocabulary persistence leaves the proposal and original library available', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.edit({ status: 'active', text: '我们请楼宇晨来开会。' }); f.learning.capture(source); await settle(t);
  const candidate = f.learning.snapshot().candidates[0]; assert.ok(candidate);
  f.fail(true); assert.ok('error' in f.learning.accept(candidate.id));
  assert.deepEqual(f.words(), []); assert.equal(f.learning.snapshot().candidates.length, 1);
  f.fail(false); assert.ok('hotwords' in f.learning.accept(candidate.id));
  assert.equal(f.learning.snapshot().candidates.length, 0); assert.equal(f.words()[0].text, '楼宇晨');
});

test('automatic edits must settle, ignored pairs persist, and candidates never auto-enter vocabulary', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.learning.capture(source); f.edit({ status: 'active', text: '我们请楼宇晨来开会。' });
  await settle(t, 2); assert.equal(f.learning.snapshot().candidates.length, 0);
  await settle(t, 1); assert.equal(f.learning.snapshot().candidates.length, 1); assert.deepEqual(f.words(), []);
  const id = f.learning.snapshot().candidates[0].id; f.learning.ignore(id);
  assert.equal(f.learning.snapshot().candidates.length, 0);
  f.learning.capture({ ...source, id: 'two' }); await settle(t);
  assert.equal(f.learning.snapshot().candidates.length, 0);
  const loaded = f.create(); loaded.capture({ ...source, id: 'three' }); await settle(t); loaded.stop(false);
  assert.equal(loaded.snapshot().candidates.length, 0);
});

test('restoring the original removes this observation proposal and leaving the field stops watching', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.learning.capture(source); f.edit({ status: 'active', text: '我们请楼宇晨来开会。' }); await settle(t);
  assert.equal(f.learning.snapshot().candidates.length, 1);
  f.edit({ status: 'active', text: source.original }); await settle(t);
  assert.equal(f.learning.snapshot().candidates.length, 0);
  f.edit({ status: 'stopped' }); await settle(t, 1);
  assert.equal(f.learning.snapshot().watching, false); assert.equal(f.learning.snapshot().source?.id, source.id);
});

test('a late native observation cannot create proposals after clear or a new dictation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); let resolve!: (value: ObservedText) => void;
  f.input.observe = () => new Promise(done => { resolve = done; });
  f.learning.capture(source); await settle(t, 1); f.learning.capture();
  resolve({ status: 'active', text: '我们请楼宇晨来开会。' }); await new Promise<void>(done => setImmediate(done));
  assert.equal(f.learning.snapshot().candidates.length, 0); assert.equal(f.learning.snapshot().source, null);
  assert.equal(existsSync(f.path), false);
});

test('observation expires and undoing one correction does not leave a stale proposal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const f = fixture(t), original = '请娄雨晨使用 we link 开会。';
  f.learning.capture({ id: 'two-terms', original, observable: true });
  f.edit({ status: 'active', text: '请楼宇晨使用 we link 开会。' }); await settle(t);
  f.edit({ status: 'active', text: '请楼宇晨使用 WeLink 开会。' }); await settle(t);
  assert.equal(f.learning.snapshot().candidates.length, 2);
  f.edit({ status: 'active', text: '请娄雨晨使用 WeLink 开会。' }); await settle(t);
  assert.deepEqual(f.learning.snapshot().candidates.map(item => item.text), ['WeLink']);
  t.mock.timers.tick(90001); await new Promise<void>(done => setImmediate(done));
  assert.equal(f.learning.snapshot().watching, false);
});

test('partial progress is reconciled against an already saved word and corrupt files are preserved', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.learning.capture(source); f.edit({ status: 'active', text: '我们请楼宇晨来开会。' }); await settle(t);
  const id = f.learning.snapshot().candidates[0].id;
  mkdirSync(f.path + '.tmp'); assert.ok('hotwords' in f.learning.accept(id));
  assert.equal(f.create().snapshot().candidates.length, 0); assert.equal(f.words().length, 1);
  const broken = fixture(t); writeFileSync(broken.path, 'corrupt'); const loaded = broken.create();
  loaded.capture({ ...source, observable: false }); assert.ok('error' in loaded.remember(source.id, pair));
  assert.equal(readFileSync(broken.path, 'utf8'), 'corrupt');
});

test('dictation offers automatic observation only for confirmed original sentence writes and invalidates on clear', async () => {
  for (const kind of ['original', 'unconfirmed', 'streaming', 'processed']) {
    const offered: (LearningTranscript | undefined)[] = [];
    const controller = new Dictation({ begin() {}, end() {}, transcribe: async () => '' },
      { capture: async () => 'captured', clear() {}, insert: async () => kind === 'unconfirmed' ? 'paste-unconfirmed' : 'written' },
      () => {}, () => {}, value => offered.push(value));
    controller.toggle(undefined, kind === 'streaming' ? 'streaming' : 'sentence', [], kind === 'processed' ? { mode: 'tidy', run: async () => source.original } : undefined);
    const id = controller.snapshot().sessionId!;
    await controller.complete(id, source.original);
    assert.equal(offered.at(-1)?.observable, kind === 'original');
    assert.equal(offered.at(-1)?.original, source.original);
    controller.clearTranscript(); assert.equal(offered.at(-1), undefined);
  }
});
