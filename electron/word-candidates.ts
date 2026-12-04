import { pinyin } from 'pinyin-pro';
import type { WordCorrection } from '../shared/word-learning';

const han = /^\p{Script=Han}+$/u;
const latin = /^[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N} .'+#/_-]*$/u;
const ordinary = new Set('我们 你们 他们 她们 这个 那个 这些 那些 今天 明天 昨天 后天 现在 然后 因为 所以 但是 可以 需要 应该 已经 没有 不要 不能 很好 不错 谢谢 开始 结束 测试 修改 删除 增加 hello hi test thanks thank you we us they them this that these those today tomorrow yesterday and or but yes no okay ok'.split(' '));
const family = new Set(Array.from('赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄穆萧尹姚邵汪毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄江童颜郭梅盛林钟徐邱骆高夏蔡田樊胡凌霍虞万支柯管卢莫房裘缪干解应宗丁宣邓郁单洪包左石崔吉龚程嵇邢裴陆荣翁荀羊甄曲封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全班仰秋仲伊宫宁仇栾甘厉戎祖武符刘景詹束龙叶司黎乔苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍郤璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东殴殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚简饶曾沙乜养鞠须丰巢关蒯查后荆红游竺权逯盖益桓公楼欧兰程覃尉'));
const edgeStop = /[我你他她它们的了在是把被将要会和跟与说来去给请这那就都很为向从到]/u;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const numerals = /^[零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟\d.,]+$/;
const clean = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ');

export function validCorrection(value: unknown): WordCorrection | null {
  if (!value || typeof value !== 'object') return null;
  const { wrong, text } = value as WordCorrection;
  if (typeof wrong !== 'string' || typeof text !== 'string' || /[\r\n]/.test(wrong + text)) return null;
  const pair = { wrong: clean(wrong), text: clean(text) };
  if (pair.wrong === pair.text) return null;
  for (const word of [pair.wrong, pair.text]) {
    if (word.length < 2 || word.length > 40 || /[\r\n]/.test(word) || ordinary.has(word.toLowerCase()) ||
        !(han.test(word) && word.length <= 12 || latin.test(word) && /\p{Script=Latin}/u.test(word) && word.split(' ').length <= 4)) return null;
    if (/^[零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟\d.,]+(?:元|块|万元|亿元|美元|人民币|%|％)?$/.test(word) || /(?:金额|预算|价格|费用|人民币)[零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟\d]/.test(word) ||
        /(?:周|星期|礼拜)[一二三四五六日天1-7]|[零〇一二三四五六七八九十两\d]+[年月日号点分秒]|^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)$/i.test(word)) return null;
  }
  return pair;
}

const phones = (word: string) => pinyin(word, { toneType: 'none', type: 'array' }).join(' ');
function wordSpan(text: string, from: number, to: number): [number, number] {
  let start = from, end = to;
  for (const token of segmenter.segment(text)) {
    if (token.index <= from && token.index + token.segment.length > from) start = token.index;
    if (token.index < to && token.index + token.segment.length >= to) end = token.index + token.segment.length;
  }
  return [start, end];
}

// One settled, short substitution. Insertions, deletions, sentences and distant rewrites are ignored.
export function correctionCandidate(before: string, after: string): WordCorrection | null {
  if (before === after || !before || !after || before.length > 4096 || after.length > 4096 || before.startsWith(after) || after.startsWith(before)) return null;
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  if (oldEnd === start || newEnd === start || oldEnd - start > 12 || newEnd - start > 12) return null;
  if (numerals.test(before.slice(start, oldEnd)) || numerals.test(after.slice(start, newEnd))) return null;
  let [left, right] = wordSpan(after, start, newEnd);
  const delta = oldEnd - newEnd;
  if (han.test(after.slice(start, newEnd)) && oldEnd - start === newEnd - start) {
    // Chinese names can span several ICU tokens. Extend from a nearby surname, without crossing common function words.
    for (let from = Math.max(0, start - 3); from <= start; from++) {
      if (!family.has(after[from]) || !han.test(after.slice(from, newEnd)) || after.slice(from + 1, start).split('').some(char => edgeStop.test(char))) continue;
      let end = newEnd;
      while (end < after.length && end - from < 4 && han.test(after[end]) && !edgeStop.test(after[end])) {
        const next = [...segmenter.segment(after)].find(token => token.index === end);
        if (next && (end - from >= 3 || end - from >= 2 && next.segment.length > 1)) break;
        end++;
        if ([...segmenter.segment(after)].some(token => token.index + token.segment.length === end)) break;
      }
      if (end - from >= 2 && end - from <= 4) { left = from; right = end; break; }
    }
  }
  let pair = validCorrection({ wrong: before.slice(left, right + delta), text: after.slice(left, right) });
  if (!pair) return null;
  if (han.test(pair.wrong) && han.test(pair.text)) {
    if (phones(pair.wrong) !== phones(pair.text)) return null;
  } else {
    // Brand spellings/casing and small phonetic-looking Latin corrections, not ordinary lowercase prose.
    const a = pair.wrong.toLowerCase().replace(/[ ._-]/g, ''), b = pair.text.toLowerCase().replace(/[ ._-]/g, '');
    if (a !== b || !/[A-Z]/.test(pair.text)) return null;
  }
  return pair;
}

export function originalCorrection(original: string, pair: WordCorrection): WordCorrection | null {
  if (original.includes(pair.wrong)) return pair;
  if (!han.test(pair.text)) return null;
  const wanted = phones(pair.text), width = pair.text.length;
  let wrong: string | undefined;
  for (let index = 0; index + width <= original.length; index++) {
    const value = original.slice(index, index + width);
    if (!han.test(value) || phones(value) !== wanted) continue;
    if (wrong !== undefined) return null;
    wrong = value;
  }
  return wrong ? validCorrection({ wrong, text: pair.text }) : null;
}
