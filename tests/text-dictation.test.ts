import assert from 'node:assert/strict';
import test from 'node:test';
import { Dictation } from '../electron/dictation';
import type { DictationProcessor } from '../electron/text-service';
import type { WriteResult } from '../electron/windows-input';

function setup() {
  const writes: [string, boolean][] = [], copied: string[] = [];
  let result: WriteResult = 'written';
  const controller = new Dictation({ begin() {}, end() {}, transcribe: async () => '' },
    { capture: async () => 'captured', clear() {}, insert: async (text, original) => { writes.push([text, original]); return result; } }, () => {}, text => copied.push(text));
  function begin(processor?: DictationProcessor, streaming = false) {
    controller.toggle(undefined, streaming ? 'streaming' : 'sentence', [], processor);
    const id = controller.snapshot().sessionId!;
    controller.recording(id); controller.toggle();
    return id;
  }
  return { controller, writes, copied, begin, answer: (value: WriteResult) => { result = value; } };
}
const failure: DictationProcessor['run'] = async () => { throw new Error('offline'); };

test('processed text is written once through the captured target, while original viewing and copying do not repeat insertion', async () => {
  const f = setup();
  const id = f.begin({ mode: 'tidy', run: async () => '周一发布。' });
  await f.controller.complete(id, '嗯，周一发布。');
  await f.controller.complete(id, 'late completion');
  f.controller.copyResult(true); f.controller.copyResult(false);
  await f.controller.useOriginal();
  assert.deepEqual(f.writes, [['周一发布。', true]]);
  assert.deepEqual(f.copied, ['嗯，周一发布。', '周一发布。']);
  assert.equal(f.controller.snapshot().textResult?.written, true);
});

test('tidy failure falls back to original, while translation failure never auto-inserts the wrong language', async () => {
  const tidy = setup(); await tidy.controller.complete(tidy.begin({ mode: 'tidy', run: failure }), '先不要上线。');
  assert.deepEqual(tidy.writes, [['先不要上线。', true]]);
  assert.equal(tidy.controller.snapshot().textResult?.usedOriginal, true);
  const translated = setup(); await translated.controller.complete(translated.begin({ mode: 'translate', run: failure }), '你好。');
  assert.deepEqual(translated.writes, []);
  assert.equal(translated.controller.snapshot().pending, '你好。');
  await translated.controller.useOriginal(); await translated.controller.useOriginal();
  assert.deepEqual(translated.writes, [['你好。', false]]);
});

test('cancelling ignores a late successful model reply and explicit tidy fallback inserts only original', async () => {
  for (const useOriginal of [false, true]) {
    const f = setup(); let resolve!: (text: string) => void;
    const id = f.begin({ mode: 'tidy', run: () => new Promise(done => { resolve = done; }) });
    const completion = f.controller.complete(id, '原文。');
    assert.equal(f.controller.snapshot().textResult?.status, 'processing');
    f.controller.cancelProcessing(useOriginal); resolve('迟到的结果。'); await completion;
    assert.deepEqual(f.writes, useOriginal ? [['原文。', true]] : []);
    assert.equal(f.controller.snapshot().textResult?.status, 'cancelled');
  }
});

test('a changed caret retains the processed result and a retry needs explicit current-caret insertion', async () => {
  const f = setup(); f.answer('moved');
  await f.controller.complete(f.begin({ mode: 'translate', run: async () => 'Hello.' }), '你好。');
  assert.equal(f.controller.snapshot().pending, 'Hello.');
  assert.equal(f.controller.snapshot().textResult?.written, false);
  f.answer('written');
  await f.controller.retryProcessing({ mode: 'translate', run: async () => 'Good morning.' });
  assert.equal(f.writes.length, 1);
  assert.equal(f.controller.snapshot().pending, 'Good morning.');
  await f.controller.insertPending(); await f.controller.insertPending();
  assert.deepEqual(f.writes, [['Hello.', true], ['Good morning.', false]]);
});

test('unconfirmed paste cannot trigger an automatic retry and streaming never runs the text model', async () => {
  const f = setup(); f.answer('paste-unconfirmed');
  await f.controller.complete(f.begin({ mode: 'translate', run: async () => 'Hello.' }), '你好。');
  let requests = 0;
  await f.controller.retryProcessing({ mode: 'translate', run: async () => { requests++; return 'again'; } });
  assert.equal(requests, 0); assert.equal(f.controller.snapshot().textResult?.uncertain, true);
  const streamed = setup();
  await streamed.controller.complete(streamed.begin({ mode: 'tidy', run: async () => { requests++; return 'unused'; } }, true), '本机原文。');
  assert.equal(requests, 0); assert.deepEqual(streamed.writes, [['本机原文。', true]]);
  assert.equal(streamed.controller.snapshot().textResult, undefined);
});

test('translation retry remains cancellable and a cancelled late reply does not replace retained original', async () => {
  const f = setup(); await f.controller.complete(f.begin({ mode: 'translate', run: failure }), '原文。');
  let resolve!: (text: string) => void;
  const retry = f.controller.retryProcessing({ mode: 'translate', run: () => new Promise(done => { resolve = done; }) });
  f.controller.cancelProcessing(); resolve('late'); await retry;
  assert.equal(f.controller.snapshot().pending, '原文。');
  assert.equal(f.controller.snapshot().phase, 'idle'); assert.deepEqual(f.writes, []);
});
