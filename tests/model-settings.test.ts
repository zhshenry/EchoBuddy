import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import { initialMeetingCapture, type MeetingLine, type MeetingRecord } from '../shared/meeting-contracts';
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, SHORTCUT_NAMES, resolveSettingsPage, type DesktopBridge, type DesktopSnapshot, type SettingsDestination, type SettingsPage, type ShortcutAction } from '../shared/desktop';
import { MODEL_PAGE_DESCRIPTION, MODEL_PROMPT_BODY, MODEL_PROMPT_CONFIGURE, MODEL_PROMPT_ORIGINAL, MODEL_PROMPT_TITLE, initialTextService, modelPromptResult, shouldHoldShortDictation, type ModelPromptAction, type TextServiceDraft, type TextServiceState } from '../shared/text-processing';
import { initialVoiceEdit } from '../shared/voice-edit';
import { initialWordLearning } from '../shared/word-learning';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';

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
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageListeners = new Set<(destination: SettingsDestination) => void>();
const modelListeners = new Set<() => void>();
const calls = { settings: [] as SettingsPage[], prompts: [] as ModelPromptAction[], toggles: 0, dismissed: 0, tested: [] as TextServiceDraft[], saved: [] as TextServiceDraft[], modes: [] as string[],
  automatic: [] as boolean[], automaticSaved: true, checks: 0,
  shortcutBegins: [] as ShortcutAction[], shortcutFinishes: [] as (string | undefined)[], shortcutAllowed: false, shortcutError: null as string | null, settingsClosed: 0 };

function bridge(): DesktopBridge {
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
      service: async () => initialTextService,
      saveService: async draft => { calls.saved.push(draft); return { ...initialTextService, ...draft, protocol: draft.protocol ?? 'openai-chat', hasKey: !!draft.apiKey, configured: !!draft.baseUrl && !!draft.model, message: '' }; },
      testService: async draft => { calls.tested.push(draft); return { ok: true, message: '连接成功，可用于文字整理、翻译和会议摘要。' }; },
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
    resize: async () => ({ room: 400, inset: 0 }), expandOverlay: async () => {}, dragCompact: () => {}, finishDockMotion: () => {},
    setOverlayPanelOpen: async () => {}, toggleLanguagePanel: async () => {}, closeLanguagePanel: async () => {},
    openSettings: async page => {
      const resolved = resolveSettingsPage(page);
      calls.settings.push(resolved);
      pageListeners.forEach(listener => listener({ page: resolved }));
    },
    answerModelPrompt: async action => { calls.prompts.push(action); },
    dismissModelPrompt: async () => { calls.dismissed += 1; },
    onModelRequired: callback => { modelListeners.add(callback); return () => modelListeners.delete(callback); },
    settingsDestination: async () => ({ page: 'voice' }),
    minimizeSettings: async () => {}, closeSettings: async () => { calls.settingsClosed++; },
    hotwords: async () => [], saveHotword: async word => ({ hotwords: [word] }), deleteHotword: async () => ({ hotwords: [] }),
    voiceprints: async () => [], renameVoiceprint: async () => [], beginSpeakerCapture: async () => null, finishSpeakerCapture: async () => ({ type: 'enrollment', samples: 0, saved: false }),
    cancelSpeakerCapture: async () => {}, deleteVoiceprint: async () => [],
    setRecordingMode: async () => {}, toggleMeetingSource: async () => {}, setWriteTiming: async () => {},
    setTextMode: async mode => { calls.modes.push(mode); }, setTranslationLanguage: async () => {}, setDockOnEdge: async () => {}, toggleLanguage: async () => {},
    setAvatar: async () => true, beginShortcut: async action => { calls.shortcutBegins.push(action); return calls.shortcutAllowed; },
    finishShortcut: async shortcut => { calls.shortcutFinishes.push(shortcut); return calls.shortcutError; },
    confirmShortcut: async () => null, recheckShortcuts: async () => [],
    checkUpdate: async () => { calls.checks++; }, setAutomaticUpdates: async value => { calls.automatic.push(value); return calls.automaticSaved; },
    setPrereleaseUpdates: async () => false, installUpdate: async () => false, releases: async () => {},
    dismissReboot: async () => {},
    onDictation: () => unsubscribe, onMeetingCapture: () => unsubscribe, onMeetingLibrary: () => unsubscribe, onPreferences: () => unsubscribe,
    onLanguagePanel: () => unsubscribe, onSettingsPage: callback => { pageListeners.add(callback); return () => pageListeners.delete(callback); },
    onSettingsDragRefresh: () => unsubscribe, onUpdate: () => unsubscribe, onOverlayDock: () => unsubscribe, onOverlayPointer: () => unsubscribe,
    onShortcutCancelled: () => unsubscribe, onShortcutResult: () => unsubscribe,
  };
}

function preferences(textMode: DesktopSnapshot['preferences']['textMode'] = 'tidy'): DesktopSnapshot['preferences'] {
  return {
    avatar: 'drop:coral', shortcuts: { ...DEFAULT_SHORTCUTS }, shortcutActive: { original: true, tidy: false, translate: false, meeting: true, edit: false },
    recordingMode: 'dictation', writeTiming: 'sentence', meetingSources: ['microphone'], languages: [...RECOGNITION_LANGUAGES], dockOnEdge: true,
    textMode, translationLanguage: 'en',
  };
}
function service(patch: Partial<TextServiceState> = {}): TextServiceState {
  return { ...initialTextService, ...patch };
}
function snapshot(textMode: DesktopSnapshot['preferences']['textMode'] = 'tidy', configured = false): DesktopSnapshot {
  return {
    dictation: { phase: 'idle', sessionId: null, recordingStartedAt: null, hotwordsActive: false, pending: '', message: '', reveal: 0, clearRevision: 0 },
    meeting: initialMeetingCapture, preferences: preferences(textMode),
    update: { current: '0.3.3-rc.3', enabled: false, autoUpdate: true, allowPrerelease: false, phase: 'idle', message: '', progress: 0, version: '' },
    dock: null, textService: service({ configured, hasKey: configured, model: configured ? 'ready-model' : '', baseUrl: configured ? 'https://models.example/v1' : '' }),
  };
}
window.echoBuddy = bridge();

const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SettingsWindow } = await import('../src/widget/SettingsWindow');
const { App } = await import('../src/main');
const { MeetingSummary } = await import('../src/widget/MeetingSummary');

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
async function mount(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await settle();
  return { async unmount() { await act(async () => { root.unmount(); }); host.remove(); } };
}
function fill(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  assert.ok(setter);
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const css = readFileSync(new URL('../src/widget/widget.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');
function rule(selector: string): string {
  const body = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1];
  assert.ok(body, selector);
  return body;
}

test('shortcut settings show five fixed tasks without a general dictation or advanced group', async () => {
  const value = snapshot('original');
  const view = await mount(createElement(SettingsWindow, value));
  try {
    await click(button('快捷键'));
    assert.equal(document.querySelector('details'), null);
    assert.deepEqual([...document.querySelectorAll('.shortcut-row h3')].map(item => item.textContent), ['原文听写', '润色听写', '翻译听写', '会议录音', '语音改稿']);
    assert.equal(document.querySelector('[aria-label="修改听写快捷键"]'), null);
    assert.equal(document.querySelector('[aria-label="修改唤出浮窗快捷键"]'), null);
    for (const action of SHORTCUT_ACTIONS) assert.equal(button('修改' + SHORTCUT_NAMES[action] + '快捷键').disabled, false);
    assert.equal([...document.querySelectorAll('.key-button')].filter(item => item.textContent?.includes('未设置')).length, 3);
    assert.equal(document.querySelectorAll('.shortcut-error').length, 0);
    assert.equal(document.querySelectorAll('.shortcut-clear').length, 0);
    assert.match(document.querySelector('.shortcut-intro')?.textContent ?? '', /执行固定任务.*再按同一个停止/);
  } finally { await view.unmount(); }
});

test('fixed task bindings stay visible and occupied keys are reported in their own rows', async () => {
  const value = snapshot('original');
  value.preferences.shortcuts.original = 'F8'; value.preferences.shortcutActive.original = true;
  value.preferences.shortcuts.translate = 'F9'; value.preferences.shortcutActive.translate = false;
  const view = await mount(createElement(SettingsWindow, value));
  try {
    await click(button('快捷键'));
    assert.equal(document.querySelectorAll('.shortcut-error').length, 1);
    const row = button('修改翻译听写快捷键').closest('.shortcut-row')!;
    assert.match(row.querySelector('.shortcut-error')?.textContent ?? '', /已被占用/);
    assert.match(button('修改原文听写快捷键').textContent ?? '', /F8/);
    assert.match(button('修改翻译听写快捷键').textContent ?? '', /F9/);
  } finally { await view.unmount(); }
});

test('the microphone tooltip shows only the current fixed task binding', async () => {
  const value = snapshot('translate', true);
  let view = await mount(createElement(App, value));
  try {
    assert.equal(button('开始听写').title, '开始听写');
    await view.unmount();
    value.preferences.shortcuts.translate = 'F9'; value.preferences.shortcutActive.translate = true;
    view = await mount(createElement(App, value));
    assert.equal(button('开始听写').title, '开始听写 · F9');
  } finally { await view.unmount(); }
});

test('task shortcut recording captures the requested action, reports conflicts, and Escape cancels without closing settings', async () => {
  calls.shortcutAllowed = true; calls.shortcutError = '此快捷键已用于「原文听写」，请选择其他组合键。';
  const view = await mount(createElement(SettingsWindow, snapshot('original')));
  try {
    await click(button('快捷键'));
    calls.shortcutBegins.length = 0; calls.shortcutFinishes.length = 0;
    await click(button('修改翻译听写快捷键'));
    assert.equal(button('修改翻译听写快捷键').getAttribute('aria-pressed'), 'true');
    assert.equal(button('修改语音改稿快捷键').disabled, true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true, bubbles: true })); });
    await settle();
    assert.deepEqual(calls.shortcutBegins, ['translate']);
    assert.deepEqual(calls.shortcutFinishes, ['Ctrl+Shift+T']);
    assert.match(document.querySelector('.shortcut-error')?.textContent ?? '', /已用于「原文听写」/);
    assert.match(button('修改翻译听写快捷键').textContent ?? '', /未设置/);

    calls.shortcutError = null;
    await click(button('修改语音改稿快捷键'));
    const closed = calls.settingsClosed;
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
    await settle();
    assert.deepEqual(calls.shortcutBegins, ['translate', 'edit']);
    assert.equal(calls.shortcutFinishes.at(-1), undefined);
    assert.equal(button('修改语音改稿快捷键').getAttribute('aria-pressed'), 'false');
    assert.equal(calls.settingsClosed, closed);
  } finally { calls.shortcutAllowed = false; calls.shortcutError = null; await view.unmount(); }
});

test('optional shortcuts can be cleared, and recording locks every shortcut editor', async () => {
  calls.shortcutAllowed = true;
  const value = snapshot('original');
  value.preferences.shortcuts.edit = 'F8'; value.preferences.shortcutActive.edit = true;
  let view = await mount(createElement(SettingsWindow, value));
  try {
    await click(button('快捷键'));
    calls.shortcutBegins.length = 0; calls.shortcutFinishes.length = 0;
    await click(button('清除语音改稿快捷键'));
    assert.deepEqual(calls.shortcutBegins, ['edit']);
    assert.deepEqual(calls.shortcutFinishes, ['']);
    assert.equal(document.querySelector('[aria-label="清除原文听写快捷键"]'), null);
    await view.unmount();
    value.dictation.phase = 'recording';
    view = await mount(createElement(SettingsWindow, value));
    await click(button('快捷键'));
    for (const action of SHORTCUT_ACTIONS) assert.equal(button('修改' + SHORTCUT_NAMES[action] + '快捷键').disabled, true);
    assert.equal(button('清除语音改稿快捷键').disabled, true);
  } finally { calls.shortcutAllowed = false; await view.unmount(); }
});

test('the updates page offers independent automatic and prerelease switches while manual checks remain available', async () => {
  calls.automatic.length = 0; calls.checks = 0;
  const value = snapshot('original');
  value.update = { ...value.update, enabled: true, autoUpdate: false, allowPrerelease: true };
  const view = await mount(createElement(SettingsWindow, value));
  try {
    await click(button('版本更新'));
    const automatic = document.querySelector<HTMLInputElement>('input[aria-label="自动更新"]')!;
    const prerelease = document.querySelector<HTMLInputElement>('input[aria-label="接收预发布更新"]')!;
    assert.ok(automatic && prerelease);
    assert.equal(automatic.checked, false);
    assert.equal(prerelease.checked, true);
    assert.match(document.body.textContent ?? '', /由你决定何时重启。关闭后仍可手动检查和更新/);
    assert.equal(button('检查更新').disabled, false);
    await click(button('检查更新'));
    assert.equal(calls.checks, 1);
    await click(automatic);
    assert.deepEqual(calls.automatic, [true]);
    assert.equal(prerelease.checked, true);
  } finally { calls.settings.length = 0; await view.unmount(); }
});

test('a failed automatic update preference save keeps the previous value and shows an error', async () => {
  calls.automatic.length = 0; calls.automaticSaved = false;
  const view = await mount(createElement(SettingsWindow, snapshot()));
  try {
    await click(button('版本更新'));
    const automatic = document.querySelector<HTMLInputElement>('input[aria-label="自动更新"]')!;
    assert.equal(automatic.checked, true);
    await click(automatic);
    assert.deepEqual(calls.automatic, [false]);
    assert.equal(automatic.checked, true);
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /无法保存更新偏好/);
    assert.equal(document.querySelector<HTMLInputElement>('input[aria-label="接收预发布更新"]')?.checked, false);
  } finally { calls.automaticSaved = true; calls.settings.length = 0; await view.unmount(); }
});

test('short dictation is held only for unconfigured tidy or translate, and the two dialog actions do not both start recording', () => {
  const held = { mode: 'dictation' as const, textMode: 'tidy' as const, configured: false, phase: 'idle' as const, voiceEditActive: false };
  assert.equal(shouldHoldShortDictation(held), true);
  assert.equal(shouldHoldShortDictation({ ...held, textMode: 'translate' }), true);
  assert.equal(shouldHoldShortDictation({ ...held, textMode: 'original' }), false);
  assert.equal(shouldHoldShortDictation({ ...held, textMode: 'edit' }), false);
  assert.equal(shouldHoldShortDictation({ ...held, configured: true }), false);
  assert.equal(shouldHoldShortDictation({ ...held, mode: 'meeting' }), false);
  assert.equal(shouldHoldShortDictation({ ...held, phase: 'recording' }), false);
  assert.equal(shouldHoldShortDictation({ ...held, phase: 'preparing' }), false);
  assert.equal(shouldHoldShortDictation({ ...held, voiceEditActive: true }), false);
  assert.deepEqual(modelPromptResult('configure'), { openSettings: 'model', textMode: null, startDictation: false });
  assert.deepEqual(modelPromptResult('original'), { openSettings: null, textMode: 'original', startDictation: true });

  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
  const toggle = main.slice(main.indexOf('function toggle('), main.indexOf('function finishShortcut'));
  assert.ok(toggle.includes('shouldHoldShortDictation'));
  assert.ok(toggle.indexOf("requested === 'meeting' ||") < toggle.indexOf('shouldHoldShortDictation'));
  assert.ok(toggle.indexOf('shouldHoldShortDictation') < toggle.lastIndexOf('dictation.toggle'));
  const answer = main.slice(main.indexOf('function answerModelPrompt'), main.indexOf("handle('dictation:toggle'"));
  assert.match(answer, /modelPromptResult\(action\)/);
  assert.match(answer, /openSettings\(result\.openSettings\)/);
  assert.match(answer, /toggle\('original'\)/);
  assert.ok(answer.indexOf('if (result.textMode && !oneOff)') < answer.indexOf("toggle('original')"));
});

test('settings keep the hotword library and model form off the voice page', async () => {
  const view = await mount(createElement(SettingsWindow, snapshot()));
  try {
    const labels = [...document.querySelectorAll('.settings-sidebar button')].map(item => item.textContent?.trim());
    assert.deepEqual(labels, ['语音', '热词库', 'AI 模型', '会议记录', '个性化', '快捷键', '版本更新', '问题反馈']);
    assert.equal(document.querySelector('#hotword-title'), null);
    assert.equal(resolveSettingsPage('hotwords'), 'hotwords');
    assert.equal(document.body.textContent?.includes('接口协议'), false);
    assert.equal(document.body.textContent?.includes(MODEL_PAGE_DESCRIPTION), false);
    assert.match(document.body.textContent ?? '', /文字处理/);
    await click(button('AI 模型'));
    assert.deepEqual(calls.settings, ['model']);
    assert.equal(document.querySelector('.settings-sidebar button[aria-current="page"]')?.textContent?.trim(), 'AI 模型');
    assert.equal(document.body.textContent?.includes('声纹库'), false);
    assert.equal(document.querySelector('#model-settings-title')?.textContent, 'AI 模型');
    assert.match(document.querySelector('.model-settings-note')?.textContent ?? '', new RegExp(MODEL_PAGE_DESCRIPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.deepEqual([...document.querySelectorAll('select[aria-label="接口协议"] option')].map(item => item.textContent), ['OpenAI Chat Completions', 'OpenAI Completions', 'Anthropic Messages']);
    assert.equal((document.querySelector('select[aria-label="接口协议"]') as HTMLSelectElement).value, 'openai-chat');
    const select = document.querySelector('select[aria-label="接口协议"]') as HTMLSelectElement;
    select.value = 'anthropic-messages';
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    const fields = [...document.querySelectorAll('.model-settings input')] as HTMLInputElement[];
    await act(async () => { fill(fields[0], 'https://api.anthropic.com/v1'); fill(fields[1], 'claude'); });
    await click(button('测试连接'));
    assert.equal(calls.tested.length, 1);
    assert.equal(calls.tested[0].protocol, 'anthropic-messages');
    assert.equal(calls.tested[0].baseUrl, 'https://api.anthropic.com/v1');
    assert.equal(calls.saved.length, 0);
    await click(button('保存'));
    assert.equal(calls.saved.length, 1);
    assert.equal(calls.saved[0].protocol, 'anthropic-messages');
    assert.equal(calls.saved[0].model, 'claude');
    await click(button('语音'));
    assert.equal(document.body.textContent?.includes('接口协议'), false);
    assert.match(document.body.textContent ?? '', /文字处理/);
  } finally { await view.unmount(); }
});

test('a saved key is edited by focusing its masked field, and an empty edit keeps the saved key', async () => {
  calls.tested.length = 0; calls.saved.length = 0;
  const saved = snapshot();
  saved.textService = service({ configured: true, hasKey: true, baseUrl: 'https://models.example/v1', model: 'ready-model', protocol: 'openai-completions' });
  const view = await mount(createElement(SettingsWindow, saved));
  try {
    await click(button('AI 模型'));
    assert.equal((document.querySelector('select[aria-label="接口协议"]') as HTMLSelectElement).value, 'openai-completions');
    const masked = document.querySelector<HTMLInputElement>('.model-key-saved input')!;
    assert.ok(masked);
    assert.equal(masked.value, '********');
    assert.equal(masked.readOnly, true);
    assert.equal(masked.getAttribute('aria-label'), '已保存的 API 密钥');
    assert.equal([...document.querySelectorAll('button')].some(item => item.textContent === '替换'), false);
    assert.equal(document.body.textContent?.includes('secret'), false);
    assert.equal(document.querySelector('.model-settings input[type="password"]'), null);
    await click(button('测试连接'));
    await click(button('保存'));
    assert.equal(calls.tested.at(-1)?.apiKey, '');
    assert.equal(calls.saved.at(-1)?.apiKey, '');
    assert.notEqual(calls.saved.at(-1)?.clearKey, true);
    await act(async () => { document.querySelector<HTMLInputElement>('.model-key-saved input')?.focus(); });
    let input = document.querySelector<HTMLInputElement>('.model-settings input[type="password"]')!;
    assert.ok(input);
    assert.equal(input.value, '');
    assert.equal(document.activeElement, input);
    assert.equal(input.placeholder, '输入新密钥，留空则保留原密钥');
    await click(button('测试连接'));
    await click(button('保存'));
    assert.equal(calls.tested.at(-1)?.apiKey, '');
    assert.equal(calls.saved.at(-1)?.apiKey, '');
    assert.notEqual(calls.saved.at(-1)?.clearKey, true);
    assert.equal(document.querySelector<HTMLInputElement>('.model-key-saved input')?.value, '********');
    await act(async () => { document.querySelector<HTMLInputElement>('.model-key-saved input')?.focus(); });
    input = document.querySelector<HTMLInputElement>('.model-settings input[type="password"]')!;
    await act(async () => { fill(input, 'replacement-test-key'); });
    await click(button('测试连接'));
    await click(button('保存'));
    assert.equal(calls.tested.at(-1)?.apiKey, 'replacement-test-key');
    assert.equal(calls.saved.at(-1)?.apiKey, 'replacement-test-key');
    assert.equal(document.querySelector<HTMLInputElement>('.model-key-saved input')?.value, '********');
    assert.equal(document.body.textContent?.includes('replacement-test-key'), false);
    await act(async () => { document.querySelector<HTMLInputElement>('.model-key-saved input')?.focus(); });
    assert.equal(document.querySelector<HTMLInputElement>('.model-settings input[type="password"]')?.value, '');
  } finally { await view.unmount(); }
});

test('clearing a saved key shows an empty field, and undo restores the mask without submitting it', async () => {
  const view = await mount(createElement(SettingsWindow, snapshot('original', true)));
  try {
    await click(button('AI 模型'));
    await click(button('清除已保存的密钥'));
    assert.equal(document.querySelector('.model-key-saved input'), null);
    assert.equal(document.querySelector<HTMLInputElement>('.model-settings input[type="password"]')?.value, '');
    await click(button('撤销清除密钥'));
    assert.equal(document.querySelector<HTMLInputElement>('.model-key-saved input')?.value, '********');
    await click(button('清除已保存的密钥'));
    await click(button('保存'));
    assert.equal(calls.saved.at(-1)?.apiKey, '');
    assert.equal(calls.saved.at(-1)?.clearKey, true);
  } finally { await view.unmount(); }
});

test('去配置 opens the AI model page, and the unconfigured prompt offers both actions without starting from the renderer', async () => {
  calls.settings.length = 0; calls.prompts.length = 0; calls.toggles = 0; calls.dismissed = 0; calls.modes.length = 0;
  const view = await mount(createElement(App, snapshot('tidy', false)));
  try {
    await click(button('设置'));
    assert.match(document.body.textContent ?? '', /尚未配置文字模型/);
    assert.equal(button('润色').getAttribute('aria-pressed'), 'true');
    await click(button('翻译'));
    assert.deepEqual(calls.modes, ['translate']);
    assert.equal(calls.toggles, 0);
    await click(button('去配置'));
    assert.deepEqual(calls.settings, ['model']);
    assert.equal(calls.toggles, 0);
    await click(button('开始听写'));
    assert.equal(calls.toggles, 1);
    calls.toggles = 0;
    assert.equal(modelListeners.size, 1);
    await act(async () => { modelListeners.forEach(listener => listener()); });
    await settle();
    const dialog = document.querySelector('.model-required-dialog');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('h3')?.textContent, MODEL_PROMPT_TITLE);
    assert.equal(dialog.querySelector('p')?.textContent, MODEL_PROMPT_BODY);
    assert.equal(button(MODEL_PROMPT_CONFIGURE, dialog).classList.contains('settings-confirm'), true);
    assert.equal(button(MODEL_PROMPT_ORIGINAL, dialog).textContent, '改用原文听写');
    await click(button(MODEL_PROMPT_CONFIGURE, dialog));
    assert.deepEqual(calls.prompts, ['configure']);
    assert.equal(calls.toggles, 0);
    assert.equal(document.querySelector('.model-required-dialog'), null);
    await act(async () => { modelListeners.forEach(listener => listener()); });
    await settle();
    await click(button(MODEL_PROMPT_ORIGINAL));
    assert.deepEqual(calls.prompts, ['configure', 'original']);
    assert.equal(calls.toggles, 0);
    await act(async () => { modelListeners.forEach(listener => listener()); });
    await settle();
    const open = document.querySelector('.model-required-dialog') as HTMLDialogElement;
    await act(async () => { open.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })); });
    await settle();
    assert.equal(calls.dismissed, 1);
    assert.equal(calls.toggles, 0);
    assert.equal(calls.prompts.length, 2);
  } finally { await view.unmount(); }
});

test('original dictation does not show the configuration prompt row, and meeting summary stays unavailable until a model is configured', async () => {
  const promptsBefore = calls.prompts.length;
  const settingsBefore = calls.settings.length;
  calls.toggles = 0;
  const original = await mount(createElement(App, snapshot('original', false)));
  try {
    await click(button('设置'));
    assert.match(document.body.textContent ?? '', /按识别原文写入/);
    assert.equal([...document.querySelectorAll('button')].some(item => item.textContent?.includes('去配置')), false);
    await click(button('开始听写'));
    assert.equal(calls.toggles, 1);
    assert.equal(calls.prompts.length, promptsBefore);
    assert.equal(calls.settings.length, settingsBefore);
  } finally { await original.unmount(); }

  const record: MeetingRecord = {
    id: 'meeting-1', title: '测试会议', createdAt: 0, sources: ['microphone'], language: 'auto',
    durationMs: 1000, processedMs: 1000, status: 'ready', warning: '', error: '',
  };
  const lines: MeetingLine[] = [{ id: 'line-1', startMs: 0, endMs: 1000, source: 'microphone', speaker: 0, text: '先不要发布。' }];
  const summary = await mount(createElement(MeetingSummary, { record, lines, service: service(), name: () => '小王', onSource: () => {} }));
  try {
    await settle();
    assert.match(document.body.textContent ?? '', /先在「更多设置 → AI 模型」配置模型。/);
    const generate = button('生成摘要');
    assert.equal(generate.disabled, true);
  } finally { await summary.unmount(); }
});

test('the model page and the confirm dialog cannot force a horizontal scroll', () => {
  for (const selector of ['.settings-content .model-settings', '.settings-content .model-settings form', '.settings-content .model-settings label', '.settings-content .model-settings .model-settings-note', '.settings-content .model-settings .model-actions', '.settings-content .model-settings .model-key-saved']) {
    const body = rule(selector);
    assert.match(body, /min-width:\s*0/);
    assert.match(body, /max-width:\s*100%/);
  }
  assert.match(rule('.settings-content .model-settings :is(input, select)'), /width:\s*100%/);
  assert.match(rule('.settings-content .model-settings :is(input, select)'), /max-width:\s*100%/);
  assert.match(rule('.settings-content .model-settings .model-actions'), /flex-wrap:\s*wrap/);
  assert.match(rule('.settings-content .model-settings .model-actions button'), /white-space:\s*normal/);
  assert.match(rule('.settings-content .model-settings .model-settings-note'), /overflow-wrap:\s*anywhere/);
  const dialog = rule('.model-required-dialog');
  assert.match(dialog, /box-sizing:\s*border-box/);
  assert.match(dialog, /max-width:\s*calc\(100vw - 32px\)/);
  assert.match(dialog, /overflow-x:\s*hidden/);
  assert.match(dialog, /overflow-wrap:\s*anywhere/);
  assert.match(rule('.model-required-dialog .settings-confirm-actions'), /flex-wrap:\s*wrap/);
  assert.match(rule('.model-required-dialog button'), /white-space:\s*normal/);
  assert.match(rule('.model-required-dialog button'), /max-width:\s*100%/);
});
