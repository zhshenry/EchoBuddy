import { hotwordKey, type Hotword } from '../../shared/hotwords';
import type { RecognitionLanguage } from '../../shared/speech-contracts';
import { pinyin } from 'pinyin-pro';

export function hotwordLanguage(tag: string | undefined, selected: readonly RecognitionLanguage[]) {
  const lang = tag?.replace(/^<\|(.+)\|>$/, '$1');
  return (lang === 'zh' || lang === 'en') && selected.includes(lang) ? lang : undefined;
}

export function hotwordSpelling(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase()
    .replace(/\+/g, ' PLUS ').replace(/(?<=[A-Z])#(?=\s|$)/g, ' SHARP ').replace(/’/g, "'")
    .replace(/[^\p{Script=Han}A-Z0-9']/gu, ' ').replace(/\s+/gu, ' ').trim();
}

function parts(text: string) {
  return Array.from(text.matchAll(/\p{Script=Han}|[\p{Script=Latin}\p{N}\p{M}]+(?:['’][\p{Script=Latin}\p{N}\p{M}]+)*/gu), match => ({
    start: match.index, end: match.index + match[0].length,
    key: hotwordKey(match[0].normalize('NFKD').replace(/\p{M}/gu, '').replace(/’/g, "'")),
  }));
}

type Part = ReturnType<typeof parts>[number];
const isHan = (part: Part) => /^\p{Script=Han}$/u.test(part.key);
const repeatsHan = (part: Part, index: number, all: Part[]) => isHan(part) && part.key === all[index - 1]?.key;

function matches(parts: Part[], offset: number, wanted: Part[]): boolean {
  return offset >= 0 && wanted.every((part, index) => part.key === parts[offset + index]?.key);
}

function findOriginal(parts: Part[], before: Part[], after: Part[], length: number) {
  let range: { start: number; end: number } | undefined;
  for (let start = 0; start < parts.length; start++) {
    if (before.length ? !matches(parts, start - before.length, before) : start !== 0) continue;
    for (let end = start + 1; end <= Math.min(parts.length, start + length + 2); end++) {
      if (after.length ? !matches(parts, end, after) : end !== parts.length) continue;
      if (range) return;
      range = { start: parts[start].start, end: parts[end - 1].end };
    }
  }
  return range;
}

function findHanRange(parts: Part[], before: Part[], after: Part[], length: number) {
  let range: { start: number; end: number } | undefined;
  for (let start = 0; start + length <= parts.length; start++) {
    const end = start + length;
    const matchesBefore = before.length === 3 && matches(parts, start - 3, before);
    const matchesAfter = after.length === 3 && matches(parts, end, after);
    if ((!matchesBefore && !matchesAfter) || !parts.slice(start, end).every(isHan)) continue;
    if (range) return;
    range = { start: parts[start].start, end: parts[end - 1].end };
  }
  return range;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const pronunciation = (text: string) => pinyin(text, { toneType: 'num' });
const chineseTerm = /^\p{Script=Han}{3,12}$/u;

function nameContext(text: string, start: number, end: number) {
  return /(?:联系|名叫|姓名|我叫|叫做)(?:一下)?$/u.test(text.slice(0, start)) ||
    /^(?:先生|女士|同学|老师|同事|经理|博士|是我(?:的)?(?:同事|朋友|同学))/u.test(text.slice(end));
}

export function applyHotwords(original: string, biased: string, hotwords: readonly Hotword[], language: 'zh' | 'en' = 'zh'): string {
  if (!original || !hotwords.length) return original;
  const saved = hotwords.flatMap(word => [word.text, ...word.aliases]).filter(value => original.includes(value));
  function protectedSpan(text: string, start: number, end: number) {
    return saved.some(value => {
      const index = text.indexOf(value, Math.max(0, end - value.length));
      return index >= 0 && index <= start;
    });
  }
  const sounds = new Map<string, string | null>();
  if (language === 'zh') {
    for (const { text } of hotwords) {
      if (!chineseTerm.test(text)) continue;
      const sound = pronunciation(text);
      sounds.set(sound, sounds.has(sound) ? null : text);
    }
  }
  const decoded = parts(biased);
  const withoutRepeats = decoded.filter((part, index) => !repeatsHan(part, index, decoded));
  let text = original;
  for (const word of hotwords) {
    const wanted = parts(hotwordSpelling(word.text));
    const hanName = wanted.length > 1 && wanted.every(isHan);
    // The contextual decoder can repeat characters. Collapse those repeats for matching a Chinese phrase.
    const candidate = hanName && !wanted.some(repeatsHan) ? withoutRepeats : decoded;
    if (!wanted.length || wanted.length > candidate.length) continue;
    for (let start = 0; start + wanted.length <= candidate.length; start++) {
      if (!matches(candidate, start, wanted)) continue;
      const end = start + wanted.length;
      const before = candidate.slice(Math.max(0, start - 3), start);
      const after = candidate.slice(end, end + 3);
      const plain = parts(text);
      // Without surrounding words, both decoders must have found the same number of speech units.
      if (wanted.length === candidate.length && plain.length !== wanted.length) continue;
      const range = findOriginal(plain, before, after, wanted.length)
        ?? (hanName ? findHanRange(plain, before, after, wanted.length) : undefined);
      if (!range) continue;
      const source = text.slice(range.start, range.end);
      if (protectedSpan(text, range.start, range.end)) continue;
      if (hanName) {
        if (language !== 'zh' || !/^\p{Script=Han}+$/u.test(source)) continue;
        const target = pronunciation(word.text), heard = pronunciation(source);
        if (wanted.length === 2 && heard !== target) continue;
        if (chineseTerm.test(word.text) && (sounds.get(target) !== word.text ||
            heard.replace(/\d/g, '') !== target.replace(/\d/g, '') ||
            nameContext(text, range.start, range.end) && heard === target)) continue;
      }
      const leading = word.text.match(/^[^\p{L}\p{N}]+/u)?.[0] ?? '';
      const trailing = word.text.match(/[^\p{L}\p{N}]+$/u)?.[0] ?? '';
      const from = text.slice(0, range.start).endsWith(leading) ? range.start - leading.length : range.start;
      const to = text.startsWith(trailing, range.end) ? range.end + trailing.length : range.end;
      text = text.slice(0, from) + word.text + text.slice(to);
    }
  }

  // A noisy second pass may miss the term entirely. Require matching tones,
  // whole word boundaries and context before making a phonetic substitution.
  if (sounds.size) {
    const boundaries = new Set(Array.from(segmenter.segment(text), part => part.index));
    boundaries.add(text.length);
    for (const [sound, word] of sounds) {
      if (!word) continue;
      for (let start = text.indexOf(word[0]); start >= 0; start = text.indexOf(word[0], start + 1)) {
        const end = start + word.length;
        const source = text.slice(start, end);
        if (!boundaries.has(start) || !boundaries.has(end) || protectedSpan(text, start, end) || !chineseTerm.test(source)) continue;
        if (nameContext(text, start, end) || pronunciation(source) !== sound) continue;
        const confirmed = biased.includes(word);
        if (!confirmed && (/(?:发给|转给|通知)$/.test(text.slice(0, start)) ||
            Array.from(source).filter((char, i) => char !== word[i]).length !== 1 ||
            !/[\p{L}\p{N}]/u.test(text.slice(0, start) + text.slice(end)))) continue;
        text = text.slice(0, start) + word + text.slice(end);
      }
    }
  }
  return spellingCorrection(hotwords, 'full')(text);
}

export function spellingCorrection(hotwords: readonly Hotword[], mode: 'full' | 'aliases') {
  // Match longer standard spellings too, so an alias inside a correct term cannot rewrite it.
  const spellings = new Map<string, string | undefined>();
  for (const { text, aliases } of hotwords) {
    spellings.set(text, mode === 'full' ? text : undefined);
    for (const alias of aliases) spellings.set(alias, text);
  }
  const boundary = '[\\p{Script=Latin}\\p{N}_]';
  const latin = /[\p{Script=Latin}\p{N}_]/u;
  const variants = [...spellings.keys()].sort((a, b) => b.length - a.length).map(value => {
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (latin.test(value[0]) ? `(?<!${boundary})` : '') + literal + (latin.test(value.at(-1)!) ? `(?!${boundary})` : '');
  });
  const byKey = new Map([...spellings].map(([value, spelling]) => [hotwordKey(value), spelling]));
  const pattern = new RegExp(variants.join('|'), 'giu');
  return (text: string) => text.replace(pattern, value => byKey.get(hotwordKey(value)) ?? value);
}
