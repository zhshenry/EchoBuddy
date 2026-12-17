import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHotwords, hotwordLanguage, hotwordSpelling } from '../electron/speech/hotwords';
import { normalizeHotword, supportsHotwords } from '../shared/hotwords';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';

test('mixed selections allow hotwords only on detected and selected Mandarin or English segments', () => {
  assert.equal(supportsHotwords(['zh']), true);
  assert.equal(supportsHotwords(['en']), true);
  assert.equal(supportsHotwords(['zh', 'en']), true);
  assert.equal(supportsHotwords(RECOGNITION_LANGUAGES), true);
  assert.equal(supportsHotwords(['zh', 'yue']), true);
  assert.equal(supportsHotwords(['ja', 'ko', 'yue']), false);
  assert.equal(supportsHotwords([]), false);
  assert.equal(hotwordLanguage('<|zh|>', RECOGNITION_LANGUAGES), 'zh');
  assert.equal(hotwordLanguage('<|en|>', ['en', 'ja']), 'en');
  assert.equal(hotwordLanguage('zh', ['zh']), 'zh');
  assert.equal(hotwordLanguage('zh', ['en', 'ja']), undefined);
  for (const lang of ['<|ja|>', 'ko', '<|yue|>', 'auto', undefined])
    assert.equal(hotwordLanguage(lang, RECOGNITION_LANGUAGES), undefined);
});

test('standard spelling alone fixes a unique contextual Mandarin homophone even with noisy biased output', () => {
  const words = [{ text: '高保真', aliases: [] }];
  for (const text of ['高保珍', '高保针', '高保贞']) {
    assert.equal(applyHotwords('最好有个' + text + '。', '', words), '最好有个高保真。');
  }
  assert.equal(applyHotwords('帮我画一张高保珍原形图。', '帮我画画一张高宝宝珍珍珍M原原型图', words), '帮我画一张高保真原形图。');
  assert.equal(applyHotwords('请把高宝珍设计稿发给我。', '请把高保真CE设设计稿发给我', words), '请把高保真设计稿发给我。');
  assert.equal(applyHotwords('需要知识图普。', '', [{ text: '知识图谱', aliases: [] }]), '需要知识图谱。');
});

test('uncertain matches, names, other saved spellings and explicit corrections win over guesses', () => {
  const words = [{ text: '高保真', aliases: [] }];
  for (const text of ['请联系高保珍女士。', '高保珍是我的同事。', '高保，珍贵。', '最好有个高保珍品。', '需要高保镇。'])
    assert.equal(applyHotwords(text, '', words), text);
  assert.equal(applyHotwords('联系一下高宝珍女士。', '联系一下高保真正珍女士', words), '联系一下高宝珍女士。');
  assert.equal(applyHotwords('市场价格上涨。', '市长价格上涨', [{ text: '市长', aliases: [] }]), '市场价格上涨。');
  assert.equal(applyHotwords('请画个流程图。', '请画个高保真', words), '请画个流程图。');
  assert.equal(applyHotwords('最好有个高保珍。', '', words, 'en'), '最好有个高保珍。');
  assert.equal(applyHotwords('请发给高保珍。', '', words), '请发给高保珍。');
  assert.equal(applyHotwords('请用高保珍版。', '', [...words, { text: '定稿', aliases: ['高保珍版'] }]), '请用定稿。');
  for (const other of ['高保珍', '高保针'])
    assert.equal(applyHotwords('画个高保珍。', '画个高保真', [...words, { text: other, aliases: [] }]), '画个高保珍。');
  assert.equal(applyHotwords('画个高保珍。', '画个高保真', [...words, { text: '演示图', aliases: ['高保珍'] }]), '画个演示图。');
});

test('the decoder receives a phonetic spelling and storage retains the user’s display spelling', () => {
  assert.deepEqual(normalizeHotword({ text: '  OnoSan ', aliases: [' Ono San ', 'ono san', '', 'ONOSAN'] }),
    { text: 'OnoSan', aliases: ['Ono San'] });
  assert.equal(normalizeHotword({ text: '  ' }), null);
  assert.equal(hotwordSpelling('  AI-Hub: 吴若兰 / José  '), 'AI HUB 吴若兰 JOSE');
});

test('a hotword found by the decoder replaces the matching phrase while punctuation and casing outside it stay intact', () => {
  assert.equal(applyHotwords('Please send it to Fibi Nwin, after lunch.', 'PLEASE SEND IT TO PHOEBE NGUYEN AFTER LUNCH',
    [{ text: 'Phoebe Nguyen', aliases: [] }]), 'Please send it to Phoebe Nguyen, after lunch.');
  assert.equal(applyHotwords('下午把纪要发给卢志新。下次再讨论。', '下午把纪要发给陆志鑫下次再讨论',
    [{ text: '陆志鑫', aliases: [] }]), '下午把纪要发给陆志鑫。下次再讨论。');
  assert.equal(applyHotwords('The meeting starts at four.', '请把纪要发给陆志鑫', [{ text: '陆志鑫', aliases: [] }]),
    'The meeting starts at four.');
});

test('explicit aliases and canonical capitalization use whole English words and never chain', () => {
  assert.equal(applyHotwords('打开欧诺桑、ONOSAN、ono san 和 onosanized。', '',
    [{ text: 'OnoSan', aliases: ['欧诺桑', 'ono san'] }]), '打开OnoSan、OnoSan、OnoSan 和 onosanized。');
  assert.equal(applyHotwords('a+b和xa+by', '', [{ text: 'A+B', aliases: [] }]), 'A+B和xa+by');
});

test('isolated names can be corrected and canonical punctuation is preserved once', () => {
  const words = [{ text: '陆志鑫', aliases: [] }, { text: 'C++', aliases: [] }, { text: 'José', aliases: [] }];
  assert.equal(applyHotwords('卢志新。', '陆志鑫', words), '陆志鑫。');
  assert.equal(applyHotwords('Use c++ to build this.', 'USE C PLUS PLUS TO BUILD THIS', words), 'Use C++ to build this.');
  assert.equal(applyHotwords('vitamin c', 'VITAMIN C', words), 'vitamin c');
  assert.equal(applyHotwords('Hi José.', 'HI JOSE', words), 'Hi José.');
});

test('a repeated character in the biased result still needs context and an unambiguous same-length Chinese span', () => {
  const hotwords = [{ text: '吴若蓝', aliases: [] }];
  assert.equal(applyHotwords('记得把github上的修改发给吴若兰。', '记得把这个 G上的修改发给吴吴若蓝岚兰', hotwords),
    '记得把github上的修改发给吴若蓝。');
  assert.equal(applyHotwords('请把修改发给大家。', '请把修改发给吴吴若蓝岚兰', hotwords), '请把修改发给大家。');
});
