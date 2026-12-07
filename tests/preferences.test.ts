import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { loadPreferences, savePreferences } from '../electron/preferences';
import { DEFAULT_SHORTCUTS } from '../shared/desktop';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';

function testSettings(t: TestContext) {
  const directory = mkdtempSync(join(process.cwd(), '.echobuddy-settings-'));
  const file = join(directory, 'settings.json');
  t.after(() => {
    rmSync(file, { force: true });
    rmSync(file + '.tmp', { force: true });
    rmdirSync(directory);
  });
  return file;
}

test('prerelease reception defaults off, rejects invalid legacy values, and persists across reloads', t => {
  const file = testSettings(t);
  assert.equal(loadPreferences(file).allowPrerelease, false);
  writeFileSync(file, JSON.stringify({ allowPrerelease: 'true' }));
  assert.equal(loadPreferences(file).allowPrerelease, false);
  const saved = loadPreferences(file);
  savePreferences(file, { ...saved, allowPrerelease: true });
  assert.equal(loadPreferences(file).allowPrerelease, true);
  savePreferences(file, { ...saved, allowPrerelease: false });
  assert.equal(loadPreferences(file).allowPrerelease, false);
});

test('automatic updates default on for existing settings and persist independently of prereleases', t => {
  const file = testSettings(t);
  assert.equal(loadPreferences(file).autoUpdate, true);
  writeFileSync(file, JSON.stringify({ autoUpdate: 'false', allowPrerelease: true }));
  assert.equal(loadPreferences(file).autoUpdate, true);
  savePreferences(file, { ...loadPreferences(file), autoUpdate: false });
  assert.equal(loadPreferences(file).autoUpdate, false);
  assert.equal(loadPreferences(file).allowPrerelease, true);
  savePreferences(file, { ...loadPreferences(file), autoUpdate: true, allowPrerelease: false });
  assert.equal(loadPreferences(file).autoUpdate, true);
  assert.equal(loadPreferences(file).allowPrerelease, false);
});

test('legacy settings keep the shortcut, avatar, and overlay position', t => {
  const file = testSettings(t);
  const legacy = { avatar: 'drop:coral', position: { x: 200, y: 100 } };
  writeFileSync(file, JSON.stringify({ ...legacy, shortcut: 'F8' }), 'utf8');
  assert.deepEqual(loadPreferences(file), {
    ...legacy, shortcuts: { ...DEFAULT_SHORTCUTS, dictation: 'F8', meeting: 'Ctrl+Alt+Shift+R' },
    recordingMode: 'dictation', writeTiming: 'sentence', dockOnEdge: true, languages: [...RECOGNITION_LANGUAGES],
    meetingSources: ['microphone'], hotwords: [], allowPrerelease: false, autoUpdate: true, textMode: 'original', translationLanguage: 'en',
  });
});

test('text processing stays opt-in, persists its language, and migrates streaming to original', t => {
  const file = testSettings(t);
  const defaults = loadPreferences(file);
  assert.equal(defaults.textMode, 'original');
  savePreferences(file, { ...defaults, textMode: 'translate', translationLanguage: 'zh' });
  assert.equal(loadPreferences(file).textMode, 'translate');
  assert.equal(loadPreferences(file).translationLanguage, 'zh');
  writeFileSync(file, JSON.stringify({ ...defaults, textMode: 'tidy', writeTiming: 'streaming', translationLanguage: 'invalid' }));
  assert.equal(loadPreferences(file).textMode, 'original');
  assert.equal(loadPreferences(file).translationLanguage, 'en');
});

test('the two mode shortcuts persist independently and fall back independently', t => {
  const file = testSettings(t);
  const shortcuts = { ...DEFAULT_SHORTCUTS, dictation: 'Ctrl+D', meeting: 'Alt+Shift+F8' };
  savePreferences(file, { ...loadPreferences(file), shortcuts });
  assert.deepEqual(loadPreferences(file).shortcuts, shortcuts);

  writeFileSync(file, JSON.stringify({ shortcuts: { ...shortcuts, meeting: 'F13' } }), 'utf8');
  assert.deepEqual(loadPreferences(file).shortcuts, { ...DEFAULT_SHORTCUTS, dictation: 'Ctrl+D', meeting: 'Ctrl+Alt+Shift+R' });
});

test('a legacy shortcut matching the meeting default stays assigned to dictation', t => {
  const file = testSettings(t);
  for (const settings of [
    { shortcut: 'Alt+Shift+Ctrl+R' },
    { shortcuts: { dictation: 'Alt+Shift+Ctrl+R', meeting: 'Ctrl+Alt+Shift+R' } },
  ]) {
    writeFileSync(file, JSON.stringify(settings), 'utf8');
    assert.deepEqual(loadPreferences(file).shortcuts, { ...DEFAULT_SHORTCUTS, dictation: 'Ctrl+Alt+Shift+R', meeting: 'Ctrl+Alt+Shift+M' });
  }
});

test('new task and overlay shortcuts default to unassigned without changing existing bindings', t => {
  const file = testSettings(t);
  writeFileSync(file, JSON.stringify({ shortcuts: { dictation: 'F8', meeting: 'F9' } }));
  const shortcuts = loadPreferences(file).shortcuts as Record<string, string>;
  assert.equal(shortcuts.dictation, 'F8');
  assert.equal(shortcuts.meeting, 'F9');
  for (const action of ['translate', 'edit', 'overlay', 'original', 'tidy']) assert.equal(shortcuts[action], '');
});

test('optional shortcuts normalize, persist, and can be cleared independently', t => {
  const file = testSettings(t);
  const saved = loadPreferences(file);
  const shortcuts = { ...saved.shortcuts, translate: 'Shift+Ctrl+T', edit: 'F8', overlay: 'Ctrl+Space', original: 'F9', tidy: 'F10' };
  savePreferences(file, { ...saved, shortcuts });
  const reloaded = loadPreferences(file);
  assert.deepEqual(reloaded.shortcuts, { ...shortcuts, translate: 'Ctrl+Shift+T' });
  savePreferences(file, { ...reloaded, shortcuts: { ...reloaded.shortcuts, translate: '' } });
  const cleared = loadPreferences(file).shortcuts as Record<string, string>;
  assert.equal(cleared.translate, '');
  assert.equal(cleared.edit, 'F8');
  assert.equal(cleared.dictation, saved.shortcuts.dictation);
});

test('invalid or duplicate optional bindings are dropped while required shortcuts are retained', t => {
  const file = testSettings(t);
  writeFileSync(file, JSON.stringify({ shortcuts: {
    dictation: 'F8', meeting: 'F9', translate: 'F8', edit: 'F10', overlay: 'F10', original: 'F13', tidy: 'Control+T',
  } }));
  assert.deepEqual(loadPreferences(file).shortcuts, {
    dictation: 'F8', meeting: 'F9', translate: '', edit: 'F10', overlay: '', original: '', tidy: '',
  });
});

test('dock preference restores a valid saved position and clears a disabled or invalid dock', t => {
  const file = testSettings(t);
  const dock = { side: 'top', displayId: 12, offset: 0.65 } as const;
  const saved = { ...loadPreferences(file), dock };
  savePreferences(file, saved);
  assert.deepEqual(loadPreferences(file).dock, dock);

  savePreferences(file, { ...saved, dockOnEdge: false });
  assert.equal(loadPreferences(file).dockOnEdge, false);
  assert.equal(loadPreferences(file).dock, undefined);

  writeFileSync(file, JSON.stringify({ ...saved, dock: { ...dock, offset: -0.1 } }), 'utf8');
  assert.equal(loadPreferences(file).dock, undefined);
});

test('streaming write timing is saved and unrecognized values use sentence mode', t => {
  const file = testSettings(t);
  const preferences = loadPreferences(file);
  savePreferences(file, { ...preferences, writeTiming: 'streaming' });
  assert.equal(loadPreferences(file).writeTiming, 'streaming');

  writeFileSync(file, JSON.stringify({ ...preferences, writeTiming: 'unknown' }), 'utf8');
  assert.equal(loadPreferences(file).writeTiming, 'sentence');
});

test('hotword spellings and aliases persist alongside existing settings', t => {
  const file = testSettings(t);
  const hotwords = [{ text: 'OnoSan', aliases: ['欧诺桑', 'Ono San'] }, { text: '楼宇晨', aliases: [] }];
  savePreferences(file, { ...loadPreferences(file), languages: ['zh', 'en'], hotwords });
  assert.deepEqual(loadPreferences(file).hotwords, hotwords);
  assert.deepEqual(loadPreferences(file).languages, ['zh', 'en']);
});

test('meeting mode and selected sources persist, and unknown or empty choices use safe defaults', t => {
  const file = testSettings(t);
  const saved = loadPreferences(file);
  saved.recordingMode = 'meeting';
  saved.meetingSources = ['system'];
  saved.languages = ['zh', 'en'];
  savePreferences(file, saved);
  const reloaded = loadPreferences(file);
  assert.equal(reloaded.recordingMode, 'meeting');
  assert.deepEqual(reloaded.meetingSources, ['system']);
  assert.deepEqual(reloaded.languages, ['zh', 'en']);

  writeFileSync(file, JSON.stringify({ ...saved, recordingMode: 'unknown', languages: [], meetingSources: ['unknown'] }), 'utf8');
  const fallback = loadPreferences(file);
  assert.equal(fallback.recordingMode, 'dictation');
  assert.deepEqual(fallback.meetingSources, ['microphone']);
  assert.deepEqual(fallback.languages, [...RECOGNITION_LANGUAGES]);
});
