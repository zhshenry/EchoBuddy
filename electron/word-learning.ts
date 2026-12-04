import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hotwordKey, normalizeHotword, type Hotword, type HotwordChange } from '../shared/hotwords';
import { initialWordLearning, WORD_OBSERVE_MAX, WORD_OBSERVE_MS, type LearningTranscript, type ObservedText, type WordCandidate, type WordCorrection, type WordLearningState } from '../shared/word-learning';
import { correctionCandidate, originalCorrection, validCorrection } from './word-candidates';

type Receipt = { id: string; before: Hotword | null; after: Hotword };
type Saved = { version: 1; candidates: WordCandidate[]; ignored: string[]; lastAdded: Receipt | null };
const pairKey = (pair: WordCorrection) => JSON.stringify([hotwordKey(pair.wrong), pair.text]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class WordLearning {
  private saved: Saved = { version: 1, candidates: [], ignored: [], lastAdded: null };
  private source: WordLearningState['source'] = null;
  private editing = false;
  private watching = false;
  private message = '';
  private storageFault = false;
  private timer?: NodeJS.Timeout;
  private epoch = 0;

  constructor(private readonly path: string,
    private readonly input: { observe(): Promise<ObservedText>; stopObservation(): Promise<void> },
    private readonly words: () => Hotword[], private readonly saveWords: (words: Hotword[]) => HotwordChange,
    private readonly publish: (state: WordLearningState) => void) {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as Saved;
      if (saved.version !== 1 || !Array.isArray(saved.candidates) || !Array.isArray(saved.ignored)) throw new Error();
      this.saved = { version: 1, candidates: saved.candidates.filter(value => typeof value.id === 'string' && typeof value.sourceId === 'string' && Number.isFinite(value.createdAt) && !!validCorrection(value)).slice(-20),
        ignored: saved.ignored.filter(value => typeof value === 'string' && value.length < 200).slice(-100),
        lastAdded: saved.lastAdded && typeof saved.lastAdded.id === 'string' && normalizeHotword(saved.lastAdded.after) &&
          (saved.lastAdded.before === null || normalizeHotword(saved.lastAdded.before)) ? saved.lastAdded : null };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { this.storageFault = true; this.message = '无法读取学词记录，原文件已保留，现有热词仍可使用。'; }
    }
  }

  snapshot(): WordLearningState {
    const receipt = this.saved.lastAdded;
    return { ...initialWordLearning, source: this.source, editing: this.editing, watching: this.watching,
      candidates: this.saved.candidates.filter(pair => !this.known(pair)), message: this.message,
      lastAdded: receipt && same(this.words().find(word => hotwordKey(word.text) === hotwordKey(receipt.after.text)), receipt.after)
        ? { id: receipt.id, text: receipt.after.text } : null };
  }

  refresh(): void { this.publish(this.snapshot()); }

  capture(value?: LearningTranscript): void {
    this.stop(!value?.observable); this.editing = false;
    this.source = value?.original ? { id: value.id, original: value.original.normalize('NFC'), selected: '' } : null;
    this.refresh();
    if (!value?.observable || !this.source || value.original.length > WORD_OBSERVE_MAX || this.storageFault) return;
    this.watching = true; this.refresh();
    const epoch = this.epoch, source = this.source, expires = Date.now() + WORD_OBSERVE_MS;
    let baseline = source.original, sample = '', stable = 0;
    const poll = async () => {
      if (epoch !== this.epoch || Date.now() >= expires) { if (epoch === this.epoch) this.stop(); return; }
      try {
        const value = await this.input.observe();
        if (epoch !== this.epoch) return;
        if (value.status === 'stopped') { this.stop(); return; }
        if (value.text !== undefined) {
          if (value.text.length > WORD_OBSERVE_MAX) { this.stop(); return; }
          if (sample === value.text) stable++; else { sample = value.text; stable = 0; }
          if (stable >= 2 && sample !== baseline) {
            const retained = this.saved.candidates.filter(item => item.sourceId !== source.id || sample.includes(item.text));
            if (retained.length !== this.saved.candidates.length) { this.persist({ ...this.saved, candidates: retained }); this.refresh(); }
            if (sample === source.original) {
              const kept = this.saved.candidates.filter(item => item.sourceId !== source.id);
              if (kept.length !== this.saved.candidates.length) { this.persist({ ...this.saved, candidates: kept }); this.refresh(); }
              baseline = sample;
              this.timer = setTimeout(poll, 500); this.timer.unref(); return;
            }
            const proposed = correctionCandidate(baseline, sample);
            const pair = proposed && originalCorrection(source.original, proposed);
            if (pair) this.offer(pair, source.id);
            // A new paragraph, append/delete, or broad rewrite ends this short observation.
            if (!proposed) { this.stop(); return; }
            baseline = sample;
          }
        }
      } catch { if (epoch === this.epoch) { this.message = '自动检测未完成，可使用「纠正并记住」。'; this.stop(); return; } }
      if (epoch === this.epoch) { this.timer = setTimeout(poll, 500); this.timer.unref(); }
    };
    this.timer = setTimeout(poll, 500); this.timer.unref();
  }

  stop(notify = true): void {
    this.epoch++; clearTimeout(this.timer); this.timer = undefined;
    this.watching = false; if (notify) void this.input.stopObservation().catch(() => {});
    this.refresh();
  }

  open(selected: unknown): void {
    if (!this.source) throw new Error('本次转写已清空，请先完成一次短听写。');
    this.stop();
    this.source = { ...this.source, selected: typeof selected === 'string' && selected.length <= 40 && this.source.original.includes(selected) ? selected : '' };
    this.editing = true; this.refresh();
  }
  close(): void { this.editing = false; this.refresh(); }

  remember(sourceId: unknown, value: unknown): HotwordChange {
    if (!this.source || this.source.id !== sourceId) return { error: '本次转写已变化，请重新打开纠正。' };
    const pair = validCorrection(value);
    if (!pair || !this.source.original.includes(pair.wrong)) return { error: '请选择本次识别错的词并填写正确写法；日期、金额和普通句子不加入热词。' };
    const result = this.add(pair);
    if ('hotwords' in result) { this.editing = false; this.refresh(); }
    return result;
  }

  accept(id: unknown): HotwordChange {
    const pair = this.saved.candidates.find(item => item.id === id);
    return pair ? this.add(pair) : { error: '这条候选已处理，请刷新后查看。' };
  }

  ignore(id: unknown): void {
    const pair = this.saved.candidates.find(item => item.id === id);
    if (!pair) return;
    this.persist({ ...this.saved, candidates: this.saved.candidates.filter(item => item.id !== id), ignored: [...this.saved.ignored.filter(key => key !== pairKey(pair)), pairKey(pair)].slice(-100) });
    this.refresh();
  }

  undo(id: unknown): HotwordChange {
    const receipt = this.saved.lastAdded;
    if (!receipt || receipt.id !== id) return { error: '这次加入操作已失效，可以在热词列表中编辑。' };
    const current = this.words(), index = current.findIndex(word => hotwordKey(word.text) === hotwordKey(receipt.after.text));
    if (index < 0 || !same(current[index], receipt.after)) return { error: '这条热词后来已被修改，请在列表中编辑，避免覆盖你的改动。' };
    const next = [...current]; if (receipt.before) next[index] = receipt.before; else next.splice(index, 1);
    const result = this.saveWords(next);
    if ('error' in result) return result;
    this.finishSave({ ...this.saved, lastAdded: null }); return result;
  }

  private known(pair: WordCorrection): boolean {
    return this.words().some(word => word.text === pair.text && [word.text, ...word.aliases].some(alias => hotwordKey(alias) === hotwordKey(pair.wrong)));
  }

  private offer(pair: WordCorrection, sourceId: string): void {
    if (this.known(pair) || this.saved.ignored.includes(pairKey(pair))) return;
    const existing = this.saved.candidates.find(item => hotwordKey(item.wrong) === hotwordKey(pair.wrong));
    if (existing?.text === pair.text && existing.sourceId === sourceId) return;
    const candidate: WordCandidate = { ...pair, id: existing?.id || randomUUID(), sourceId, createdAt: Date.now() };
    this.persist({ ...this.saved, candidates: [...this.saved.candidates.filter(item => item !== existing), candidate].slice(-20) });
    this.refresh();
  }

  private add(pair: WordCorrection): HotwordChange {
    if (this.storageFault) return { error: this.message };
    const current = this.words(), index = current.findIndex(word => hotwordKey(word.text) === hotwordKey(pair.text));
    const before = index < 0 ? null : structuredClone(current[index]);
    const after = normalizeHotword({ text: pair.text, aliases: [...(before?.aliases || []), ...(before && before.text !== pair.text ? [before.text] : []), pair.wrong] })!;
    const elsewhere = new Set(current.flatMap((word, at) => at === index ? [] : [word.text, ...word.aliases]).map(hotwordKey));
    if ([after.text, ...after.aliases].some(value => elsewhere.has(hotwordKey(value)))) return { error: '这个词或误写已被其他热词使用，请先在列表中编辑。' };
    if (before && same(before, after)) return { error: '这条正确写法和误写已在词库中。' };
    const next = [...current]; if (index < 0) next.push(after); else next[index] = after;
    const result = this.saveWords(next);
    if ('error' in result) return result;
    this.finishSave({ ...this.saved, candidates: this.saved.candidates.filter(item => hotwordKey(item.wrong) !== hotwordKey(pair.wrong)), lastAdded: { id: randomUUID(), before, after: structuredClone(after) } });
    return result;
  }

  private finishSave(next: Saved): void {
    try { this.persist(next); }
    catch { this.saved = next; this.message = '热词已保存，学词列表暂未保存；重开时会依据现有词库核对。'; }
    this.refresh();
  }
  private persist(next: Saved): void {
    if (this.storageFault) throw new Error(this.message);
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path + '.tmp', JSON.stringify(next), 'utf8'); renameSync(this.path + '.tmp', this.path);
      this.saved = next; this.message = '';
    } catch { throw new Error('学词记录未保存，请重试；现有热词不受影响。'); }
  }
}
