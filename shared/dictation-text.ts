export function joinDictation(parts: string[]): string {
  return parts.filter(Boolean).reduce((text, part) =>
    text + (/[a-z\d.,!?]$/i.test(text) && /^[a-z\d]/i.test(part) ? ' ' : '') + part, '');
}

// Only change punctuation where both halves indicate the same construction.
// A streaming editor may already contain the prefix, which must remain append-only.
export function repairDictationPunctuation(text: string, published = ''): string {
  const repaired = text
    .replace(/(告诉我|想知道|请问)[。，](?!你先|请你|然后|另外)(?=\p{Script=Han}{0,24}(?:就行|即可|就好|几点|多久|多少|怎么|是否|能不能|有没有))/gu, '$1')
    .replace(/((?:检查|确认|分析|核对)一下)[。，](?=\p{Script=Han}{1,24}的(?:这|那)[个些份条项])/gu, '$1')
    .replace(/((?:假如|如果|要是)\p{Script=Han}{2,32}?)(?=(?:大概|大约|预计|总共)需要(?:多久|多少))/gu, '$1，')
    .replace(/([^，。！？；\n]*?(?:需要|还要|得等)多久(?:呢|啊)?)[。，](?=(?:那|然后)?(?:请|麻烦你|你(?:先|别|不要|帮我)))/g,
      (match, clause: string) => /不知道|不确定|无论|不管|取决于/.test(clause) ? match : clause + '？')
    .replace(/([^，。！？；\n]{6,})，(?=我(?:建议|认为|觉得|希望)|[这那][个件项次]\p{Script=Han}{1,6}(?:我们|大家)(?:需要|应该|要))/gu,
      (match, clause: string) => /如果|假如|要是|因为|虽然|只要|既然|除非|即使|的话$|时$|后$|前$/.test(clause) ? match : clause + '。');
  return repaired.startsWith(published) ? repaired : text;
}
