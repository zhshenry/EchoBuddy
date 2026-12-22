import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { loadPreferences } from '../electron/preferences';
import { confirmWarningShortcut, evaluateAndApplyShortcut, recheckInactiveShortcuts, type ShortcutBindings } from '../electron/shortcut-policy';
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, type DesktopBridge, type DesktopSnapshot, type SettingsDestination, type ShortcutAction, type ShortcutCaptureEvent, type ShortcutFinishResult } from '../shared/desktop';
import { initialMeetingCapture } from '../shared/meeting-contracts';
import { classifyShortcut, isForbiddenShortcut } from '../shared/shortcuts';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';
import { initialTextService } from '../shared/text-processing';
import { initialVoiceEdit } from '../shared/voice-edit';
import { initialWordLearning } from '../shared/word-learning';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default ""', shortCircuit: true };
    return next(specifier, context);
  },
});

const dom = new Window({ url: 'https://echobuddy.local/settings#shortcuts' });
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLDialogElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'KeyboardEvent'] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom[name] });
}
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom });
Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, writable: true, value: dom.getComputedStyle.bind(dom) });
Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 16) });
Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: (handle: number) => clearTimeout(handle) });
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
window.matchMedia = () => ({ matches: false, media: '', addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false, onchange: null });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shortcutResultListeners = new Set<(event: ShortcutCaptureEvent) => void>();
const pageListeners = new Set<(destination: SettingsDestination) => void>();
const calls = {
  begins: [] as ShortcutAction[],
  finishes: [] as (string | undefined)[],
  confirms: [] as Array<{ action: ShortcutAction; shortcut: string }>,
  rechecks: 0,
  settingsClosed: 0,
  finishResult: null as ShortcutFinishResult,
  confirmResult: null as string | null,
  recheckResult: [] as ShortcutAction[],
};

function makeBridge(): DesktopBridge {
  const unsubscribe = () => {};
  return {
    edit: {
      snapshot: async () => initialVoiceEdit, retry: async () => {}, cancel: async () => {}, apply: async () => {}, copy: async () => {}, end: async () => {},
      onState: () => unsubscribe,
    },
    learning: {
      snapshot: async () => initialWordLearning, open: async () => {}, close: async () => {}, remember: async () => ({ hotwords: [] }),
      accept: async () => ({ hotwords: [] }), ignore: async () => {}, undo: async () => ({ hotwords: [] }), onState: () => unsubscribe,
    },
    onHotwords: () => unsubscribe,
    text: {
      service: async () => initialTextService, saveService: async () => initialTextService, testService: async () => ({ ok: true, message: '' }),
      cancelDictation: async () => {}, retryDictation: async () => {}, useOriginal: async () => {}, copyResult: async () => {},
      summary: async id => ({ id, phase: 'idle', completed: 0, total: 0, error: '', stale: false, summary: null }),
      generateSummary: async () => {}, cancelSummary: async () => {}, copySummary: async () => {},
      onService: () => unsubscribe, onSummary: () => unsubscribe,
    },
    feedback: {
      prepare: () => { throw new Error('unused'); }, list: async () => [], remove: async () => {}, images: async () => [],
      send: async () => { throw new Error('unused'); }, delivery: async () => { throw new Error('unused'); }, setMode: async () => { throw new Error('unused'); },
      chooseCli: async () => { throw new Error('unused'); }, resetCli: async () => { throw new Error('unused'); },
      installCli: async () => { throw new Error('unused'); }, onCliInstallState: () => unsubscribe,
      checkLogin: async () => ({ phase: 'required', message: '' }), login: async () => ({ phase: 'required', message: '' }),
      cancelLogin: async () => ({ phase: 'cancelled', message: '' }), openLoginUrl: async () => {},
      openLoginTerminal: async () => ({ phase: 'external', message: '' }), onLoginState: () => unsubscribe,
      copyWelink: async () => { throw new Error('unused'); }, refresh: async () => { throw new Error('unused'); }, export: async () => false, copy: async () => {},
    },
    snapshot: async () => makeSnapshot(),
    toggle: async () => {}, recording: async () => {}, transcribe: async () => '', writeProgress: async () => {}, complete: async () => {},
    insertPending: async () => {}, copyPending: async () => {}, clearTranscript: async () => {}, clearMessage: async () => {}, clearMeetingNotice: async () => {},
    openMeeting: async () => {}, meetingLibrary: async () => ({ records: [], error: '', voiceprintNames: {} }), meetingDetail: async () => null,
    renameMeeting: async () => {}, renameMeetingSpeaker: async () => {}, deleteMeeting: async () => {}, retryMeeting: async () => {}, openMeetingFolder: async () => '',
    resize: async () => ({ room: 400, inset: 0 }), expandOverlay: async () => {}, dragCompact: () => {}, finishDockMotion: () => {},
    setOverlayPanelOpen: async () => {}, toggleLanguagePanel: async () => {}, closeLanguagePanel: async () => {},
    openSettings: async page => { if (page) pageListeners.forEach(fn => fn({ page })); },
    answerModelPrompt: async () => {}, dismissModelPrompt: async () => {}, onModelRequired: () => unsubscribe,
    settingsDestination: async () => ({ page: 'shortcuts' }),
    minimizeSettings: async () => {}, closeSettings: async () => { calls.settingsClosed++; },
    hotwords: async () => [], saveHotword: async word => ({ hotwords: [word] }), deleteHotword: async () => ({ hotwords: [] }),
    voiceprints: async () => [], renameVoiceprint: async () => [], beginSpeakerCapture: async () => null, finishSpeakerCapture: async () => ({ type: 'enrollment', samples: 0, saved: false }),
    cancelSpeakerCapture: async () => {}, deleteVoiceprint: async () => [],
    setRecordingMode: async () => {}, toggleMeetingSource: async () => {}, setWriteTiming: async () => {},
    setTextMode: async () => {}, setTranslationLanguage: async () => {}, setDockOnEdge: async () => {}, toggleLanguage: async () => {},
    setAvatar: async () => true,
    beginShortcut: async action => { calls.begins.push(action); return true; },
    finishShortcut: async shortcut => { calls.finishes.push(shortcut); return calls.finishResult; },
    confirmShortcut: async (action, shortcut) => { calls.confirms.push({ action, shortcut }); return calls.confirmResult; },
    recheckShortcuts: async () => { calls.rechecks++; return calls.recheckResult; },
    checkUpdate: async () => {}, setAutomaticUpdates: async () => true, setPrereleaseUpdates: async () => false, installUpdate: async () => false,
    dismissReboot: async () => {}, releases: async () => {},
    onDictation: () => unsubscribe, onMeetingCapture: () => unsubscribe, onMeetingLibrary: () => unsubscribe, onPreferences: () => unsubscribe,
    onLanguagePanel: () => unsubscribe, onSettingsPage: fn => { pageListeners.add(fn); return () => pageListeners.delete(fn); },
    onSettingsDragRefresh: () => unsubscribe, onUpdate: () => unsubscribe, onOverlayDock: () => unsubscribe, onOverlayPointer: () => unsubscribe,
    onShortcutCancelled: () => unsubscribe,
    onShortcutResult: fn => { shortcutResultListeners.add(fn); return () => shortcutResultListeners.delete(fn); },
  };
}

function makeSnapshot(patch?: Partial<DesktopSnapshot['preferences']>): DesktopSnapshot {
  return {
    dictation: { phase: 'idle', sessionId: null, recordingStartedAt: null, hotwordsActive: false, pending: '', message: '', reveal: 0, clearRevision: 0 },
    meeting: initialMeetingCapture,
    preferences: {
      avatar: 'drop:coral',
      shortcuts: { ...DEFAULT_SHORTCUTS },
      shortcutActive: { original: true, tidy: false, translate: false, meeting: true, edit: false },
      recordingMode: 'dictation',
      writeTiming: 'sentence',
      textMode: 'original',
      translationLanguage: 'en',
      meetingSources: ['microphone'],
      dockOnEdge: true,
      languages: [...RECOGNITION_LANGUAGES],
      ...patch,
    },
    update: { current: '0.4.2-rc.1', enabled: false, autoUpdate: true, allowPrerelease: false, phase: 'idle', message: '', progress: 0, version: '' },
    dock: null,
    textService: initialTextService,
  };
}

window.echoBuddy = makeBridge();
const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SettingsWindow } = await import('../src/widget/SettingsWindow');

async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function click(element: Element) { await act(async () => { (element as HTMLElement).click(); }); await settle(); }
async function mount(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await settle();
  return {
    async rerender(next: ReturnType<typeof createElement>) { await act(async () => { root.render(next); }); await settle(); },
    async unmount() { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(item =>
    item.getAttribute('aria-label') === label || item.textContent?.replace(/\s+/g, '') === label.replace(/\s+/g, ''));
  assert.ok(found, label);
  return found as HTMLButtonElement;
}
function testSettingsFile(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), '.echobuddy-shortcut-test-'));
  const file = join(dir, 'settings.json');
  t.after(() => { rmSync(file, { force: true }); rmSync(file + '.tmp', { force: true }); rmdirSync(dir); });
  return file;
}

test('classifyShortcut distinguishes forbidden, warning, and safe shortcuts', () => {
  for (const combo of ['Shift+A', 'Shift+9', 'Shift+Space', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Alt+F4', 'Ctrl+Space', 'Win+L', 'Ctrl+Shift+Esc']) {
    const risk = classifyShortcut(combo);
    assert.equal(risk?.level, 'forbidden', combo);
    assert.equal(isForbiddenShortcut(combo), true, combo);
  }
  for (const combo of ['Ctrl+D', 'Ctrl+R', 'Ctrl+Q', 'Ctrl+Y', 'Ctrl+S', 'Ctrl+F', 'Ctrl+B', 'Ctrl+1', 'F1', 'F2', 'F5', 'F11', 'F12', 'Win+J']) {
    const risk = classifyShortcut(combo);
    assert.equal(risk?.level, 'warning', combo);
    assert.equal(isForbiddenShortcut(combo), false, combo);
  }
  for (const combo of ['Ctrl+Alt+M', 'Ctrl+Alt+Shift+R', 'Ctrl+Shift+T', 'Alt+D', 'F8', 'Shift+F8']) {
    const risk = classifyShortcut(combo);
    assert.equal(risk?.level, 'ok', combo);
  }
  assert.equal(classifyShortcut('A'), undefined);
});

test('loadPreferences drops forbidden legacy bindings while keeping existing warning shortcuts', t => {
  const file = testSettingsFile(t);
  writeFileSync(file, JSON.stringify({
    shortcuts: { original: 'Ctrl+C', tidy: 'Shift+A', translate: 'Ctrl+R', meeting: 'Alt+F4', edit: 'Ctrl+Y' },
  }), 'utf8');
  const loaded = loadPreferences(file);
  assert.equal(loaded.shortcuts.original, DEFAULT_SHORTCUTS.original);
  assert.equal(loaded.shortcuts.meeting, DEFAULT_SHORTCUTS.meeting);
  assert.equal(loaded.shortcuts.tidy, '');
  assert.equal(loaded.shortcuts.translate, 'Ctrl+R');
  assert.equal(loaded.shortcuts.edit, 'Ctrl+Y');
});

test('shortcut policy rejects forbidden keys, checks occupancy before warning, confirms warnings atomically, and rechecks inactive keys', () => {
  const occupied = new Set<string>(['Alt+A', 'F12']);
  const registered = new Set<string>();
  let persistOk = true;
  const bindings: ShortcutBindings = {
    shortcuts: { original: 'Ctrl+Alt+M', tidy: 'Ctrl+R', translate: '', meeting: 'Ctrl+Alt+Shift+R', edit: '' },
    shortcutActive: { original: false, tidy: false, translate: false, meeting: false, edit: false },
    register(_action, shortcut) {
      if (occupied.has(shortcut) || registered.has(shortcut)) return false;
      registered.add(shortcut);
      return true;
    },
    unregister(shortcut) { registered.delete(shortcut); },
    persist() { return persistOk; },
  };

  // Forbidden shortcut is rejected without registering.
  const forbidden = evaluateAndApplyShortcut(bindings, 'translate', 'Ctrl+C');
  assert.equal(typeof forbidden, 'string');
  assert.match(forbidden as string, /复制.*原设置已保留/);
  assert.equal(registered.size, 0);

  // Occupied warning key (F12) reports occupied immediately instead of asking to confirm.
  const occupiedWarning = evaluateAndApplyShortcut(bindings, 'translate', 'F12');
  assert.equal(typeof occupiedWarning, 'string');
  assert.match(occupiedWarning as string, /F12 已被系统或其他软件占用/);

  // Occupied normal key (Alt+A) reports occupied.
  const occupiedNormal = evaluateAndApplyShortcut(bindings, 'translate', 'Alt+A');
  assert.match(occupiedNormal as string, /Alt\+A 已被系统或其他软件占用/);

  // Free warning key probes registration, immediately releases probe, and returns warning.
  const warn = evaluateAndApplyShortcut(bindings, 'tidy', 'Ctrl+Y');
  assert.equal(typeof warn, 'object');
  assert.ok(warn && typeof warn === 'object' && warn.status === 'warning' && warn.shortcut === 'Ctrl+Y');
  assert.equal(registered.has('Ctrl+Y'), false);
  assert.equal(bindings.shortcuts.tidy, 'Ctrl+R');

  // Re-register active shortcuts (as finishShortcut does), then confirm Ctrl+Y.
  for (const action of SHORTCUT_ACTIONS) {
    if (bindings.shortcuts[action]) bindings.shortcutActive[action] = bindings.register(action, bindings.shortcuts[action]);
  }
  assert.equal(registered.has('Ctrl+R'), true);
  assert.equal(confirmWarningShortcut(bindings, 'tidy', 'Ctrl+Y'), null);
  assert.equal(bindings.shortcuts.tidy, 'Ctrl+Y');
  assert.equal(bindings.shortcutActive.tidy, true);
  assert.equal(registered.has('Ctrl+Y'), true);
  assert.equal(registered.has('Ctrl+R'), false);

  // Confirm failure on persist rolls back and keeps previous active.
  persistOk = false;
  const persistErr = confirmWarningShortcut(bindings, 'tidy', 'Ctrl+D');
  assert.match(persistErr ?? '', /无法保存快捷键/);
  assert.equal(bindings.shortcuts.tidy, 'Ctrl+Y');
  assert.equal(registered.has('Ctrl+D'), false);
  assert.equal(registered.has('Ctrl+Y'), true);

  // Recheck recovers an inactive shortcut once conflict clears.
  persistOk = true;
  bindings.shortcuts.edit = 'Alt+A';
  bindings.shortcutActive.edit = false;
  assert.deepEqual(recheckInactiveShortcuts(bindings), []);
  occupied.delete('Alt+A');
  assert.deepEqual(recheckInactiveShortcuts(bindings), ['edit']);
  assert.equal(bindings.shortcutActive.edit, true);
});

test('SettingsWindow shows saved warnings, inline warning confirmation, native capture results, and recheck recovery', async () => {
  calls.begins.length = 0; calls.finishes.length = 0; calls.confirms.length = 0; calls.rechecks = 0;
  calls.finishResult = null; calls.confirmResult = null; calls.recheckResult = ['meeting'];
  const snap = makeSnapshot({
    shortcuts: { original: 'Ctrl+D', tidy: 'Ctrl+R', translate: '', meeting: 'Alt+A', edit: 'Ctrl+Alt+E' },
    shortcutActive: { original: true, tidy: true, translate: false, meeting: false, edit: true },
  });
  const view = await mount(createElement(SettingsWindow, snap));
  try {
    // Auto-recheck fires on shortcuts page when an inactive shortcut exists.
    assert.equal(calls.rechecks, 1);
    // Simulate preferences updating to active right when recheck succeeds -> recovered notice renders.
    const activeSnap = makeSnapshot({
      shortcuts: snap.preferences.shortcuts,
      shortcutActive: { ...snap.preferences.shortcutActive, meeting: true },
    });
    await view.rerender(createElement(SettingsWindow, activeSnap));
    const meetingRow = button('修改会议录音快捷键').closest('.shortcut-row')!;
    assert.match(meetingRow.querySelector('.shortcut-recovered')?.textContent ?? '', /冲突已解除，Alt\+A 已自动恢复生效/);
    // Saved warning rows show subtle amber note + warn keycaps; safe row stays clean.
    const originalRow = button('修改原文听写快捷键').closest('.shortcut-row')!;
    assert.match(originalRow.querySelector('.shortcut-warning')?.textContent ?? '', /Ctrl\+D/);
    assert.ok(originalRow.querySelector('.keys.is-warn'));
    const editRow = button('修改语音改稿快捷键').closest('.shortcut-row')!;
    assert.equal(editRow.querySelector('.shortcut-warning'), null);
    assert.equal(editRow.querySelector('.shortcut-error'), null);

    // Native capture pushing a warning opens inline confirm card without modal; Escape cancels card without closing settings.
    await click(button('修改润色听写快捷键'));
    assert.equal(button('修改润色听写快捷键').getAttribute('aria-pressed'), 'true');
    await act(async () => {
      shortcutResultListeners.forEach(fn => fn({
        status: 'warning', action: 'tidy', shortcut: 'Ctrl+Y', reason: '常用于撤销后的重做，设为全局热键后在其他软件中将无法使用。',
      }));
    });
    await settle();
    assert.ok(document.querySelector('.shortcut-confirm'));
    const closedBefore = calls.settingsClosed;
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
    await settle();
    assert.equal(document.querySelector('.shortcut-confirm'), null);
    assert.equal(calls.settingsClosed, closedBefore);

    // Confirming via 「仍要使用」 calls confirmShortcut(action, shortcut).
    calls.finishResult = { status: 'warning', shortcut: 'Ctrl+Y', reason: '常用于撤销后的重做，设为全局热键后在其他软件中将无法使用。' };
    await click(button('修改润色听写快捷键'));
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, bubbles: true })); });
    await settle();
    assert.ok(document.querySelector('.shortcut-confirm'));
    await click(button('仍要使用'));
    assert.deepEqual(calls.confirms, [{ action: 'tidy', shortcut: 'Ctrl+Y' }]);
    assert.equal(document.querySelector('.shortcut-confirm'), null);

    // Native capture pushing a forbidden/occupied error shows inline red error.
    await click(button('修改翻译听写快捷键'));
    await act(async () => {
      shortcutResultListeners.forEach(fn => fn({
        status: 'error', action: 'translate', message: 'Alt+A 已被系统或其他软件占用，原设置已保留。',
      }));
    });
    await settle();
    const translateRow = button('修改翻译听写快捷键').closest('.shortcut-row')!;
    assert.match(translateRow.querySelector('.shortcut-error')?.textContent ?? '', /Alt\+A 已被系统或其他软件占用/);
  } finally {
    await view.unmount();
  }
});

test('shortcut conflict banners and status rows wrap cleanly inside narrow settings windows', () => {
  const css = readFileSync(new URL('../src/widget/widget.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const rule = (selector: string) => {
    const body = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1];
    assert.ok(body, `missing rule ${selector}`);
    return body;
  };
  for (const selector of ['.shortcut-row', '.shortcut-row-main', '.shortcut-confirm', '.shortcut-confirm-body', '.shortcut-confirm-actions']) {
    const body = rule(selector);
    assert.match(body, /min-width:\s*0|min-width:\s*min\(/);
    assert.match(body, /max-width:\s*100%/);
  }
  assert.match(rule('.shortcut-confirm'), /flex-wrap:\s*wrap/);
  assert.match(rule('.shortcut-confirm-accept, .shortcut-confirm-cancel'), /white-space:\s*normal/);
  assert.match(rule('.shortcut-confirm-accept, .shortcut-confirm-cancel'), /max-width:\s*100%/);
});
