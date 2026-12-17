import { randomUUID } from 'node:crypto';
import { SHORT_DICTATION_MAX_SECONDS, type DictationState, type WriteTiming } from '../shared/desktop';
import { RECOGNITION_LANGUAGES, type RecognitionLanguage } from '../shared/speech-contracts';
import { supportsHotwords, type Hotword } from '../shared/hotwords';
import { spellingCorrection } from './speech/hotwords';
import type { SpeechEngine } from './speech/engine';
import type { CaptureResult, WindowsInput, WriteResult } from './windows-input';
import { recordFeedbackEvent } from './feedback-service';
import type { TextResult } from '../shared/text-processing';
import { textServiceMessage, type DictationProcessor } from './text-service';
import type { LearningTranscript } from '../shared/word-learning';

type Streaming = { written: string; writes: Promise<void>; failure?: Exclude<WriteResult, 'written'> };
type Session = { id: string; target: Promise<CaptureResult>; completing: boolean; hotwords: readonly Hotword[]; stopTimer?: NodeJS.Timeout; stream?: Streaming;
  languages: readonly RecognitionLanguage[]; correctAliases?: (text: string) => string; processor?: DictationProcessor; abort?: AbortController; useOriginal?: boolean };

export class Dictation {
  private state: DictationState = { phase: 'idle', sessionId: null, recordingStartedAt: null, hotwordsActive: false, pending: '', message: '', reveal: 0, clearRevision: 0 };
  private session?: Session;
  private writing = false;
  private retryAbort?: AbortController;

  constructor(
    private readonly engine: Pick<SpeechEngine, 'begin' | 'transcribe' | 'end'>,
    private readonly input: Pick<WindowsInput, 'capture' | 'insert' | 'clear'>,
    private readonly publish: (state: DictationState) => void,
    private readonly writeClipboard: (text: string) => void,
    private readonly recognized?: (value?: LearningTranscript) => void,
  ) {}

  snapshot(): DictationState { return this.state; }
  blocksInstall(): boolean { return this.state.phase !== 'idle' || this.writing || !!this.state.pending; }

  toggle(shortcut?: string, timing: WriteTiming = 'sentence', hotwords: readonly Hotword[] = [], processor?: DictationProcessor,
    languages: readonly RecognitionLanguage[] = RECOGNITION_LANGUAGES): void {
    if (this.state.phase === 'finishing' || this.writing) return;
    if (this.session) {
      clearTimeout(this.session.stopTimer);
      recordFeedbackEvent({ stage: 'dictation:stop', status: 'requested', operationId: this.session.id });
      this.set({ phase: 'finishing' });
      return;
    }
    const id = randomUUID();
    const streaming = timing === 'streaming';
    const enabled = supportsHotwords(languages);
    const vocabulary = enabled ? structuredClone(hotwords) : [];
    const correctAliases = !enabled && hotwords.some(word => word.aliases.length)
      ? spellingCorrection(hotwords, 'aliases') : undefined;
    this.recognized?.();
    recordFeedbackEvent({ stage: 'dictation:start', status: timing, operationId: id });
    this.session = {
      id, target: this.input.capture(shortcut, streaming).catch(() => 'unavailable' as const), completing: false,
      hotwords: vocabulary, languages: [...languages], correctAliases,
      stream: streaming ? { written: '', writes: Promise.resolve() } : undefined,
      processor: streaming ? undefined : processor,
    };
    this.engine.begin(id);
    this.set({ sessionId: id, phase: 'preparing', hotwordsActive: vocabulary.length > 0 || !!correctAliases, pending: '', message: '', textResult: undefined });
  }

  recording(id: string): void {
    const session = this.session;
    if (!session || session.id !== id || this.state.phase !== 'preparing') return;
    session.stopTimer = setTimeout(() => {
      if (this.session === session) this.toggle();
    }, SHORT_DICTATION_MAX_SECONDS * 1000);
    session.stopTimer.unref();
    this.set({ phase: 'recording', recordingStartedAt: Date.now() });
  }

  async transcribe(id: string, audio: Uint8Array): Promise<string> {
    if (id !== this.session?.id || this.session.completing) throw new Error('本次听写已结束。');
    const { hotwords, languages, correctAliases } = this.session;
    const text = await this.engine.transcribe(id, audio, hotwords, languages);
    return correctAliases ? correctAliases(text) : text;
  }

  writeProgress(id: string, text: string): Promise<void> | undefined {
    const session = this.session;
    const stream = session?.stream;
    if (session?.id !== id || !stream || this.state.phase !== 'recording') return;
    stream.writes = stream.writes.then(async () => {
      if (this.state.phase !== 'recording' || stream.failure || !text.startsWith(stream.written)) return;
      const remainder = text.slice(stream.written.length);
      if (!remainder) return;
      const target = await session.target;
      if (this.state.phase !== 'recording' || target === 'paste-on-stop') return;
      try {
        const result = target === 'captured' ? await this.input.insert(remainder, true) : 'moved';
        if (result === 'written') stream.written = text;
        else stream.failure = result;
      } catch { stream.failure = 'unavailable'; }
    });
    return stream.writes;
  }

  async complete(id: string, transcript: string, error = ''): Promise<void> {
    const session = this.session;
    if (!session || session.id !== id || session.completing) return;
    clearTimeout(session.stopTimer);
    session.completing = true;
    this.set({ phase: 'finishing' });
    const original = transcript.trim();
    let text = original;
    let textResult: TextResult | undefined;
    let retainOnly = false;
    let pending = '', message = error;
    try {
      if (session.processor && original && !error) {
        const { mode } = session.processor;
        session.abort = new AbortController();
        textResult = { mode, status: 'processing', original, text: '', usedOriginal: false, written: false, uncertain: false };
        this.set({ textResult });
        try {
          text = await session.processor.run(original, session.abort.signal);
          session.abort.signal.throwIfAborted();
          textResult = { ...textResult, status: 'done', text };
        } catch (failure) {
          const aborted = session.abort.signal.aborted;
          retainOnly = !session.useOriginal && (mode === 'translate' || aborted);
          text = original;
          textResult = { ...textResult, status: aborted ? 'cancelled' : 'failed', text: retainOnly ? '' : original, usedOriginal: !retainOnly };
          message = session.useOriginal ? '已改用识别原文。' : aborted ? '已取消文字处理，原文已保留。'
            : textServiceMessage(failure) + (retainOnly ? '原文已保留。' : '本次使用原文。');
        }
      }
      const stream = session.stream;
      if (stream) await stream.writes;
      const written = stream?.written ?? '';
      const aligned = text.startsWith(written);
      const remainder = aligned ? text.slice(written.length) : text;
      if (retainOnly) pending = original;
      else if (stream?.failure === 'partial' || stream?.failure === 'paste-unconfirmed') {
        pending = text;
        message = this.writeMessage('partial', true);
      } else if (error) pending = remainder;
      else if (!text) message = '这次没有识别到语音。';
      else if (!aligned) {
        pending = text;
        message = '定稿有改动，请核对已写入的文字。';
      } else if (remainder) {
        const captured = await session.target;
        const result = stream?.failure ?? (captured === 'unavailable'
          ? 'moved' : await this.input.insert(remainder, true));
        if (result !== 'written') {
          pending = result === 'partial' ? text : remainder;
          message = (message ? message + ' ' : '') + (captured === 'unavailable'
            ? '开录时未确认可写入的位置。点进文字后，再点「写入当前光标」。' : this.writeMessage(result, true));
          if (textResult) textResult.uncertain = result === 'partial' || result === 'paste-unconfirmed';
        }
      }
    } catch {
      pending = text;
      if (textResult) textResult.uncertain = true;
      message = '无法写入原光标，转写已保留。';
    } finally {
      recordFeedbackEvent({ stage: 'dictation:complete', status: error ? 'failed' : pending ? 'retained' : text ? 'completed' : 'empty',
        ...(error ? { errorCode: 'DICTATION_FAILED' } : {}), operationId: id });
      this.engine.end(id);
      this.input.clear();
      this.session = undefined;
      if (textResult) textResult.written = !pending && !!text;
      this.recognized?.(original ? { id, original, observable: !session.stream && !session.processor && !error && !pending && text === original } : undefined);
      this.set({ phase: 'idle', sessionId: null, recordingStartedAt: null, hotwordsActive: false, pending, message, textResult, reveal: this.state.reveal + Number(!!pending || !!textResult) });
    }
  }

  async insertPending(): Promise<void> {
    const text = this.state.pending;
    if (this.session || this.writing || !text) return;
    this.writing = true;
    try {
      const result = await this.input.insert(text, false);
      if (result === 'written') this.set({ pending: '', message: '', ...(this.state.textResult ? { textResult: { ...this.state.textResult, written: true, uncertain: false } } : {}) });
      else this.set({ message: this.writeMessage(result, false) });
    } catch { this.set({ message: '无法写入，请复制这段文字。' }); }
    finally { this.writing = false; }
  }

  copyPending(): void {
    if (this.writing || !this.state.pending) return;
    try {
      this.writeClipboard(this.state.pending);
      this.set({ pending: '', message: '已复制本次转写。' });
    } catch { this.set({ message: '复制未完成，请重试。' }); }
  }

  clearTranscript(): void {
    if (this.session || this.writing) return;
    this.recognized?.();
    this.set({ pending: '', message: '', textResult: undefined, clearRevision: this.state.clearRevision + 1 });
  }

  cancelProcessing(useOriginal = false): void {
    if (this.session?.abort) { this.session.useOriginal = useOriginal; this.session.abort.abort(); }
    this.retryAbort?.abort();
  }

  async useOriginal(): Promise<void> {
    if (this.session?.abort) { this.cancelProcessing(true); return; }
    const result = this.state.textResult;
    if (!result || this.session || this.writing || result.written) return;
    this.set({ pending: result.original, textResult: { ...result, text: result.original, usedOriginal: true, uncertain: false } });
    await this.insertPending();
  }

  copyResult(original: boolean): void {
    const result = this.state.textResult;
    if (!result || this.writing) return;
    try { this.writeClipboard(original ? result.original : result.text || result.original); this.showMessage('已复制文字。'); }
    catch { this.showMessage('复制未完成，请重试。'); }
  }

  async retryProcessing(processor: DictationProcessor): Promise<void> {
    const result = this.state.textResult;
    if (!result || result.written || result.uncertain || this.session || this.writing) return;
    const abort = new AbortController();
    this.retryAbort = abort;
    this.writing = true;
    this.set({ phase: 'finishing', textResult: { ...result, status: 'processing' }, message: '' });
    try {
      const text = await processor.run(result.original, abort.signal);
      abort.signal.throwIfAborted();
      // The old capture ticket has ended. A retry keeps its result for explicit insertion.
      this.set({ pending: text, textResult: { ...result, status: 'done', text, usedOriginal: false }, message: '处理完成，请将光标放到输入位置后写入。' });
    } catch (failure) {
      this.set({ pending: result.original, textResult: { ...result, status: abort.signal.aborted ? 'cancelled' : 'failed', text: '' },
        message: abort.signal.aborted ? '已取消，原文已保留。' : textServiceMessage(failure) + '原文已保留。' });
    } finally {
      this.writing = false; this.retryAbort = undefined;
      this.set({ phase: 'idle', reveal: this.state.reveal + 1 });
    }
  }

  showMessage(message: string): void { this.set({ message }); }

  private set(changes: Partial<DictationState>): void {
    this.state = { ...this.state, ...changes };
    this.publish(this.state);
  }

  private writeMessage(result: WriteResult, original: boolean): string {
    if (result === 'unavailable' && original) return '自动写入未完成，转写已保留。点进输入框后，点「写入当前光标」。';
    if (result === 'paste-unconfirmed') return '已发送粘贴。转写仍在剪贴板，请核对输入框。';
    if (result === 'partial') return original ? '可能已写入部分内容。请检查输入框，全文已保留。'
      : '可能已经写入。请先核对输入框，转写已保留。';
    return original ? '原光标已移动或无法确认，转写已保留。' : '请将光标放在可编辑的输入框后重试，或复制这段文字。';
  }
}
