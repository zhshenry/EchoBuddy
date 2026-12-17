import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { AppUpdater } from 'electron-updater';
import { Dictation } from '../electron/dictation';
import { AppUpdates } from '../electron/updater';
import type { CaptureResult, WriteResult } from '../electron/windows-input';
import { Capture, stableDraftPrefix } from '../src/audio/capture';
import { Microphone } from '../src/audio/microphone';
import { joinDictation, repairDictationPunctuation } from '../shared/dictation-text';
import { isShortNoise } from '../shared/speech-audio';
import type { Hotword } from '../shared/hotwords';
import { RECOGNITION_LANGUAGES, type RecognitionLanguage } from '../shared/speech-contracts';

function setup(capture: (shortcut?: string) => Promise<CaptureResult> = async () => 'captured', transcript = '测试') {
  const writes: [string, boolean][] = [], clipboard: string[] = [], calls: string[] = [];
  const vocabularies: (readonly Hotword[])[] = [];
  const selections: (readonly RecognitionLanguage[] | undefined)[] = [];
  let answer: WriteResult | Promise<WriteResult> = 'written';
  const controller = new Dictation(
    {
      begin: id => { calls.push(id); },
      transcribe: async (_id, _audio, hotwords, languages) => { vocabularies.push(hotwords); selections.push(languages); return transcript; },
      end: id => { calls.push(id); },
    },
    { capture, clear() {}, async insert(text, original) { writes.push([text, original]); return answer; } },
    () => {}, text => clipboard.push(text),
  );
  return { controller, writes, clipboard, calls, vocabularies, selections, next: (result: WriteResult | Promise<WriteResult>) => { answer = result; } };
}

test('dictation keeps one hotword snapshot across draft and final recognition until the next session', async () => {
  const { controller, vocabularies } = setup();
  const words = [{ text: 'OnoSan', aliases: ['欧诺桑'] }];
  const audio = new Uint8Array();
  controller.toggle(undefined, 'streaming', words);
  const first = controller.snapshot().sessionId!;
  controller.recording(first);
  await controller.transcribe(first, audio);
  words[0].aliases.push('欧诺森');
  controller.toggle(undefined, 'streaming', words);
  await controller.transcribe(first, audio);
  await controller.complete(first, '测试');
  controller.toggle(undefined, 'sentence', words);
  const second = controller.snapshot().sessionId!;
  const text = await controller.transcribe(second, audio);
  await controller.complete(second, text);
  assert.deepEqual(vocabularies.map(vocabulary => vocabulary[0].aliases), [['欧诺桑'], ['欧诺桑'], ['欧诺桑', '欧诺森']]);
});

test('all five languages forward a standard spelling without aliases for both writing modes', async () => {
  for (const timing of ['sentence', 'streaming'] as const) {
    const { controller, vocabularies, selections } = setup();
    const languages = [...RECOGNITION_LANGUAGES];
    const words = [{ text: '高保真', aliases: [] }];
    controller.toggle(undefined, timing, words, undefined, languages);
    assert.equal(controller.snapshot().hotwordsActive, true);
    languages.splice(0, 2);
    const id = controller.snapshot().sessionId!;
    await controller.transcribe(id, new Uint8Array());
    assert.deepEqual(vocabularies, [words]);
    assert.deepEqual(selections, [RECOGNITION_LANGUAGES]);
    await controller.complete(id, '测试');
  }
});

test('selections without Mandarin or English still apply saved mistakes before sentence or streaming writes', async () => {
  for (const timing of ['sentence', 'streaming'] as const) {
    const { controller, vocabularies, writes } = setup(undefined, '最好有个高保珍。welink，we link，we linked。');
    const words = [{ text: '高保真', aliases: ['高保珍'] }, { text: 'WeLink', aliases: ['we link'] }];
    controller.toggle(undefined, timing, words, undefined, ['ja', 'ko', 'yue']);
    const id = controller.snapshot().sessionId!;
    assert.equal(controller.snapshot().hotwordsActive, true);
    words[0].aliases.length = 0;
    controller.recording(id);
    const text = await controller.transcribe(id, new Uint8Array());
    assert.equal(text, '最好有个高保真。welink，WeLink，we linked。');
    assert.deepEqual(vocabularies, [[]]);
    if (timing === 'streaming') await controller.writeProgress(id, text);
    await controller.complete(id, text);
    assert.deepEqual(writes, [[text, true]]);
  }
});

test('a standard spelling alone does not delay streaming when neither Mandarin nor English is selected', async () => {
  const { controller, vocabularies } = setup(undefined, '最好有个高保珍。');
  controller.toggle(undefined, 'streaming', [{ text: '高保真', aliases: [] }], undefined, ['ja', 'ko']);
  assert.equal(controller.snapshot().hotwordsActive, false);
  const id = controller.snapshot().sessionId!;
  const text = await controller.transcribe(id, new Uint8Array());
  assert.equal(text, '最好有个高保珍。');
  assert.deepEqual(vocabularies, [[]]);
  await controller.complete(id, text);
});

test('starting audio does not wait for either the original caret or the speech worker', async () => {
  let targetReady!: (result: CaptureResult) => void;
  let capturedShortcut: string | undefined;
  const { controller, writes, calls } = setup(shortcut => new Promise(resolve => {
    capturedShortcut = shortcut;
    targetReady = resolve;
  }));
  controller.toggle('Ctrl+D');
  assert.equal(capturedShortcut, 'Ctrl+D');
  const id = controller.snapshot().sessionId!;
  assert.equal(controller.snapshot().phase, 'preparing');
  assert.deepEqual(calls, [id]);
  controller.recording(id);
  assert.equal(controller.snapshot().phase, 'recording');
  controller.toggle();
  assert.equal(controller.snapshot().phase, 'finishing');
  const finishing = controller.complete(id, ' 开头已经录到。 ');
  await controller.complete(id, '重复完成通知');
  assert.deepEqual(writes, []);
  assert.equal(controller.blocksInstall(), true);
  targetReady('captured');
  await finishing;
  assert.deepEqual(writes, [['开头已经录到。', true]]);
  assert.deepEqual(calls, [id, id]);
  assert.equal(controller.blocksInstall(), false);
});

test('streaming with hotwords shows drafts and writes the corrected phrase after a pause', async t => {
  const drafts: string[] = [], progress: string[] = [];
  const capture = new Capture('session', {
    level() {}, words: (_lines, draft) => drafts.push(draft), ended() {}, progress: lines => progress.push(lines.join('')),
  }, false);
  const audio = capture as unknown as {
    accept(frame: Float32Array): void;
    recognize(frames: Float32Array[], length: number): Promise<string>;
  };
  t.mock.method(audio, 'recognize', async (_frames: Float32Array[], length: number) => length < 70_000
    ? '我们请卢志新来开会' : '我们请陆志鑫来开会。');
  const speech = new Float32Array(1024).fill(0.1);
  for (let i = 0; i < 62; i++) {
    audio.accept(speech);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(drafts.includes('我们请卢志新来开会'));
  assert.deepEqual(progress, []);
  for (let i = 0; i < 10; i++) audio.accept(new Float32Array(1024));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(progress, []);
  for (let i = 0; i < 5; i++) audio.accept(new Float32Array(1024));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(progress, ['我们请陆志鑫来开会。']);
});

test('long dictation waits for a quieter boundary after 14 s and keeps every sample exactly once', async t => {
  const capture = new Capture('long', { level() {}, words() {}, ended() {} });
  const audio = capture as unknown as { accept(frame: Float32Array): void; draftInFlight: boolean;
    recognize(frames: Float32Array[], length: number): Promise<string> };
  audio.draftInFlight = true;
  const sent: number[] = [];
  t.mock.method(audio, 'recognize', async (_frames: Float32Array[], length: number) => { sent.push(length); return '测试'; });
  const voice = new Float32Array(1024).fill(.1);
  for (let i = 0; i < 225; i++) audio.accept(voice);
  await Promise.resolve();
  assert.deepEqual(sent, []);
  for (let i = 0; i < 6; i++) audio.accept(new Float32Array(1024));
  await Promise.resolve();
  assert.deepEqual(sent, [231 * 1024]);
  for (let i = 0; i < 390; i++) audio.accept(voice);
  audio.accept(voice.slice(0, 127));
  await capture.stop();
  assert.equal(sent.length, 3);
  assert.equal(sent.reduce((sum, n) => sum + n, 0), 621 * 1024 + 127);
});

test('stop releases the device immediately but keeps the graph until worklet acknowledgement', async () => {
  const events: string[] = [];
  const mic = new Microphone(() => {}, () => {});
  const internals = mic as unknown as { flush: () => void };
  Object.assign(mic, {
    stream: { getTracks: () => [{ stop: () => events.push('stop') }] },
    source: { disconnect: () => events.push('source') },
    worklet: { port: { postMessage: (message: string) => events.push(message) }, disconnect: () => events.push('worklet') },
    context: { state: 'running', close: () => events.push('close') },
  });
  const stopping = mic.stop();
  assert.equal(mic.stop(), stopping);
  assert.deepEqual(events, ['stop', 'end']);
  internals.flush();
  await stopping;
  assert.deepEqual(events, ['stop', 'end', 'source', 'worklet', 'close']);
});

test('stop drains the final worklet frame before decoding and ignores late drafts', async t => {
  const capture = new Capture('stop', { level() {}, words() {}, ended() {} });
  const audio = capture as unknown as { accept(frame: Float32Array): void; microphone: { stop(): Promise<void> };
    recognize(frames: Float32Array[], length: number): Promise<string> };
  const last = new Float32Array(128).fill(.12);
  t.mock.method(audio.microphone, 'stop', async () => { await Promise.resolve(); audio.accept(last); });
  let finishDraft!: (text: string) => void;
  t.mock.method(audio, 'recognize', async (frames: Float32Array[]) => {
    if (frames.at(-1) !== last) return new Promise<string>(resolve => { finishDraft = resolve; });
    return '请确认最后一个字。';
  });
  for (let i = 0; i < 27; i++) audio.accept(new Float32Array(1024).fill(.1));
  assert.deepEqual(await capture.stop(), ['请确认最后一个字。']);
  finishDraft('请确认最后');
  await Promise.resolve();
  assert.deepEqual(capture.confirmed(), ['请确认最后一个字。']);
});

test('short dictation stops after two minutes of recording and finishes normally', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, writes } = setup();
  controller.toggle();
  const id = controller.snapshot().sessionId!;
  t.mock.timers.tick(120_000);
  assert.equal(controller.snapshot().phase, 'preparing');

  controller.recording(id);
  t.mock.timers.tick(119_999);
  assert.equal(controller.snapshot().phase, 'recording');
  t.mock.timers.tick(1);
  assert.equal(controller.snapshot().phase, 'finishing');

  await controller.complete(id, '到达听写时长上限。');
  assert.deepEqual(writes, [['到达听写时长上限。', true]]);
  assert.equal(controller.snapshot().phase, 'idle');
});

test('draft confirmation keeps a Chinese prefix and waits for whole words and numbers', () => {
  assert.equal(stableDraftPrefix('', '今天我们讨论录音'), '');
  assert.equal(stableDraftPrefix('今天', '今天我们'), '今天');
  assert.equal(stableDraftPrefix('今天我们讨论录音', '今天我们讨论设置'), '今天我们讨论');
  assert.equal(stableDraftPrefix('请把 OnoSan 发给', '请把 OnoSau 明天'), '请把');
  assert.equal(stableDraftPrefix('请用 EchoBuddy 写入', '请用 EchoBuddy 打开设置'), '请用 EchoBuddy');
  assert.equal(stableDraftPrefix('金额是 12,345.67 元', '金额是 12,345.68 元'), '金额是');
});

test('local punctuation uses both sides of a break without rewriting spoken words', () => {
  for (const [raw, expected] of [
    ['你就告诉我。分析结果就行。', '你就告诉我分析结果就行。'],
    ['我想知道。今天下午的会议几点开始？', '我想知道今天下午的会议几点开始？'],
    ['帮我检查一下，今天下午我开发的这些内容。', '帮我检查一下今天下午我开发的这些内容。'],
    ['假如我要发布新的版本大概需要多久，那你不要做任何代码改动。', '假如我要发布新的版本，大概需要多久？那你不要做任何代码改动。'],
    ['请告诉我。你先按计划做就好。', '请告诉我。你先按计划做就好。'],
    ['这个问题我们需要重新分析一下，我建议先做测试。', '这个问题我们需要重新分析一下。我建议先做测试。'],
    ['如果明天可以上线，我建议先做测试。', '如果明天可以上线，我建议先做测试。'],
    ['我不确定需要多久，你先走。', '我不确定需要多久，你先走。'],
    ['请告诉我。明天再讨论。', '请告诉我。明天再讨论。'],
    ['我想知道。请你先发给我。', '我想知道。请你先发给我。'],
    ['这次不要发布。对。', '这次不要发布。对。'],
    ['完成了吗？请告诉我！', '完成了吗？请告诉我！'],
    ['版本 v0.4.3，金额 12,345.60。', '版本 v0.4.3，金额 12,345.60。'],
  ]) {
    assert.equal(repairDictationPunctuation(raw), expected);
    assert.equal(expected.replace(/[？。，]/g, ''), raw.replace(/[？。，]/g, ''));
  }
  assert.equal(repairDictationPunctuation('你就告诉我。分析结果就行。', '你就告诉我。'), '你就告诉我。分析结果就行。');
  assert.equal(joinDictation(['Hello.', 'Next', 'step.', '好的。', '明天。']), 'Hello. Next step.好的。明天。');
});

test('short broadband bursts are rejected without discarding a quiet voiced syllable', () => {
  const clip = new Float32Array(8000);
  assert.equal(isShortNoise(clip), true);
  let seed = 47;
  for (let i = 1000; i < 2600; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    clip[i] = seed / 2 ** 32 - .5;
  }
  assert.equal(isShortNoise(clip), true);
  for (let i = 1000; i < 2600; i++) clip[i] = .005 * Math.sin(i * 2 * Math.PI * 240 / 16000);
  assert.equal(isShortNoise(clip), false);
});

test('continuous speech publishes two batches before a pause or stop', async t => {
  const progress: string[] = [];
  const capture = new Capture('session', {
    level() {}, words() {}, ended() {}, progress: lines => progress.push(lines.join('')),
  });
  const audio = capture as unknown as {
    accept(frame: Float32Array): void;
    recognize(frames: Float32Array[], length: number): Promise<string>;
  };
  const recognize = t.mock.method(audio, 'recognize', async (_frames: Float32Array[], length: number) =>
    length < 16000 ? '今天' : length < 32000 ? '今天我们' : '今天我们测试');
  const voiced = new Float32Array(1024).fill(0.1);
  async function speak(frames: number) {
    for (let i = 0; i < frames; i++) {
      audio.accept(voiced);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  await speak(22);
  assert.deepEqual(progress, ['今天']);
  await speak(11);
  assert.deepEqual(progress, ['今天', '今天我们']);
  assert.equal(recognize.mock.callCount(), 3);
  assert.deepEqual(capture.confirmed(), []);
});

test('streaming writes batches during recording and appends only the final remainder', async () => {
  const { controller, writes } = setup();
  controller.toggle(undefined, 'streaming');
  const id = controller.snapshot().sessionId!;
  controller.recording(id);
  await controller.writeProgress(id, '今天我们');
  await Promise.all([controller.writeProgress(id, '今天我们测试'), controller.writeProgress(id, '今天我们测试')]);
  assert.deepEqual(writes, [['今天我们', true], ['测试', true]]);

  controller.toggle();
  await controller.complete(id, '今天我们测试流式输入。');
  assert.deepEqual(writes, [['今天我们', true], ['测试', true], ['流式输入。', true]]);
  assert.equal(controller.snapshot().pending, '');
});

test('stopping waits for an in-flight streaming write before deciding the final suffix', async () => {
  const { controller, writes, next } = setup();
  let finished!: (result: WriteResult) => void;
  next(new Promise(resolve => { finished = resolve; }));
  controller.toggle(undefined, 'streaming');
  const id = controller.snapshot().sessionId!;
  controller.recording(id);
  const writing = controller.writeProgress(id, '确认的开头');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['确认的开头', true]]);

  controller.toggle();
  const completing = controller.complete(id, '确认的开头和结尾。');
  next('written');
  finished('written');
  await Promise.all([writing, completing]);
  assert.deepEqual(writes, [['确认的开头', true], ['和结尾。', true]]);
});

test('streaming stops writing after the caret moves and retains the unwritten suffix', async () => {
  const { controller, writes, next } = setup();
  controller.toggle(undefined, 'streaming');
  const id = controller.snapshot().sessionId!;
  controller.recording(id);
  await controller.writeProgress(id, '第一段。');
  next('moved');
  await controller.writeProgress(id, '第一段。第二段。');
  await controller.writeProgress(id, '第一段。第二段。第三段。');
  await controller.complete(id, '第一段。第二段。第三段。');

  assert.deepEqual(writes, [['第一段。', true], ['第二段。', true]]);
  assert.equal(controller.snapshot().pending, '第二段。第三段。');
});

test('an editor with a tracked focus and no readable caret receives one paste at stop', async () => {
  for (const timing of ['sentence', 'streaming'] as const) {
    const { controller, writes, next } = setup(async () => 'paste-on-stop');
    controller.toggle(undefined, timing);
    const id = controller.snapshot().sessionId!;
    controller.recording(id);
    await controller.writeProgress(id, '第一段。');
    assert.deepEqual(writes, []);
    next('paste-unconfirmed');
    await controller.complete(id, '第一段。第二段。');
    assert.deepEqual(writes, [['第一段。第二段。', true]]);
    assert.equal(controller.snapshot().pending, '第一段。第二段。');
    assert.match(controller.snapshot().message, /转写仍在剪贴板/);
  }
});

test('an inconsistent streaming final is retained in full for review', async () => {
  const { controller, writes } = setup();
  controller.toggle(undefined, 'streaming');
  const id = controller.snapshot().sessionId!;
  controller.recording(id);
  await controller.writeProgress(id, '发给小王');
  await controller.complete(id, '发给小黄确认。');
  assert.deepEqual(writes, [['发给小王', true]]);
  assert.equal(controller.snapshot().pending, '发给小黄确认。');
});

test('an uncertain streaming write keeps the full transcript and pauses further insertion', async () => {
  for (const result of ['partial', 'paste-unconfirmed'] as const) {
    const { controller, writes, next } = setup();
    controller.toggle(undefined, 'streaming');
    const id = controller.snapshot().sessionId!;
    controller.recording(id);
    await controller.writeProgress(id, '一段。');
    next(result);
    await controller.writeProgress(id, '一段。二段。');
    await controller.complete(id, '一段。二段。三段。');
    assert.deepEqual(writes, [['一段。', true], ['二段。', true]]);
    assert.equal(controller.snapshot().pending, '一段。二段。三段。');
    assert.match(controller.snapshot().message, /可能已写入部分内容/);
  }
});

for (const timing of ['sentence', 'streaming'] as const) {
  test(`${timing} dictation without a writable caret explains how to insert the retained text`, async () => {
    const { controller, writes } = setup(async () => 'unavailable');
    controller.toggle(undefined, timing);
    const id = controller.snapshot().sessionId!;
    controller.recording(id);
    await controller.writeProgress(id, '保留转写。');
    await controller.complete(id, '保留转写。');
    assert.deepEqual(writes, []);
    assert.equal(controller.snapshot().pending, '保留转写。');
    assert.match(controller.snapshot().message, /开录时未确认可写入的位置.*写入当前光标/);
    await controller.insertPending();
    assert.deepEqual(writes, [['保留转写。', false]]);
    assert.equal(controller.snapshot().pending, '');
  });
}

test('an unavailable write after capture does not report a moved caret', async () => {
  const { controller, writes, next } = setup();
  controller.toggle();
  next('unavailable');
  await controller.complete(controller.snapshot().sessionId!, '留在气泡。');
  assert.equal(controller.snapshot().pending, '留在气泡。');
  assert.doesNotMatch(controller.snapshot().message, /光标已移动/);
  assert.match(controller.snapshot().message, /写入当前光标/);
  assert.deepEqual(writes, [['留在气泡。', true]]);
});

test('moved target leaves a recoverable transcript and blocks update installation', async () => {
  const { controller, writes, clipboard, next } = setup();
  controller.toggle();
  const id = controller.snapshot().sessionId!;
  next('moved');
  await controller.complete(id, '保留这句话。');
  assert.equal(controller.snapshot().pending, '保留这句话。');
  assert.match(controller.snapshot().message, /原光标已移动/);
  assert.equal(controller.blocksInstall(), true);
  await controller.insertPending();
  assert.deepEqual(writes, [['保留这句话。', true], ['保留这句话。', false]]);
  assert.equal(controller.snapshot().pending, '保留这句话。');
  controller.copyPending();
  assert.deepEqual(clipboard, ['保留这句话。']);
  assert.equal(controller.blocksInstall(), false);
});

test('the recovery button sends one write and retains unconfirmed text', async () => {
  const { controller, writes, next } = setup(async () => 'unavailable');
  controller.toggle();
  await controller.complete(controller.snapshot().sessionId!, '保留转写。');
  assert.deepEqual(writes, []);

  let finish!: (result: WriteResult) => void;
  next(new Promise(resolve => { finish = resolve; }));
  const pending = controller.insertPending();
  await controller.insertPending();
  assert.deepEqual(writes, [['保留转写。', false]]);
  const writing = controller.snapshot();
  controller.clearTranscript();
  assert.equal(controller.snapshot(), writing);
  finish('partial');
  await pending;
  assert.equal(controller.snapshot().pending, '保留转写。');
  assert.match(controller.snapshot().message, /核对输入框，转写已保留/);
});

test('an unconfirmed clipboard paste tells the user where the transcript is', async () => {
  const { controller, writes, next } = setup(async () => 'unavailable');
  controller.toggle();
  await controller.complete(controller.snapshot().sessionId!, '本次转写。');
  next('paste-unconfirmed');
  await controller.insertPending();
  assert.deepEqual(writes, [['本次转写。', false]]);
  assert.equal(controller.snapshot().pending, '本次转写。');
  assert.match(controller.snapshot().message, /转写仍在剪贴板/);
});

test('clearing a stopped transcript drops its pending text and signals the preview to reset', async () => {
  const { controller, writes, clipboard } = setup(async () => 'unavailable');
  controller.toggle();
  const capturing = controller.snapshot();
  controller.clearTranscript();
  assert.equal(controller.snapshot(), capturing);
  await controller.complete(capturing.sessionId!, '本次转写。');
  const finished = controller.snapshot();
  assert.equal(finished.pending, '本次转写。');

  controller.clearTranscript();
  assert.deepEqual(controller.snapshot(), { ...finished, pending: '', message: '', clearRevision: finished.clearRevision + 1 });
  await controller.insertPending();
  controller.copyPending();
  assert.deepEqual(writes, []);
  assert.deepEqual(clipboard, []);
  assert.equal(controller.blocksInstall(), false);
});

test('starting another recording discards the previous pending transcript', async () => {
  const { controller, writes, next } = setup();
  controller.toggle();
  const previous = controller.snapshot().sessionId!;
  next('moved');
  await controller.complete(previous, '上一次的转写。');
  assert.equal(controller.snapshot().pending, '上一次的转写。');

  controller.toggle();
  const { sessionId, phase, pending, message } = controller.snapshot();
  assert.equal(phase, 'preparing');
  assert.ok(sessionId && sessionId !== previous);
  assert.equal(pending, '');
  assert.equal(message, '');
  await controller.complete(previous, '迟到的旧转写。');
  assert.equal(controller.snapshot().sessionId, sessionId);

  next('written');
  await controller.complete(sessionId, '新录音的转写。');
  assert.deepEqual(writes, [['上一次的转写。', true], ['新录音的转写。', true]]);
  assert.equal(controller.snapshot().pending, '');
});

test('empty and failed recordings never write into another app', async () => {
  const { controller, writes } = setup();
  controller.toggle();
  await controller.complete(controller.snapshot().sessionId!, '');
  controller.toggle();
  const id = controller.snapshot().sessionId!;
  await controller.complete(id, '已辨认的前半句', '后半句识别失败');
  assert.deepEqual(writes, []);
  assert.equal(controller.snapshot().pending, '已辨认的前半句');
  await assert.rejects(controller.transcribe(id, new Uint8Array()));
});

test('scheduled download cannot restart a busy session or restart twice', async () => {
  const driver = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true,
    checkForUpdates: async () => {
      driver.emit('update-available', { version: '0.1.1' });
      driver.emit('download-progress', { percent: 55.7 });
      return {};
    },
    quitAndInstall: () => { installs++; },
  });
  let installs = 0, busy = true;
  const updater = new AppUpdates('0.1.0', driver as unknown as AppUpdater, () => {}, () => busy);
  await updater.check();
  assert.equal(updater.snapshot().progress, 55);
  assert.equal(driver.autoDownload, true);
  assert.equal(driver.autoInstallOnAppQuit, false);
  driver.emit('update-downloaded', { version: '0.1.1' });
  assert.equal(updater.install(), false);
  busy = false;
  assert.equal(updater.install(), true);
  assert.equal(updater.install(), false);
  assert.equal(installs, 1);
});
