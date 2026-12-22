import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import { initialMeetingCapture, type MeetingCaptureState } from '../shared/meeting-contracts';
import { DEFAULT_SHORTCUTS, resolveSettingsPage, type DesktopBridge, type DesktopSnapshot, type DictationPhase, type RecordingMode, type SettingsPage, type WriteTiming } from '../shared/desktop';
import { initialTextService, type TextMode } from '../shared/text-processing';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';
import { initialVoiceEdit, type VoiceEditState } from '../shared/voice-edit';
import { initialWordLearning } from '../shared/word-learning';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default ""', shortCircuit: true };
    return next(specifier, context);
  },
});

const dom = new Window({ url: 'https://echobuddy.local/overlay' });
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
document.body.style.padding = '16px 12px';
// happy-dom does not lay out CSS. Give the shell a bar height and the open dropdown its content height
// so the overlay's existing measurement asks the window to grow instead of clipping the panel.
HTMLElement.prototype.getBoundingClientRect = function () {
  const height = this.classList.contains('inline-settings') || this.classList.contains('panel') ? 220
    : this.classList.contains('shell') || this.classList.contains('bar') ? 86 : 0;
  return { x: 0, y: 0, top: 0, left: 0, width: 320, height, bottom: height, right: 320, toJSON() { return {}; } } as DOMRect;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editListeners = new Set<(state: VoiceEditState) => void>();
const calls = { expand: 0, toggles: 0, settings: [] as SettingsPage[], panels: [] as boolean[], heights: [] as number[],
  recordingModes: [] as RecordingMode[], textModes: [] as TextMode[], editActions: [] as string[] };

function resetCalls() {
  calls.expand = 0;
  calls.toggles = 0;
  calls.settings.length = 0;
  calls.panels.length = 0;
  calls.heights.length = 0;
  calls.recordingModes.length = 0;
  calls.textModes.length = 0;
  calls.editActions.length = 0;
  editListeners.clear();
}

function bridge(): DesktopBridge {
  const unsubscribe = () => {};
  return {
    edit: {
      snapshot: async () => initialVoiceEdit, retry: async () => { calls.editActions.push('retry'); }, cancel: async () => { calls.editActions.push('cancel'); },
      apply: async () => { calls.editActions.push('apply'); }, copy: async original => { calls.editActions.push(original ? 'copy-original' : 'copy-result'); }, end: async () => {},
      onState: listener => { editListeners.add(listener); return () => editListeners.delete(listener); },
    },
    learning: {
      snapshot: async () => initialWordLearning, open: async () => {}, close: async () => {}, remember: async () => ({ hotwords: [] }),
      accept: async () => ({ hotwords: [] }), ignore: async () => {}, undo: async () => ({ hotwords: [] }), onState: () => unsubscribe,
    },
    onHotwords: () => unsubscribe,
    text: {
      service: async () => initialTextService,
      saveService: async draft => ({ ...initialTextService, ...draft, protocol: draft.protocol ?? 'openai-chat', hasKey: !!draft.apiKey, configured: !!draft.baseUrl && !!draft.model, message: '' }),
      testService: async () => ({ ok: true, message: '' }),
      cancelDictation: async () => {}, retryDictation: async () => {}, useOriginal: async () => {}, copyResult: async () => {},
      summary: async id => ({ id, phase: 'idle', completed: 0, total: 0, error: '', stale: false, summary: null }),
      generateSummary: async () => {}, cancelSummary: async () => {}, copySummary: async () => {},
      onService: () => unsubscribe, onSummary: () => unsubscribe,
    },
    feedback: {
      prepare: () => { throw new Error('unused'); }, list: async () => [], remove: async () => {}, images: async () => [],
      send: async () => { throw new Error('unused'); }, delivery: async () => { throw new Error('unused'); }, setMode: async () => { throw new Error('unused'); },
      chooseCli: async () => { throw new Error('unused'); }, resetCli: async () => { throw new Error('unused'); },
      installCli: async () => { throw new Error('unused'); }, onCliInstallState: () => () => {},
      checkLogin: async () => ({ phase: 'required', message: '请扫码。' }), login: async () => ({ phase: 'required', message: '请扫码。' }),
      cancelLogin: async () => ({ phase: 'cancelled', message: '已结束。' }), openLoginUrl: async () => {},
      openLoginTerminal: async () => ({ phase: 'external', message: '请在命令行中扫码。' }), onLoginState: () => () => {},
      copyWelink: async () => { throw new Error('unused'); }, refresh: async () => { throw new Error('unused'); }, export: async () => false, copy: async () => {},
    },
    snapshot: async () => snapshot(),
    toggle: async () => { calls.toggles += 1; },
    recording: async () => {}, transcribe: async () => '', writeProgress: async () => {}, complete: async () => {},
    insertPending: async () => {}, copyPending: async () => {}, clearTranscript: async () => {}, clearMessage: async () => {}, clearMeetingNotice: async () => {},
    openMeeting: async () => {}, meetingLibrary: async () => ({ records: [], error: '', voiceprintNames: {} }), meetingDetail: async () => null,
    renameMeeting: async () => {}, renameMeetingSpeaker: async () => {}, deleteMeeting: async () => {}, retryMeeting: async () => {}, openMeetingFolder: async () => '',
    resize: async height => { calls.heights.push(height); return { room: 640, inset: 12 }; },
    expandOverlay: async () => { calls.expand += 1; },
    dragCompact: () => {}, finishDockMotion: () => {},
    setOverlayPanelOpen: async open => { calls.panels.push(open); },
    toggleLanguagePanel: async () => {}, closeLanguagePanel: async () => {},
    openSettings: async page => { calls.settings.push(resolveSettingsPage(page)); },
    answerModelPrompt: async () => {}, dismissModelPrompt: async () => {},
    onModelRequired: () => unsubscribe,
    settingsDestination: async () => ({ page: 'voice' }),
    minimizeSettings: async () => {}, closeSettings: async () => {},
    hotwords: async () => [], saveHotword: async word => ({ hotwords: [word] }), deleteHotword: async () => ({ hotwords: [] }),
    voiceprints: async () => [], renameVoiceprint: async () => [], beginSpeakerCapture: async () => null, finishSpeakerCapture: async () => ({ type: 'enrollment', samples: 0, saved: false }),
    cancelSpeakerCapture: async () => {}, deleteVoiceprint: async () => [],
    setRecordingMode: async mode => { calls.recordingModes.push(mode); }, toggleMeetingSource: async () => {}, setWriteTiming: async () => {},
    setTextMode: async mode => { calls.textModes.push(mode); }, setTranslationLanguage: async () => {}, setDockOnEdge: async () => {}, toggleLanguage: async () => {},
    setAvatar: async () => true, beginShortcut: async () => false, finishShortcut: async () => null,
    confirmShortcut: async () => null, recheckShortcuts: async () => [],
    checkUpdate: async () => {}, setAutomaticUpdates: async () => false, setPrereleaseUpdates: async () => false, installUpdate: async () => false, releases: async () => {},
    dismissReboot: async () => {},
    onDictation: () => unsubscribe, onMeetingCapture: () => unsubscribe, onMeetingLibrary: () => unsubscribe, onPreferences: () => unsubscribe,
    onLanguagePanel: () => unsubscribe, onSettingsPage: () => unsubscribe, onSettingsDragRefresh: () => unsubscribe,
    onUpdate: () => unsubscribe, onOverlayDock: () => unsubscribe, onOverlayPointer: () => unsubscribe, onShortcutCancelled: () => unsubscribe, onShortcutResult: () => unsubscribe,
  };
}

function dock(compact: boolean, expandedWidth = 368): NonNullable<DesktopSnapshot['dock']> {
  return {
    side: 'right', compact,
    layout: {
      compact: { x: Math.max(0, expandedWidth - 44), y: 16, width: 44, height: 110 },
      expanded: { x: 0, y: 16, width: expandedWidth, height: 88 },
    },
  };
}

function snapshot(patch: {
  dock?: DesktopSnapshot['dock'];
  phase?: DictationPhase;
  meeting?: Partial<MeetingCaptureState>;
  textMode?: DesktopSnapshot['preferences']['textMode'];
  recordingMode?: RecordingMode;
  writeTiming?: WriteTiming;
  pending?: string;
  reveal?: number;
} = {}): DesktopSnapshot {
  return {
    dictation: {
      phase: patch.phase ?? 'idle', sessionId: null, recordingStartedAt: null,
      hotwordsActive: false, pending: patch.pending ?? '', message: '', reveal: patch.reveal ?? 0, clearRevision: 0,
    },
    meeting: { ...initialMeetingCapture, ...patch.meeting },
    preferences: {
      avatar: 'drop:coral', shortcuts: { ...DEFAULT_SHORTCUTS }, shortcutActive: { original: true, tidy: false, translate: false, meeting: true, edit: false },
      recordingMode: patch.recordingMode ?? 'dictation', writeTiming: patch.writeTiming ?? 'sentence', meetingSources: ['microphone'], languages: [...RECOGNITION_LANGUAGES], dockOnEdge: true,
      textMode: patch.textMode ?? 'original', translationLanguage: 'en',
    },
    update: { current: '0.3.3-rc.3', enabled: false, autoUpdate: true, allowPrerelease: false, phase: 'idle', message: '', progress: 0, version: '' },
    dock: patch.dock === undefined ? dock(true) : patch.dock,
    textService: initialTextService,
  };
}

window.echoBuddy = bridge();

const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { App } = await import('../src/main');

async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function click(element: Element) { await act(async () => { (element as HTMLElement).click(); }); await settle(); }
function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const buttons = [...root.querySelectorAll('button')];
  const compact = label.replace(/\s+/g, '');
  const found = buttons.find(item => item.getAttribute('aria-label') === label)
    ?? buttons.find(item => item.textContent?.replace(/\s+/g, '') === compact);
  assert.ok(found, label);
  return found as HTMLButtonElement;
}
function settingsPanel() { return document.getElementById('settings-panel'); }
function settingsOpen() {
  const panel = settingsPanel();
  const gear = document.querySelector<HTMLButtonElement>('button[aria-label="设置"]');
  return panel !== null && !panel.hasAttribute('inert') && gear?.getAttribute('aria-expanded') === 'true'
    && panel.querySelector('.inline-settings') !== null;
}
async function mount(value: DesktopSnapshot) {
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(App, value)); });
  await settle();
  return {
    async render(next: DesktopSnapshot) {
      await act(async () => { root.render(createElement(App, next)); });
      await settle();
    },
    async unmount() { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
function opened(value: DesktopSnapshot, expandedWidth?: number): DesktopSnapshot {
  if (!value.dock) return value;
  return { ...value, dock: dock(false, expandedWidth ?? value.dock.layout.expanded.width) };
}

async function expandFrom(view: Awaited<ReturnType<typeof mount>>, value: DesktopSnapshot, control: string, expandedWidth?: number) {
  await click(button(control));
  const next = opened(value, expandedWidth);
  await view.render(next);
  return next;
}

function assertDropdown(open: boolean) {
  assert.equal(settingsOpen(), open);
  assert.equal(document.querySelector('.settings-window, .settings-sidebar'), null);
  assert.deepEqual(calls.settings, []);
}

const css = readFileSync(new URL('../src/widget/widget.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');
function rule(selector: string): string {
  const body = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1];
  assert.ok(body, selector);
  return body;
}

test('reboot notice waits for idle and the settings close button dismisses the entire reminder', async () => {
  const value = snapshot({ dock: dock(false) });
  value.update.reboot = 'notice';
  const dismissed: string[] = [];
  const previous = window.echoBuddy.dismissReboot;
  window.echoBuddy.dismissReboot = async target => { dismissed.push(target); };
  const view = await mount({ ...value, dictation: { ...value.dictation, pending: '待写入' } });
  try {
    assert.equal(document.querySelector('.reboot-notice'), null);
    await view.render(value);
    await click(button('知道了'));
    assert.deepEqual(dismissed, ['notice']);
    await view.render({ ...value, update: { ...value.update, reboot: 'card' } });
    assert.equal(document.querySelector('.reboot-notice'), null);
    await click(button('设置'));
    assert.match(settingsPanel()!.textContent!, /需要重启电脑/);
    await click(button('关闭本次重启提醒'));
    assert.deepEqual(dismissed, ['notice', 'card']);
    await view.render({ ...value, update: { ...value.update, reboot: undefined } });
    assert.doesNotMatch(settingsPanel()!.textContent!, /需要重启电脑/);
  } finally {
    window.echoBuddy.dismissReboot = previous;
    await view.unmount();
  }
});

test('idle expand from the collapsed bar opens the overlay settings dropdown', async () => {
  resetCalls();
  const collapsed = snapshot();
  const view = await mount(collapsed);
  try {
    assert.equal(settingsPanel(), null);
    await expandFrom(view, collapsed, '展开 EchoBuddy');
    assert.equal(calls.expand, 1);
    assert.equal(calls.toggles, 0);
    assertDropdown(true);
    const panel = settingsPanel();
    assert.ok(panel);
    assert.equal(panel.closest('.shell') !== null, true);
    assert.match(panel.textContent ?? '', /语音功能/);
    assert.match(panel.textContent ?? '', /写入时机/);
    assert.ok(panel.querySelector('[aria-label="文字处理"]'));
    assert.equal(button('更多设置', panel).textContent?.includes('更多设置'), true);
    const shell = document.querySelector('.shell') as HTMLElement;
    assert.equal(shell.style.getPropertyValue('--panel-room'), '640px');
    assert.equal(shell.style.getPropertyValue('--panel-inset'), '12px');
    assert.ok(calls.heights.some(height => height > 200));
    assert.equal(calls.panels.includes(true), true);
    await click(button('更多设置', panel));
    assert.deepEqual(calls.settings, ['voice']);
    assert.equal(settingsOpen(), false);
  } finally { await view.unmount(); }
});

test('settings stays closed while the expand animation is clipping the shell, then opens once it settles', async () => {
  resetCalls();
  const collapsed = snapshot();
  const view = await mount(collapsed);
  try {
    await click(button('展开 EchoBuddy'));
    assert.equal(calls.expand, 1);
    const moving = snapshot({ dock: { ...dock(false), motion: 7 } });
    await view.render(moving);
    assert.equal(settingsOpen(), false);
    assert.deepEqual(calls.heights, []);
    await view.render(snapshot({ dock: dock(false) }));
    assertDropdown(true);
    assert.ok(calls.heights.some(height => height > 200));
  } finally { await view.unmount(); }
});

test('the collapsed arrow opens the same settings dropdown', async () => {
  resetCalls();
  const collapsed = snapshot();
  const view = await mount(collapsed);
  try {
    await expandFrom(view, collapsed, '展开完整浮窗');
    assert.equal(calls.expand, 1);
    assertDropdown(true);
  } finally { await view.unmount(); }
});

test('idle expand opens settings again after the dropdown was collapsed away, and after another pane was open', async () => {
  resetCalls();
  const expanded = snapshot({ dock: dock(false) });
  const view = await mount(expanded);
  try {
    await click(button('设置'));
    assertDropdown(true);
    assert.equal(calls.expand, 0);
    await view.render(snapshot({ dock: dock(true) }));
    assert.equal(settingsPanel(), null);
    await expandFrom(view, snapshot({ dock: dock(true) }), '展开 EchoBuddy');
    assert.equal(calls.expand, 1);
    assertDropdown(true);
    await click(button('设置'));
    assert.equal(settingsOpen(), false);
    await click(button('设置'));
    assertDropdown(true);
    assert.equal(calls.expand, 1);
  } finally { await view.unmount(); }
});

test('idle expand prefers settings over a transcript pane that was open before collapse', async () => {
  resetCalls();
  const collapsed = snapshot({ dock: dock(true), pending: '还未写入的句子', reveal: 1 });
  const view = await mount(collapsed);
  try {
    await expandFrom(view, collapsed, '展开完整浮窗');
    assertDropdown(true);
    assert.equal(document.getElementById('transcript-panel')?.hasAttribute('inert'), true);
  } finally { await view.unmount(); }
});

test('expanding while recording, dictating, or in another session does not auto-open settings', async () => {
  const cases: Array<[string, DesktopSnapshot]> = [
    ['dictation preparing', snapshot({ phase: 'preparing' })],
    ['dictation recording', snapshot({ phase: 'recording' })],
    ['dictation finishing', snapshot({ phase: 'finishing' })],
    ['meeting preparing', snapshot({ meeting: { phase: 'preparing' } })],
    ['meeting recording', snapshot({ meeting: { phase: 'recording', sources: ['microphone'] } })],
    ['meeting saving', snapshot({ meeting: { phase: 'saving' } })],
  ];
  for (const [label, collapsed] of cases) {
    resetCalls();
    const view = await mount(collapsed);
    try {
      assert.equal([...document.querySelectorAll('button')].some(item => item.getAttribute('aria-label') === '展开完整浮窗'), false, label);
      await expandFrom(view, collapsed, '展开 EchoBuddy');
      assert.equal(calls.expand, 1, label);
      assert.equal(calls.toggles, 0, label);
      assertDropdown(false);
      assert.equal(calls.panels.includes(true), false, label);
      await click(button('设置'));
      assert.equal(settingsOpen(), true, label);
      assert.equal(calls.expand, 1, label);
      assert.deepEqual(calls.settings, [], label);
    } finally { await view.unmount(); }
  }
});

test('expanding during voice edit does not auto-open settings', async () => {
  resetCalls();
  const collapsed = snapshot({ textMode: 'edit' });
  const view = await mount(collapsed);
  try {
    await act(async () => {
      const active: VoiceEditState = { ...initialVoiceEdit, status: 'selecting' };
      editListeners.forEach(listener => listener(active));
    });
    await settle();
    await expandFrom(view, collapsed, '展开 EchoBuddy');
    assert.equal(calls.expand, 1);
    assertDropdown(false);
    await click(button('设置'));
    assert.equal(settingsOpen(), true);
    assert.equal(calls.expand, 1);
  } finally { await view.unmount(); }
});

test('the gear still toggles settings when the overlay is already expanded, including away from a screen edge', async () => {
  for (const [label, value] of [
    ['docked', snapshot({ dock: dock(false) })],
    ['floating', snapshot({ dock: null })],
    ['narrow docked', snapshot({ dock: dock(false, 220) })],
  ] as const) {
    resetCalls();
    const view = await mount(value);
    try {
      assert.equal(document.querySelector('.edge-dock'), null, label);
      await click(button('设置'));
      assertDropdown(true);
      const shell = document.querySelector('.shell') as HTMLElement;
      assert.equal(shell.style.getPropertyValue('--panel-room'), '640px', label);
      assert.equal(settingsPanel()?.closest('.shell'), shell, label);
      await click(button('设置'));
      assert.equal(settingsOpen(), false, label);
      assert.equal(calls.expand, 0, label);
      assert.deepEqual(calls.settings, [], label);
    } finally { await view.unmount(); }
  }
});

test('a narrow expanded overlay keeps the settings dropdown inside the shell without a horizontal scroll mode', async () => {
  resetCalls();
  const collapsed = snapshot({ dock: dock(true, 220) });
  const view = await mount(collapsed);
  try {
    await expandFrom(view, collapsed, '展开 EchoBuddy', 220);
    assertDropdown(true);
    const shell = document.querySelector('.shell') as HTMLElement;
    const overlay = document.querySelector('.overlay') as HTMLElement;
    assert.equal(overlay.style.getPropertyValue('--dock-expanded-width'), '220px');
    assert.equal(settingsPanel()?.closest('.shell'), shell);
    assert.equal(button('更多设置').disabled, false);
    assert.equal(button('原文').disabled, false);
    assert.equal(button('整句写入').disabled, false);
  } finally { await view.unmount(); }

  const guarded = rule('.shell .inline-settings');
  assert.match(guarded, /min-width:\s*0/);
  assert.match(guarded, /max-width:\s*100%/);
  assert.match(guarded, /overflow-x:\s*hidden/);
  assert.equal(/overflow-x:\s*(auto|scroll)/.test(guarded), false);
  assert.equal(/overflow-y/.test(guarded), false);
  const rows = rule('.shell .inline-settings :is(.settings-inline-row, .row)');
  assert.match(rows, /flex-wrap:\s*wrap/);
  assert.match(rows, /min-width:\s*0/);
  assert.match(rows, /max-width:\s*100%/);
  assert.match(css, /\.shell \.inline-settings \.segmented-options > :is\(label, button\)[^{]*\{[^}]*max-width:\s*100%/);
  assert.match(css, /\.shell \.inline-settings :is\(\.update-action, \.inline-feedback-button\)[^{]*\{[^}]*max-width:\s*100%/);
  assert.match(rule('.panel'), /overflow:\s*auto/);
  assert.match(rule('.panel'), /max-height:\s*350px/);
  assert.match(rule('.shell'), /overflow:\s*hidden/);
  assert.match(rule('.shell'), /var\(--panel-room/);
  assert.match(css, /body\s*\{[^}]*overflow:\s*hidden/);
});

test('the approved task selector separates voice editing from the three dictation outputs', async () => {
  resetCalls();
  const view = await mount(snapshot({ dock: null }));
  try {
    await click(button('设置'));
    const panel = settingsPanel()!;
    assert.deepEqual([...panel.querySelectorAll('.recording-mode-options label span')].map(item => item.textContent), ['听写', '会议', '改稿']);
    assert.deepEqual([...panel.querySelectorAll('.text-mode-options button')].map(item => item.textContent), ['原文', '润色', '翻译']);
    assert.deepEqual([...panel.querySelectorAll('h3')].map(item => item.textContent), ['语音模式', '文字处理', '写入时机']);
    await click(panel.querySelector('input[value="edit"]')!);
    assert.deepEqual(calls.textModes, ['edit']);
    assert.deepEqual(calls.recordingModes, []);
    await view.render(snapshot({ dock: null, textMode: 'edit' }));
    assert.equal(panel.querySelector('.text-mode-options'), null);
    assert.match(panel.textContent ?? '', /选中文字后，说出修改要求/);
    await click(panel.querySelector('input[value="dictation"]')!);
    assert.deepEqual(calls.recordingModes, ['dictation']);
  } finally { await view.unmount(); }
});

test('each task exposes only its relevant settings and preserves the original writing labels', async () => {
  const cases = [
    { textMode: 'original', recordingMode: 'dictation', writing: true, translation: false, sources: false, outputs: true, description: '按识别原文写入' },
    { textMode: 'tidy', recordingMode: 'dictation', writing: false, translation: false, sources: false, outputs: true, description: '停录后AI润色并写入，保留原意' },
    { textMode: 'translate', recordingMode: 'dictation', writing: false, translation: true, sources: false, outputs: true, description: '停录后翻译为目标语言并写入' },
    { textMode: 'edit', recordingMode: 'dictation', writing: false, translation: false, sources: false, outputs: false, description: null },
    { textMode: 'edit', recordingMode: 'meeting', writing: false, translation: false, sources: true, outputs: false, description: null },
  ] as const;
  for (const item of cases) {
    resetCalls();
    const value = snapshot({ dock: null, textMode: item.textMode, recordingMode: item.recordingMode });
    value.textService = { ...initialTextService, configured: true, model: 'fixture' };
    const view = await mount(value);
    try {
      await click(button('设置'));
      const panel = settingsPanel()!;
      assert.equal(panel.textContent?.includes('写入时机'), item.writing, item.textMode);
      assert.equal(panel.querySelector('.text-language') !== null, item.translation, item.textMode);
      assert.equal(panel.querySelector('.meeting-source-options') !== null, item.sources, item.recordingMode);
      assert.equal(panel.querySelector('.text-mode-options') !== null, item.outputs, item.textMode);
      const headings = [...panel.querySelectorAll('h3')].map(heading => heading.textContent);
      assert.equal(headings.includes('语音模式'), true, item.recordingMode);
      assert.equal(headings.includes('文字处理'), item.outputs, item.textMode);
      if (item.writing) {
        assert.equal(button('流式输入', panel).disabled, false);
        assert.equal(button('整句写入', panel).disabled, false);
      }
      assert.equal(panel.querySelector('.text-processing-options > .text-hint')?.textContent ?? null, item.description);
      assert.equal(panel.querySelector('.text-translation-options > .text-hint'), null);
      if (item.sources) assert.match(panel.textContent ?? '', /录音保存在会议记录中/);
    } finally { await view.unmount(); }
  }
});

test('selecting an idle edit task ignores a stale reveal from the previous edit', async () => {
  resetCalls();
  const view = await mount(snapshot({ dock: null }));
  try {
    await click(button('设置'));
    await act(async () => { editListeners.forEach(listener => listener({ ...initialVoiceEdit, reveal: 7 })); });
    await view.render(snapshot({ dock: null, textMode: 'edit' }));
    assertDropdown(true);
    assert.match(settingsPanel()?.textContent ?? '', /选中文字后，说出修改要求/);
  } finally { await view.unmount(); }
});

test('a completed one-off translation stays reviewable after restoring the selected meeting or edit task', async () => {
  for (const previous of [
    { recordingMode: 'meeting', textMode: 'original', microphone: '开始会议录音' },
    { recordingMode: 'dictation', textMode: 'edit', microphone: '开始语音改稿' },
  ] as const) {
    resetCalls();
    const value = snapshot({ dock: null, textMode: 'translate', reveal: 3 });
    value.dictation.textResult = { mode: 'translate', status: 'done', original: '测试原文。', text: 'Translated test.', usedOriginal: false, written: true, uncertain: false };
    const view = await mount(value);
    try {
      const restored = { ...value, preferences: { ...value.preferences, recordingMode: previous.recordingMode, textMode: previous.textMode } };
      await view.render(restored);
      assert.equal(document.getElementById('transcript-panel')?.hasAttribute('inert'), false);
      assert.equal(document.querySelector('.text-result-body')?.textContent, 'Translated test.');
      assert.equal(button(previous.microphone).disabled, false);
      await view.render({ ...restored, meeting: { ...initialMeetingCapture, phase: 'recording', startedAt: Date.now() } });
      assert.equal(document.getElementById('transcript-panel')?.hasAttribute('inert'), true);
    } finally { await view.unmount(); }
  }
});

test('an applied edit remains visible for copying while the microphone restores its previous task', async () => {
  resetCalls();
  const value = snapshot({ dock: null, textMode: 'edit' });
  const view = await mount(value);
  const result = { ...initialVoiceEdit, status: 'ready' as const, original: '测试原文。', result: '修改后的正文。', canReplace: true, reveal: 2 };
  try {
    await act(async () => { editListeners.forEach(listener => listener(result)); });
    await settle();
    await act(async () => { editListeners.forEach(listener => listener({ ...result, status: 'applied', canReplace: false, message: '已替换原选区。', reveal: 3 })); });
    await view.render({ ...value, preferences: { ...value.preferences, recordingMode: 'meeting', textMode: 'original' } });
    assert.equal(document.getElementById('transcript-panel')?.hasAttribute('inert'), false);
    assert.equal(document.querySelector('.voice-edit .edit-text')?.textContent, '修改后的正文。');
    assert.equal(button('复制结果').disabled, false);
    assert.equal(button('开始会议录音').disabled, false);
    assert.equal(document.querySelector('.voice-edit .edit-status')?.textContent, '已替换');
    assert.equal(document.querySelector('.voice-edit .edit-message'), null);
    await click(button('结束本次改稿'));
    assert.equal(document.getElementById('transcript-panel')?.hasAttribute('inert'), true);
  } finally { await view.unmount(); }
});

async function publishEdit(state: VoiceEditState) {
  await act(async () => { editListeners.forEach(listener => listener(state)); });
  await settle();
}

test('edit results collapse the original and instruction without changing the displayed draft', async () => {
  resetCalls();
  const view = await mount(snapshot({ dock: null, textMode: 'edit' }));
  const ready = { ...initialVoiceEdit, status: 'ready' as const, original: '需要修改的原文', result: '修改后的正文', instruction: '简短一点', rounds: 1, canReplace: true, canContinue: true, reveal: 2 };
  try {
    await publishEdit(ready);
    assert.equal(document.querySelector('.edit-heading strong')?.textContent, '改稿结果');
    assert.equal(document.querySelector('.edit-status')?.textContent, '待替换');
    assert.equal(document.querySelector('.edit-text')?.textContent, ready.result);
    assert.equal(document.querySelector('.voice-edit [role="tablist"], .edit-rounds, .edit-instruction'), null);
    assert.equal(document.querySelector('.edit-detail-content')?.hasAttribute('hidden'), true);
    assert.equal(button('查看原文与要求').getAttribute('aria-expanded'), 'false');
    assert.deepEqual([...document.querySelectorAll('.edit-actions button')].map(item => item.textContent), ['替换原文', '继续修改']);
    assert.equal(document.querySelector('.edit-message'), null);

    await click(button('查看原文与要求'));
    const toggle = document.querySelector('.edit-details-toggle')!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(document.getElementById(toggle.getAttribute('aria-controls')!)?.hasAttribute('hidden'), false);
    assert.deepEqual([...document.querySelectorAll('.edit-detail-content dd')].map(item => item.textContent), [ready.original, ready.instruction]);
    assert.equal(document.querySelector('.edit-text')?.textContent, ready.result);
    assert.deepEqual(calls.editActions, []);
    await click(toggle);
    assert.equal(document.querySelector('.edit-detail-content')?.hasAttribute('hidden'), true);

    await click(button('查看原文与要求'));
    await publishEdit({ ...ready, result: '第二版正文', instruction: '更正式', rounds: 2, reveal: 3 });
    assert.equal(document.querySelector('.edit-detail-content')?.hasAttribute('hidden'), true);
    assert.equal(document.querySelector('.edit-text')?.textContent, '第二版正文');
    await click(button('查看原文与要求'));
    assert.equal(document.querySelector('.edit-detail-content dd:last-child')?.textContent, '更正式');
  } finally { await view.unmount(); }
});

test('the copy icon copies the result and the two primary edit actions keep their original handlers', async () => {
  resetCalls();
  const view = await mount(snapshot({ dock: null, textMode: 'edit' }));
  try {
    await publishEdit({ ...initialVoiceEdit, status: 'ready', original: '原文', result: '结果', rounds: 1, canReplace: true, canContinue: true, reveal: 2 });
    const copy = button('复制结果');
    assert.equal(copy.textContent, '');
    assert.equal(copy.title, '复制结果');
    await click(copy);
    assert.deepEqual(calls.editActions, ['copy-result']);
    await click(button('继续修改'));
    assert.equal(calls.toggles, 1);
    await click(button('替换原文'));
    assert.deepEqual(calls.editActions, ['copy-result', 'apply']);
    await publishEdit({ ...initialVoiceEdit, status: 'applying', original: '原文', result: '结果', reveal: 3 });
    assert.equal(button('复制结果').disabled, true);
    assert.equal(button('结束本次改稿').disabled, true);
  } finally { await view.unmount(); }
});

test('copy-only, changed-selection and failed-generation notices remain visible in the simplified edit panel', async () => {
  resetCalls();
  const view = await mount(snapshot({ dock: null, textMode: 'edit' }));
  const ready = { ...initialVoiceEdit, status: 'ready' as const, original: '原文', result: '保留的结果', rounds: 1, reveal: 2 };
  try {
    for (const message of ['当前选区仅支持读取，请复制后手动替换', '原选区已变化，未替换', '无法确认是否已替换，请先核对原文']) {
      await publishEdit({ ...ready, status: message.startsWith('无法') ? 'uncertain' : 'ready', message });
      assert.equal(document.querySelector('.edit-message')?.textContent, message);
      assert.equal(document.querySelector('.edit-actions'), null);
      assert.equal(button('复制结果').disabled, false);
      await click(button('复制结果'));
    }
    assert.deepEqual(calls.editActions, ['copy-result', 'copy-result', 'copy-result']);
    await publishEdit({ ...ready, canReplace: true, canContinue: true, canRetry: true, message: '网络失败，上一版结果已保留' });
    assert.equal(document.querySelector('.edit-message')?.textContent, '网络失败，上一版结果已保留');
    assert.equal(document.querySelector('.edit-text')?.textContent, ready.result);
    await click(button('重试本次改稿'));
    assert.equal(calls.editActions.at(-1), 'retry');
    assert.deepEqual([...document.querySelectorAll('.edit-actions button')].map(item => item.textContent), ['替换原文', '继续修改']);
    await publishEdit({ ...ready, status: 'generating' });
    await click(button('取消生成'));
    assert.equal(calls.editActions.at(-1), 'cancel');
  } finally { await view.unmount(); }
});
