import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, nativeImage, net, protocol, safeStorage, screen, session, shell, Tray } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { autoUpdater } from 'electron-updater';
import { isBotAvatar } from '../shared/bot-avatar';
import { AVAILABLE_RECORDING_MODES, SHORTCUT_ACTIONS, resolveSettingsPage, type LanguagePanelAnchor, type Preferences, type RecordingMode, type SettingsDestination, type SettingsPage, type ShortcutAction, type ShortcutCaptureEvent, type ShortcutFinishResult, type WriteTiming } from '../shared/desktop';
import { hotwordKey, normalizeHotword, type Hotword, type HotwordChange } from '../shared/hotwords';
import { MEETING_SOURCES, type MeetingLibrary, type MeetingSource, type MeetingSpeaker } from '../shared/meeting-contracts';
import type { SpeakerCapture, VoiceprintEnrollment, VoiceprintId } from '../shared/speaker-contracts';
import { RECOGNITION_LANGUAGES, type RecognitionLanguage } from '../shared/speech-contracts';
import { Dictation } from './dictation';
import { meetingAudio } from './meeting/audio-response';
import { MeetingRecording } from './meeting/recording';
import { MeetingStore, meetingId } from './meeting/store';
import { MeetingTranscription } from './meeting/transcription';
import { createOverlay } from './overlay';
import { fitOverlay } from './overlay-position';
import { loadPreferences, savePreferences } from './preferences';
import { confirmWarningShortcut, evaluateAndApplyShortcut, recheckInactiveShortcuts, type ShortcutBindings } from './shortcut-policy';
import { watchSettingsDragRefresh } from './settings-drag-refresh';
import { SpeechEngine } from './speech/engine';
import { SpeakerSession } from './speech/speaker-session';
import { AppUpdates, releasesUrl } from './updater';
import { rebootReminder } from './reboot-reminder';
import { checkInstaller, prepareWindowsUpdate } from './update-stage';
import { WindowsInput, type ShortcutCaptureSession } from './windows-input';
import { registerFeedbackIpc } from './feedback-ipc';
import { recordFeedbackEvent } from './feedback-service';
import { modelPromptResult, shouldHoldShortDictation, TEXT_MODES, type ModelPromptAction, type TextMode, type TranslationLanguage, type TextServiceDraft } from '../shared/text-processing';
import { TextService } from './text-service';
import { MeetingSummaries, formatMeetingSummary } from './meeting/summary';
import { WordLearning } from './word-learning';
import { VoiceEdit } from './voice-edit';

const uiUrl = 'echobuddy://app/index.html';
const settingsUrl = uiUrl + '?view=settings';
const languageUrl = uiUrl + '?view=languages';
protocol.registerSchemesAsPrivileged([{ scheme: 'echobuddy', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true } }]);
app.setAppUserModelId('com.zhshenry.echobuddy');

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(start).catch(error => {
  console.error('EchoBuddy failed to start', error);
  app.quit();
});

async function start() {
  const appPath = app.getAppPath();
  let inputPath = app.isPackaged ? join(process.resourcesPath, 'echo-input.exe') : join(appPath, 'dist-native/echo-input.exe');
  if (app.isPackaged) {
    try {
      const id = readFileSync(join(process.resourcesPath, 'speech-service.id'), 'utf8').trim();
      const common = process.env.CommonProgramW6432 || process.env.CommonProgramFiles;
      if (common && /^\{[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}$/i.test(id)) {
        const broker = join(common, 'EchoBuddy Speech', id, 'echo-input.exe');
        if (existsSync(broker)) {
          inputPath = broker;
          if (!process.argv.includes('--after-user-migration') &&
              execFileSync(broker, ['--migration-needed'], { windowsHide: true, encoding: 'utf8', timeout: 3000 }).trim() === 'yes') {
            // The old uninstaller closes any running EchoBuddy.exe, including the new one.
            app.relaunch({ execPath: broker, args: ['--migrate-user'] });
            app.quit();
            return;
          }
        }
      }
    } catch { /* Unpacked builds can still use the bundled input helper. */ }
  }
  const dist = join(appPath, 'dist');
  const preload = join(__dirname, 'preload.cjs');
  const icon = join(appPath, 'assets/icon.ico');
  const preferencesPath = join(app.getPath('userData'), 'settings.json');
  const saved = loadPreferences(preferencesPath);
  let learning: WordLearning | undefined;
  const textService = new TextService(join(app.getPath('userData'), 'text-service.json'), {
    encrypt: value => safeStorage.encryptStringAsync(value),
    decrypt: async value => (await safeStorage.decryptStringAsync(value)).result,
  }, (input, init) => net.fetch(String(input), init));
  await textService.load();
  const meetingStore = new MeetingStore(join(process.env.LOCALAPPDATA || join(app.getPath('home'), 'AppData', 'Local'), 'EchoBuddy', 'Meetings'));
  function persist(): boolean {
    try { savePreferences(preferencesPath, saved); return true; }
    catch (error) { console.error('EchoBuddy preferences could not be saved', error); return false; }
  }
  function saveHotwords(hotwords: Hotword[]): HotwordChange {
    const previous = saved.hotwords;
    saved.hotwords = hotwords;
    if (persist()) { say('hotwords:state', hotwords); learning?.refresh(); return { hotwords }; }
    saved.hotwords = previous;
    return { error: '无法保存热词，请重试。' };
  }

  protocol.handle('echobuddy', request => {
    const url = new URL(request.url);
    if (url.hostname !== 'app') return new Response(null, { status: 404 });
    if (url.pathname.startsWith('/meeting-audio/')) {
      const [id, track, extra] = url.pathname.slice('/meeting-audio/'.length).split('/');
      const source = MEETING_SOURCES.find(item => track === item + '.wav');
      const file = extra === undefined && meetingId.test(id) && source && meetingStore.audioPath(id, source);
      return file ? meetingAudio(request, file) : new Response(null, { status: 404 });
    }
    if (request.method !== 'GET') return new Response(null, { status: 404 });
    let path: string;
    try { path = decodeURIComponent(url.pathname); } catch { return new Response(null, { status: 404 }); }
    const file = resolve(dist, '.' + path);
    const inside = relative(dist, file);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });

  const input = new WindowsInput(inputPath);
  const overlay = createOverlay(preload, icon, saved, (position, dock) => {
    saved.position = position;
    saved.dock = dock;
    persist();
  }, handle => input.overlayInputReady(handle));
  const { window } = overlay;
  let settingsWindow: BrowserWindow | undefined;
  registerFeedbackIpc('echobuddy', () => settingsWindow?.webContents, settingsUrl);
  let languageWindow: BrowserWindow | undefined;
  let settingsDestination: SettingsDestination = { page: 'voice' };
  const say = (channel: string, value?: unknown) => {
    for (const target of [window, settingsWindow]) {
      if (target && !target.isDestroyed()) target.webContents.send(channel, value);
    }
  };
  function restrictNavigation(target: BrowserWindow) {
    target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    target.webContents.on('will-navigate', event => event.preventDefault());
  }
  restrictNavigation(window);

  function closeLanguagePanel() { languageWindow?.close(); }
  function toggleLanguagePanel(owner: BrowserWindow, anchor: LanguagePanelAnchor, keyboard: boolean) {
    if (languageWindow) {
      const sameOwner = languageWindow.getParentWindow() === owner;
      closeLanguagePanel();
      if (sameOwner) return;
    }
    if (!owner.isVisible() || !anchor || ![anchor.left, anchor.right, anchor.top, anchor.bottom].every(Number.isFinite)) return;
    const contents = owner.webContents;
    const bounds = owner.getContentBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    const zoom = contents.getZoomFactor();
    const workRight = workArea.x + workArea.width;
    const workBottom = workArea.y + workArea.height;
    const top = Math.max(workArea.y, bounds.y + Math.floor(anchor.top * zoom));
    const bottom = Math.min(workBottom, bounds.y + Math.ceil(anchor.bottom * zoom));
    const above = top - workArea.y;
    const below = workBottom - bottom;
    const preferredHeight = Math.round(252 * zoom);
    const openBelow = below >= preferredHeight || below >= above;
    const width = Math.min(Math.round(216 * zoom), workArea.width);
    const height = Math.min(preferredHeight, openBelow ? below : above);
    if (height <= 0) return;
    // Align the card edge, allowing for its transparent horizontal padding.
    const cardRight = bounds.x + Math.round((anchor.right + 10) * zoom);
    const x = Math.max(workArea.x, Math.min(workRight - width, cardRight - width));
    const y = openBelow ? bottom : top - height;
    const tip = (bounds.x - x) / zoom + (anchor.left + anchor.right) / 2;
    const focus = owner !== window || keyboard === true && dictation.snapshot().phase === 'idle';
    const target = languageWindow = new BrowserWindow({
      parent: owner, x, y, width, height, show: false, frame: false, transparent: true,
      focusable: focus, alwaysOnTop: true, skipTaskbar: true, hasShadow: false, resizable: false,
      maximizable: false, fullscreenable: false, title: '识别语言', icon,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, zoomFactor: zoom },
    });
    restrictNavigation(target);
    const dismiss = () => { if (!target.isDestroyed()) target.close(); };
    owner.on('move', dismiss);
    owner.on('hide', dismiss);
    owner.on('minimize', dismiss);
    owner.on('close', dismiss);
    contents.on('did-start-loading', dismiss);
    target.once('ready-to-show', () => focus ? target.show() : target.showInactive());
    target.on('closed', () => {
      if (languageWindow === target) languageWindow = undefined;
      owner.off('move', dismiss);
      owner.off('hide', dismiss);
      owner.off('minimize', dismiss);
      owner.off('close', dismiss);
      if (!contents.isDestroyed()) {
        contents.off('did-start-loading', dismiss);
        if (!owner.isDestroyed()) contents.send('languages:panel-state', false);
      }
    });
    target.webContents.on('render-process-gone', dismiss);
    contents.send('languages:panel-state', true);
    void target.loadURL(`${languageUrl}&placement=${openBelow ? 'below' : 'above'}&tip=${tip}`).catch(dismiss);
  }

  function openSettings(page: SettingsPage, id?: string) {
    if (quitting) return;
    closeLanguagePanel();
    settingsDestination = { page, meetingId: id };
    if (settingsWindow) {
      if (settingsWindow.isMinimized()) settingsWindow.restore();
      settingsWindow.webContents.send('settings:page', settingsDestination);
      settingsWindow.show();
      return;
    }
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    const width = 960, height = 580;
    const bounds = fitOverlay({
      x: workArea.x + (workArea.width - width) / 2,
      y: workArea.y + (workArea.height - height) / 2,
      width, height,
    }, workArea);
    const target = settingsWindow = new BrowserWindow({
      ...bounds, show: false, frame: false, transparent: true, resizable: false,
      maximizable: false, fullscreenable: false, title: 'EchoBuddy 设置', icon,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    restrictNavigation(target);
    if (process.platform === 'win32') {
      watchSettingsDragRefresh({
        isDestroyed: () => target.isDestroyed(),
        isMinimized: () => target.isMinimized(),
        onMinimize: listener => { target.on('minimize', listener); },
        onRestore: listener => { target.on('restore', listener); },
        onShow: listener => { target.on('show', listener); },
      }, () => {
        if (!target.isDestroyed()) target.webContents.send('settings:refresh-drag');
      });
    }
    target.once('ready-to-show', () => target.show());
    target.on('blur', () => {
      if (quitting || !editing) return;
      finishShortcut();
      say('preferences:shortcut-cancelled');
    });
    target.on('minimize', () => {
      if (quitting || !editing) return;
      finishShortcut();
      say('preferences:shortcut-cancelled');
    });
    target.on('closed', () => {
      settingsWindow = undefined;
      speaker.cancel();
      if (!quitting) finishShortcut();
    });
    target.webContents.on('render-process-gone', () => target.close());
    void target.loadURL(settingsUrl + '#' + page + (id ? '/' + id : '')).catch(() => {
      if (!target.isDestroyed()) target.close();
    });
  }
  const speechDirectory = app.isPackaged ? join(process.resourcesPath, 'speech') : join(appPath, 'vendor/speech');
  const speech = new SpeechEngine(speechDirectory);
  const speaker = new SpeakerSession(speech, join(app.getPath('userData'), 'voiceprint.bin'));
  let loadingMeetings: Promise<void> | undefined;
  let libraryError = '';
  function library(): MeetingLibrary {
    const voiceprintNames = Object.fromEntries(speaker.listProfiles().map(({ id, name }) => [id, name]));
    return { records: meetingStore.list(), error: libraryError, voiceprintNames };
  }
  function publishLibrary() {
    if (settingsDestination.page === 'meetings' && settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('meeting:library', library());
    }
  }
  const transcription = new MeetingTranscription(meetingStore, new SpeechEngine(speechDirectory), () => speaker.voiceprints, publishLibrary);
  const summaries = new MeetingSummaries(meetingStore, id => transcription.detail(id), textService,
    () => Object.fromEntries(speaker.listProfiles().map(({ id, name }) => [id, name])), value => say('text:summary', value));
  function prepareMeetings(): Promise<void> {
    if (!loadingMeetings) {
      loadingMeetings = meetingStore.load().then(() => {
        libraryError = '';
        publishLibrary();
        transcription.start();
      }).catch(error => {
        loadingMeetings = undefined;
        libraryError = '无法读取本机会议记录，请检查录音文件夹。';
        publishLibrary();
        throw error;
      });
    }
    return loadingMeetings;
  }
  let modelPrompt = false;
  let task: { textMode: TextMode; writeTiming: WriteTiming } | undefined;
  const meeting = new MeetingRecording(
    app.isPackaged ? join(process.resourcesPath, 'echo-meeting.exe') : join(appPath, 'dist-native/echo-meeting.exe'),
    meetingStore, prepareMeetings,
    value => {
      const short = dictation.snapshot();
      overlay.setAttention(modelPrompt || !!(short.pending || short.message || value.message));
      say('meeting:capture', value);
    },
    () => { publishLibrary(); transcription.start(); },
  );
  function canRecord(contents: WebContents | null): boolean {
    if (!contents) return false;
    const url = contents.getURL();
    return contents === window.webContents && url === uiUrl ||
      speaker.recording && contents === settingsWindow?.webContents && url.split('#')[0] === settingsUrl;
  }
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) => {
    done(canRecord(contents) && permission === 'media' &&
      details.isMainFrame && 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio');
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    canRecord(contents) && permission === 'media' && details.mediaType === 'audio');

  const wordLearning = learning = new WordLearning(join(app.getPath('userData'), 'word-learning.json'), input,
    () => saved.hotwords, saveHotwords, value => say('learning:state', value));
  const dictation = new Dictation(speech, input, value => {
    if (value.phase === 'idle' && !modelPrompt && task?.textMode !== 'edit') clearTask();
    overlay.setAttention(modelPrompt || !!(value.pending || value.message || meeting.snapshot().message));
    say('dictation:state', value);
  }, text => clipboard.writeText(text), value => wordLearning.capture(value && {
    ...value, observable: value.observable && saved.languages.every(lang => lang === 'zh' || lang === 'en'),
  }));
  const voiceEdit = new VoiceEdit(speech, input, () => textService.snapshot(), value => {
    const applied = task?.textMode === 'edit' && value.status === 'applied';
    if (task?.textMode === 'edit' && (value.status === 'idle' || applied)) clearTask();
    overlay.setAttention(modelPrompt || value.status !== 'idle' || !!(dictation.snapshot().pending || dictation.snapshot().message || meeting.snapshot().message));
    say('edit:state', value);
  }, text => clipboard.writeText(text));
  let editing: ShortcutAction | null = null;
  let shortcutCapture: ShortcutCaptureSession | undefined;
  function stopShortcutCapture() {
    shortcutCapture?.stop();
    shortcutCapture = undefined;
  }
  const updateEnabled = app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'));
  const blocksUpdate = () => editing !== null || speaker.active || meeting.active || dictation.blocksInstall() || voiceEdit.blocksInstall();
  const reboot = app.isPackaged ? rebootReminder(process.resourcesPath, app.getPath('userData')) : undefined;
  const updateState = () => ({ ...updates.snapshot(), reboot: reboot?.status });
  const updates = new AppUpdates(app.getVersion(), updateEnabled ? autoUpdater : null, () => say('update:state', updateState()),
    blocksUpdate, saved.allowPrerelease, saved.autoUpdate, async (info, signal, disconnected) => {
      await checkInstaller(info.downloadedFile, info.sha512, signal);
      signal.throwIfAborted();
      return prepareWindowsUpdate(signal, disconnected, (token, failed) => {
        if (blocksUpdate()) { failed(); return; }
        const helper = spawn(join(process.resourcesPath, 'elevate.exe'), [info.downloadedFile, '--echo-stage=' + token],
          { windowsHide: true, detached: true, stdio: 'ignore', cwd: app.getPath('temp') });
        helper.once('error', failed).once('exit', code => { if (code !== 0) failed(); });
        helper.unref();
      }, () => app.quit());
    });

  const shortcutActive = Object.fromEntries(SHORTCUT_ACTIONS.map(action => [action, false])) as Preferences['shortcutActive'];
  let quitting = false;
  const prefs = (): Preferences => ({
    avatar: saved.avatar, shortcuts: saved.shortcuts, shortcutActive,
    recordingMode: task ? 'dictation' : saved.recordingMode, writeTiming: task?.writeTiming ?? saved.writeTiming, meetingSources: saved.meetingSources,
    textMode: task?.textMode ?? saved.textMode, translationLanguage: saved.translationLanguage,
    languages: saved.languages, dockOnEdge: saved.dockOnEdge,
  });
  function updatePreferences() {
    persist();
    publishPreferences();
  }
  function publishPreferences() {
    const value = prefs();
    say('preferences:state', value);
    languageWindow?.webContents.send('preferences:state', value);
  }
  function clearTask() {
    if (!task) return;
    task = undefined;
    publishPreferences();
  }
  function registerShortcut(action: ShortcutAction, value = saved.shortcuts[action]): boolean {
    if (!value) return false;
    try { return globalShortcut.register(value.replace('Win+', 'Super+'), () => toggle(action)); }
    catch { return false; }
  }
  function unregisterShortcut(value: string) {
    if (!value) return;
    try { globalShortcut.unregister(value.replace('Win+', 'Super+')); }
    catch { /* ignore */ }
  }
  const shortcutBindings: ShortcutBindings = {
    get shortcuts() { return saved.shortcuts; },
    shortcutActive,
    register: registerShortcut,
    unregister: unregisterShortcut,
    persist,
  };
  function registerShortcuts() {
    for (const action of SHORTCUT_ACTIONS) {
      if (!shortcutActive[action]) shortcutActive[action] = registerShortcut(action);
    }
  }
  function toggle(requested?: ShortcutAction) {
    if (quitting || editing || updates.isInstalling()) return;
    if (speaker.active) return;
    const active = meeting.active ? 'meeting' : voiceEdit.active ? 'edit' : dictation.snapshot().phase !== 'idle' ? prefs().textMode : null;
    if (requested && active && requested !== active) return;
    closeLanguagePanel();
    overlay.show();
    if (active) {
      if (active === 'meeting') meeting.stop();
      else if (voiceEdit.active) voiceEdit.toggle();
      else dictation.toggle();
      return;
    }
    clearModelPrompt();
    if (requested === 'meeting' || !requested && prefs().recordingMode === 'meeting') {
      wordLearning.capture(); voiceEdit.end(); clearTask();
      meeting.start(saved.meetingSources, saved.languages.length === 1 ? saved.languages[0] : 'auto');
      return;
    }
    const textMode = requested ?? prefs().textMode;
    const writeTiming = textMode === 'original' ? saved.writeTiming : 'sentence';
    if (textMode !== 'edit') voiceEdit.end();
    if (requested) { task = { textMode, writeTiming }; publishPreferences(); }
    const shortcut = requested && shortcutActive[requested] ? saved.shortcuts[requested] : undefined;
    if (textMode === 'edit') {
      wordLearning.capture(); voiceEdit.toggle(shortcut); return;
    }
    if (shouldHoldShortDictation({
      mode: 'dictation', textMode, configured: textService.state().configured,
      phase: dictation.snapshot().phase, voiceEditActive: voiceEdit.active,
    })) {
      modelPrompt = true;
      overlay.expand();
      if (!window.isDestroyed()) {
        window.setFocusable(true);
        window.show();
      }
      overlay.setAttention(true);
      say('dictation:model-required');
      return;
    }
    dictation.toggle(shortcut, writeTiming, saved.hotwords, textService.prepare(textMode, saved.translationLanguage,
      [...saved.hotwords.map(word => word.text), ...speaker.listProfiles().map(profile => profile.name)]),
      saved.languages);
  }
  function finishShortcut(value?: string): ShortcutFinishResult {
    stopShortcutCapture();
    const action = editing;
    if (!action) return null;
    editing = null;
    const result = evaluateAndApplyShortcut(shortcutBindings, action, value);
    registerShortcuts();
    say('preferences:state', prefs());
    return result;
  }
  registerShortcuts();

  type WindowScope = 'overlay' | 'settings' | 'both' | 'all';
  function authorizedWindow(event: IpcMainInvokeEvent, from: WindowScope): BrowserWindow {
    if (event.senderFrame === event.sender.mainFrame) {
      const url = event.senderFrame?.url;
      if (from !== 'settings' && event.sender === window.webContents && url === uiUrl) return window;
      if (from !== 'overlay' && settingsWindow && event.sender === settingsWindow.webContents &&
        url?.split('#')[0] === settingsUrl) return settingsWindow;
      if (from === 'all' && languageWindow && event.sender === languageWindow.webContents &&
        url?.startsWith(languageUrl + '&')) return languageWindow;
    }
    throw new Error('EchoBuddy 桌面接口仅用于应用窗口。');
  }

  function handle<Args extends unknown[]>(channel: string, action: (...args: Args) => unknown, from: WindowScope = 'overlay') {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args) => {
      authorizedWindow(event, from);
      return Promise.resolve().then(() => action(...args as Args)).then(value => {
        if (['dictation:toggle', 'dictation:complete', 'dictation:insert-pending', 'dictation:copy', 'meeting:stop', 'meeting:retry', 'meeting:delete', 'meeting:rename'].includes(channel)) recordFeedbackEvent({ stage: channel, status: 'completed' });
        return value;
      }, error => { recordFeedbackEvent({ stage: channel, status: 'failed', errorCode: 'OPERATION_FAILED' }); throw error; });
    });
  }
  handle('desktop:snapshot', () => ({
    dictation: dictation.snapshot(), meeting: meeting.snapshot(), update: updateState(), preferences: prefs(), dock: overlay.snapshot(), textService: textService.state(),
  }), 'all');
  function clearModelPrompt(keepTask = false) {
    if (!modelPrompt) return;
    modelPrompt = false;
    if (!keepTask) clearTask();
    if (!window.isDestroyed()) window.setFocusable(false);
    const dict = dictation.snapshot();
    overlay.setAttention(voiceEdit.snapshot().status !== 'idle' || !!(dict.pending || dict.message || meeting.snapshot().message));
  }
  function answerModelPrompt(action: ModelPromptAction) {
    const result = modelPromptResult(action);
    const oneOff = !!task;
    if (result.startDictation && (quitting || editing || speaker.active || updates.isInstalling() || meeting.active || voiceEdit.active || dictation.snapshot().phase !== 'idle')) {
      clearModelPrompt();
      return;
    }
    if (result.textMode && !oneOff) {
      saved.textMode = result.textMode;
      saved.recordingMode = 'dictation';
      updatePreferences();
    }
    clearModelPrompt(oneOff && result.startDictation);
    if (result.openSettings) openSettings(result.openSettings);
    if (result.startDictation) toggle('original');
  }
  handle('dictation:toggle', () => toggle());
  handle('dictation:model-prompt', (action: ModelPromptAction) => {
    if (action === 'configure' || action === 'original') answerModelPrompt(action);
  });
  handle('dictation:dismiss-model-prompt', () => clearModelPrompt());
  handle('dictation:recording', (id: string) => voiceEdit.owns(id) ? voiceEdit.recording(id) : dictation.recording(id));
  handle('dictation:transcribe', (id: string, audio: Uint8Array) => voiceEdit.owns(id) ? voiceEdit.transcribe(id, audio) : dictation.transcribe(id, audio));
  handle('dictation:write-progress', (id: string, text: string) => {
    if (typeof text === 'string') return dictation.writeProgress(id, text);
  });
  handle('dictation:complete', (id: string, text: string, error?: string) => {
    if (typeof text === 'string' && (error === undefined || typeof error === 'string')) return voiceEdit.owns(id) ? voiceEdit.complete(id, text, error) : dictation.complete(id, text, error);
  });
  handle('dictation:insert-pending', () => dictation.insertPending());
  handle('dictation:copy', () => dictation.copyPending());
  handle('dictation:clear-transcript', () => dictation.clearTranscript());
  handle('dictation:clear-message', () => dictation.showMessage(''));
  handle('edit:snapshot', () => voiceEdit.snapshot(), 'both');
  handle('edit:retry', () => voiceEdit.retry());
  handle('edit:cancel', () => voiceEdit.cancel());
  handle('edit:apply', () => voiceEdit.apply());
  handle('edit:copy', (original: boolean) => voiceEdit.copy(original === true));
  handle('edit:end', () => voiceEdit.end());
  handle('text:service', () => textService.state(), 'both');
  handle('text:save-service', async (draft: TextServiceDraft) => {
    if (dictation.snapshot().phase !== 'idle' || meeting.active || voiceEdit.active) throw new Error('本次录音或文字处理结束后可更改模型配置。');
    const state = await textService.save(draft);
    say('text:service-state', state);
    return state;
  }, 'settings');
  handle('text:test-service', (draft: TextServiceDraft) => textService.test(draft), 'settings');
  handle('text:cancel', () => dictation.cancelProcessing());
  handle('text:use-original', () => dictation.useOriginal());
  handle('text:copy', (original: boolean) => dictation.copyResult(original === true));
  handle('text:retry', () => {
    const mode = dictation.snapshot().textResult?.mode;
    const processor = mode && textService.prepare(mode, saved.translationLanguage,
      [...saved.hotwords.map(word => word.text), ...speaker.listProfiles().map(profile => profile.name)]);
    if (processor) return dictation.retryProcessing(processor);
  });
  handle('text:summary', (id: string) => summaries.state(id), 'settings');
  handle('text:generate-summary', (id: string) => summaries.generate(id), 'settings');
  handle('text:cancel-summary', (id: string) => summaries.cancel(id), 'settings');
  handle('text:copy-summary', async (id: string) => {
    const [{ summary }, detail] = await Promise.all([summaries.state(id), transcription.detail(id)]);
    if (summary && detail) clipboard.writeText(formatMeetingSummary(summary, detail.record, detail.lines,
      Object.fromEntries(speaker.listProfiles().map(({ id, name }) => [id, name]))));
  }, 'settings');
  handle('meeting:clear-notice', () => meeting.clearNotice());
  handle('meeting:open', (id?: string) => {
    if (id !== undefined && (typeof id !== 'string' || !meetingStore.get(id)?.durationMs)) return;
    openSettings('meetings', id);
    if (meeting.snapshot().latestId === id) meeting.clearNotice();
  });
  handle('meeting:library', async () => {
    await prepareMeetings().catch(() => {});
    return library();
  }, 'settings');
  handle('meeting:detail', (id: string) => transcription.detail(id), 'settings');
  handle('meeting:rename', async (id: string, title: string) => {
    if (typeof id !== 'string' || !meetingStore.get(id)?.durationMs) throw new Error('找不到这场会议。');
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name) throw new Error('会议名称不能为空。');
    await meetingStore.update(id, { title: name });
    publishLibrary();
  }, 'settings');
  handle('meeting:rename-speaker', async (id: string, speaker: MeetingSpeaker, name: string | null) => {
    if (typeof id !== 'string') throw new Error('找不到这场会议。');
    await meetingStore.renameSpeaker(id, speaker, name);
    publishLibrary();
  }, 'settings');
  handle('meeting:delete', async (id: string) => {
    if (typeof id !== 'string' || !meetingId.test(id)) throw new Error('会议记录无效。');
    await summaries.forget(id);
    await transcription.trash(id, path => shell.trashItem(path));
    if (meeting.snapshot().latestId === id) meeting.clearNotice();
    publishLibrary();
  }, 'settings');
  handle('meeting:retry', (id: string) => transcription.retry(id), 'settings');
  handle('meeting:folder', async (id: string) => {
    if (typeof id !== 'string' || !meetingStore.get(id)?.durationMs) return '找不到这场会议的录音。';
    const error = await shell.openPath(meetingStore.directory(id));
    return error ? '无法打开录音文件夹。' : '';
  }, 'settings');
  handle('overlay:resize', overlay.resize);
  handle('overlay:track-pointer', (enabled: boolean) => overlay.trackPointer(enabled === true));
  handle('overlay:expand', overlay.expand);
  handle('overlay:compact-drag', overlay.dragCompact);
  handle('overlay:dock-motion-finished', overlay.finishDockMotion);
  handle('overlay:panel-open', (open: boolean) => overlay.setPanelOpen(open === true));
  ipcMain.handle('languages:toggle-panel', (event, anchor: LanguagePanelAnchor, keyboard: boolean) =>
    toggleLanguagePanel(authorizedWindow(event, 'both'), anchor, keyboard));
  handle('languages:close-panel', closeLanguagePanel, 'all');
  handle('settings:open', (page?: SettingsPage) => openSettings(resolveSettingsPage(page)), 'both');
  handle('settings:destination', () => settingsDestination, 'settings');
  handle('settings:minimize', () => settingsWindow?.minimize(), 'settings');
  handle('settings:close', () => settingsWindow?.close(), 'settings');
  handle('speaker:profiles', () => speaker.listProfiles(), 'settings');
  handle('speaker:rename', (id: VoiceprintId, name: unknown) => {
    const profiles = speaker.renameProfile(id, name);
    publishLibrary();
    return profiles;
  }, 'settings');
  handle('speaker:begin', (mode: SpeakerCapture, target?: VoiceprintEnrollment) =>
    editing || meeting.active || updates.isInstalling() || voiceEdit.active || dictation.snapshot().phase !== 'idle' ? null : speaker.begin(mode, target), 'settings');
  handle('speaker:finish', async (id: string, audio: Uint8Array) => {
    const result = await speaker.finish(id, audio);
    if (result.type === 'enrollment' && result.saved) publishLibrary();
    return result;
  }, 'settings');
  handle('speaker:cancel', (keepSamples?: boolean) => speaker.cancel(keepSamples === true), 'settings');
  handle('speaker:delete', (id: VoiceprintId) => {
    const profiles = speaker.deleteProfile(id);
    publishLibrary();
    return profiles;
  }, 'settings');
  handle('hotwords:list', () => saved.hotwords, 'settings');
  handle('learning:snapshot', () => wordLearning.snapshot(), 'both');
  handle('learning:open', (selected?: string) => { wordLearning.open(selected); openSettings('hotwords'); }, 'both');
  handle('learning:close', () => wordLearning.close(), 'settings');
  handle('learning:remember', (sourceId: unknown, value: unknown) => wordLearning.remember(sourceId, value), 'settings');
  handle('learning:accept', (id: unknown) => wordLearning.accept(id), 'settings');
  handle('learning:ignore', (id: unknown) => wordLearning.ignore(id), 'settings');
  handle('learning:undo', (id: unknown) => wordLearning.undo(id), 'settings');
  handle('hotwords:save', (value: unknown, previous?: string): HotwordChange => {
    const word = normalizeHotword(value);
    if (!word) return { error: '请输入包含文字或数字的热词。' };
    const index = saved.hotwords.findIndex(item => item.text === previous);
    if (previous !== undefined && index < 0) return { error: '这条热词已更改，请重新打开热词库。' };
    const used = new Set(saved.hotwords.flatMap((item, i) => i === index ? [] : [item.text, ...item.aliases]).map(hotwordKey));
    if ([word.text, ...word.aliases].some(text => used.has(hotwordKey(text)))) return { error: '这个词或误写已在其他热词中使用。' };
    const hotwords = [...saved.hotwords];
    if (index < 0) hotwords.push(word);
    else hotwords[index] = word;
    return saveHotwords(hotwords);
  }, 'settings');
  handle('hotwords:delete', (text: string) => saveHotwords(saved.hotwords.filter(word => word.text !== text)), 'settings');
  handle('preferences:recording-mode', (mode: RecordingMode) => {
    if (!AVAILABLE_RECORDING_MODES.includes(mode) || meeting.active || voiceEdit.active || dictation.snapshot().phase !== 'idle') return;
    const exitEdit = mode === 'dictation' && prefs().textMode === 'edit';
    if (mode === saved.recordingMode && !exitEdit && !task) return;
    saved.recordingMode = mode;
    if (mode === 'meeting') { wordLearning.capture(); voiceEdit.end(); }
    else if (exitEdit) { voiceEdit.end(); saved.textMode = 'original'; }
    clearTask();
    updatePreferences();
  }, 'both');
  handle('preferences:meeting-source', (source: MeetingSource) => {
    if (meeting.active || !MEETING_SOURCES.includes(source)) return;
    const selected = saved.meetingSources.includes(source);
    if (selected && saved.meetingSources.length === 1) return;
    saved.meetingSources = MEETING_SOURCES.filter(item => item === source ? !selected : saved.meetingSources.includes(item));
    updatePreferences();
  }, 'both');
  handle('preferences:write-timing', (timing: WriteTiming) => {
    if ((timing !== 'streaming' && timing !== 'sentence') || voiceEdit.active || dictation.snapshot().phase !== 'idle' || timing === saved.writeTiming) return;
    saved.writeTiming = timing;
    if (timing === 'streaming') { voiceEdit.end(); saved.textMode = 'original'; }
    updatePreferences();
  }, 'both');
  handle('preferences:text-mode', (mode: TextMode) => {
    if (!TEXT_MODES.includes(mode) || voiceEdit.active || dictation.snapshot().phase !== 'idle' || meeting.active) return;
    if (mode !== saved.textMode || task) voiceEdit.end();
    clearTask();
    saved.textMode = mode;
    if (mode === 'edit') { wordLearning.capture(); saved.recordingMode = 'dictation'; }
    if (mode !== 'original' && saved.writeTiming !== 'sentence') {
      saved.writeTiming = 'sentence';
      if (mode !== 'edit') dictation.showMessage('已切换为整句写入。');
    }
    updatePreferences();
  }, 'both');
  handle('preferences:translation-language', (language: TranslationLanguage) => {
    if (!['en', 'zh'].includes(language) || voiceEdit.active || dictation.snapshot().phase !== 'idle' || meeting.active) return;
    saved.translationLanguage = language;
    updatePreferences();
  }, 'both');
  handle('preferences:dock-on-edge', (enabled: boolean) => {
    if (typeof enabled !== 'boolean' || saved.dockOnEdge === enabled) return;
    saved.dockOnEdge = enabled;
    overlay.setDockOnEdge(enabled);
    updatePreferences();
  }, 'settings');
  handle('preferences:toggle-language', (language: RecognitionLanguage) => {
    if (!RECOGNITION_LANGUAGES.includes(language)) return;
    const selected = saved.languages.includes(language);
    if (selected && saved.languages.length === 1) return;
    saved.languages = RECOGNITION_LANGUAGES.filter(item => item === language ? !selected : saved.languages.includes(item));
    updatePreferences();
  }, 'all');
  handle('preferences:avatar', (avatar: string) => {
    if (!isBotAvatar(avatar)) return false;
    saved.avatar = avatar;
    updatePreferences();
    return true;
  }, 'settings');
  handle('preferences:begin-shortcut', (action: ShortcutAction) => {
    if (!SHORTCUT_ACTIONS.includes(action) || editing || speaker.active || meeting.active || voiceEdit.active || updates.isInstalling() ||
        dictation.snapshot().phase !== 'idle') return false;
    globalShortcut.unregisterAll();
    for (const item of SHORTCUT_ACTIONS) shortcutActive[item] = false;
    editing = action;
    if (process.platform === 'win32' && settingsWindow && !settingsWindow.isDestroyed()) {
      const targetAction = action;
      shortcutCapture = input.captureShortcut(settingsWindow.getNativeWindowHandle(), {
        onKey: key => {
          if (quitting || editing !== targetAction) return;
          if (key === 'Escape') {
            finishShortcut();
            say('preferences:shortcut-cancelled');
            return;
          }
          const result = finishShortcut(key);
          const event: ShortcutCaptureEvent = typeof result === 'string'
            ? { status: 'error', action: targetAction, message: result }
            : result && typeof result === 'object'
              ? { status: 'warning', action: targetAction, shortcut: result.shortcut, reason: result.reason }
              : { status: 'saved', action: targetAction, shortcut: saved.shortcuts[targetAction] };
          say('preferences:shortcut-result', event);
        },
        onCancel: () => {
          if (quitting || editing !== targetAction) return;
          finishShortcut();
          say('preferences:shortcut-cancelled');
        },
      });
    }
    return true;
  }, 'settings');
  handle('preferences:finish-shortcut', finishShortcut, 'settings');
  handle('preferences:confirm-shortcut', (action: ShortcutAction, shortcut: string) => {
    if (!SHORTCUT_ACTIONS.includes(action) || typeof shortcut !== 'string' || editing || speaker.active || meeting.active ||
        voiceEdit.active || updates.isInstalling() || dictation.snapshot().phase !== 'idle') {
      return '当前无法修改快捷键，请稍后再试。';
    }
    const error = confirmWarningShortcut(shortcutBindings, action, shortcut);
    say('preferences:state', prefs());
    return error;
  }, 'settings');
  handle('preferences:recheck-shortcuts', () => {
    if (quitting || editing || updates.isInstalling()) return [] as ShortcutAction[];
    const recovered = recheckInactiveShortcuts(shortcutBindings);
    if (recovered.length) say('preferences:state', prefs());
    return recovered;
  }, 'settings');
  handle('update:check', () => updates.check(), 'both');
  handle('update:automatic', (value: unknown) => {
    if (typeof value !== 'boolean' || updates.isInstalling()) return false;
    if (value === saved.autoUpdate) return true;
    const previous = saved.autoUpdate;
    saved.autoUpdate = value;
    if (!persist()) { saved.autoUpdate = previous; return false; }
    return updates.setAutomaticUpdates(value);
  }, 'settings');
  handle('update:prerelease', (value: unknown) => {
    if (typeof value !== 'boolean' || updates.isInstalling()) return false;
    if (value === saved.allowPrerelease) return true;
    const previous = saved.allowPrerelease;
    saved.allowPrerelease = value;
    if (!persist()) { saved.allowPrerelease = previous; return false; }
    return updates.setAllowPrerelease(value);
  }, 'settings');
  handle('update:install', () => updates.install(), 'both');
  handle('update:dismiss-reboot', (target: unknown) => {
    if (target !== 'notice' && target !== 'card') return;
    reboot?.dismiss(target);
    say('update:state', updateState());
  }, 'both');
  handle('update:releases', () => shell.openExternal(releasesUrl), 'settings');

  const tray = new Tray(nativeImage.createFromPath(join(appPath, 'assets/tray.png')));
  tray.setToolTip('EchoBuddy · 离线听写');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示听写浮窗', click: overlay.expand },
    { label: '会议记录', click: () => openSettings('meetings') },
    { type: 'separator' },
    { label: '退出 EchoBuddy', click: () => { app.quit(); } },
  ]));
  tray.on('double-click', overlay.expand);
  app.on('second-instance', () => {
    const settings = settingsWindow;
    if (settings?.isMinimized()) {
      settings.restore();
      settings.show();
      return;
    }
    overlay.expand();
  });
  const timers = updateEnabled ? [
    setTimeout(() => void updates.checkAutomatically(), 30000),
    setInterval(() => void updates.checkAutomatically(), 4 * 60 * 60 * 1000),
  ] : [];
  timers.forEach(timer => timer.unref());

  window.webContents.on('render-process-gone', () => {
    if (quitting || window.isDestroyed()) return;
    voiceEdit.end();
    const id = dictation.snapshot().sessionId;
    dictation.cancelProcessing();
    if (id) void dictation.complete(id, '', '浮窗已重新启动，请重试听写。');
    window.webContents.reload();
  });
  window.once('ready-to-show', overlay.show);
  app.on('before-quit', event => {
    if (meeting.active) {
      event.preventDefault();
      if (!quitting) {
        quitting = true;
        transcription.close();
        void meeting.finishOnQuit().then(() => app.quit());
      }
      return;
    }
    quitting = true;
    stopShortcutCapture();
    wordLearning.stop(false);
    voiceEdit.end(false);
    dictation.cancelProcessing();
    summaries.close();
    timers.forEach(clearTimeout);
    globalShortcut.unregisterAll();
    speech.close();
    transcription.close();
    input.close();
    if (!tray.isDestroyed()) tray.destroy();
  });
  app.on('window-all-closed', () => app.quit());
  void prepareMeetings().catch(error => console.error('EchoBuddy could not load meetings', error));
  await window.loadURL(uiUrl);
}
