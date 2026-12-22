import type { Hotword, HotwordChange } from './hotwords';
import type { RecognitionLanguage } from './speech-contracts';
import type { SpeakerCapture, SpeakerCaptureResult, VoiceprintEnrollment, VoiceprintId, VoiceprintProfile } from './speaker-contracts';
import type { ModelPromptAction, TextMode, TextResult, TextServiceBridge, TextServiceState, TranslationLanguage } from './text-processing';
import type { WordLearningBridge } from './word-learning';
import type { VoiceEditBridge } from './voice-edit';

export const SHORT_DICTATION_MAX_SECONDS = 120;

export type DictationPhase = 'idle' | 'preparing' | 'recording' | 'finishing';
export interface DictationState {
  phase: DictationPhase;
  sessionId: string | null;
  recordingStartedAt: number | null;
  hotwordsActive: boolean;
  pending: string;
  message: string;
  reveal: number;
  clearRevision: number;
  textResult?: TextResult;
}

export type RecordingMode = 'dictation' | 'meeting';
export const AVAILABLE_RECORDING_MODES: readonly RecordingMode[] = ['dictation', 'meeting'];
export type ShortcutWarning = { status: 'warning'; shortcut: string; reason: string };
export type ShortcutFinishResult = string | null | ShortcutWarning;
export type ShortcutCaptureEvent =
  | { status: 'saved'; action: ShortcutAction; shortcut: string }
  | { status: 'error'; action: ShortcutAction; message: string }
  | { status: 'warning'; action: ShortcutAction; shortcut: string; reason: string };

export const SHORTCUT_ACTIONS = ['original', 'tidy', 'translate', 'meeting', 'edit'] as const;
export type ShortcutAction = typeof SHORTCUT_ACTIONS[number];
export const SHORTCUT_NAMES: Readonly<Record<ShortcutAction, string>> = {
  original: '原文听写', tidy: '润色听写', translate: '翻译听写', meeting: '会议录音', edit: '语音改稿',
};
export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutAction, string>> = {
  original: 'Ctrl+Alt+M', tidy: '', translate: '', meeting: 'Ctrl+Alt+Shift+R', edit: '',
};
export type WriteTiming = 'streaming' | 'sentence';
export const DOCK_SIDES = ['left', 'right', 'top'] as const;
export type DockSide = typeof DOCK_SIDES[number];
export type DockPlacement = { side: DockSide; displayId: number; offset: number };
type DockBounds = { x: number; y: number; width: number; height: number };
export type OverlayDock = {
  side: DockSide;
  compact: boolean;
  layout: { compact: DockBounds; expanded: DockBounds };
  motion?: number;
} | null;
export const SETTINGS_PAGES = ['voice', 'hotwords', 'model', 'appearance', 'shortcuts', 'updates', 'meetings', 'feedback'] as const;
export type SettingsPage = typeof SETTINGS_PAGES[number];

export interface SettingsDestination {
  page: SettingsPage;
  meetingId?: string;
}

export function resolveSettingsPage(value: unknown): SettingsPage {
  return (SETTINGS_PAGES as readonly unknown[]).includes(value) ? value as SettingsPage : 'voice';
}

export interface Preferences {
  avatar: string;
  shortcuts: Record<ShortcutAction, string>;
  shortcutActive: Record<ShortcutAction, boolean>;
  recordingMode: RecordingMode;
  writeTiming: WriteTiming;
  textMode: TextMode;
  translationLanguage: TranslationLanguage;
  meetingSources: MeetingSource[];
  dockOnEdge: boolean;
  languages: RecognitionLanguage[];
}

export interface UpdateStatus {
  reboot?: 'notice' | 'card';
  enabled: boolean;
  autoUpdate: boolean;
  allowPrerelease: boolean;
  current: string;
  phase: 'idle' | 'checking' | 'latest' | 'downloading' | 'preparing' | 'ready' | 'restarting' | 'error';
  prepared?: boolean;
  version: string;
  progress: number;
  message: string;
}

export interface DesktopSnapshot {
  dictation: DictationState;
  meeting: MeetingCaptureState;
  preferences: Preferences;
  update: UpdateStatus;
  dock: OverlayDock;
  textService: TextServiceState;
}

export type OverlayPointer = { x: number; y: number } | null;
export type LanguagePanelAnchor = { left: number; right: number; top: number; bottom: number };

export interface DesktopBridge {
  edit: VoiceEditBridge;
  learning: WordLearningBridge;
  onHotwords(handle: (words: Hotword[]) => void): () => void;
  text: TextServiceBridge;
  feedback: import('./feedback').FeedbackBridge;
  snapshot(): Promise<DesktopSnapshot>;
  toggle(): Promise<void>;
  recording(id: string): Promise<void>;
  transcribe(id: string, audio: Uint8Array): Promise<string>;
  writeProgress(id: string, text: string): Promise<void>;
  complete(id: string, text: string, error?: string): Promise<void>;
  insertPending(): Promise<void>;
  copyPending(): Promise<void>;
  clearTranscript(): Promise<void>;
  clearMessage(): Promise<void>;
  clearMeetingNotice(): Promise<void>;
  openMeeting(id?: string): Promise<void>;
  meetingLibrary(): Promise<MeetingLibrary>;
  meetingDetail(id: string): Promise<MeetingDetail | null>;
  renameMeeting(id: string, title: string): Promise<void>;
  renameMeetingSpeaker(id: string, speaker: NamedMeetingSpeaker, name: string | null): Promise<void>;
  deleteMeeting(id: string): Promise<void>;
  retryMeeting(id: string): Promise<void>;
  openMeetingFolder(id: string): Promise<string>;
  /** Returns the toolbar's resting inset and the available height below its anchor in window pixels. */
  resize(height: number): Promise<{ room: number; inset: number } | undefined>;
  expandOverlay(): Promise<void>;
  dragCompact(point: OverlayPointer): void;
  finishDockMotion(id: number): void;
  setOverlayPanelOpen(open: boolean): Promise<void>;
  toggleLanguagePanel(anchor: LanguagePanelAnchor, keyboard: boolean): Promise<void>;
  closeLanguagePanel(): Promise<void>;
  openSettings(page?: SettingsPage): Promise<void>;
  answerModelPrompt(action: ModelPromptAction): Promise<void>;
  dismissModelPrompt(): Promise<void>;
  onModelRequired(handle: () => void): () => void;
  settingsDestination(): Promise<SettingsDestination>;
  minimizeSettings(): Promise<void>;
  closeSettings(): Promise<void>;
  hotwords(): Promise<Hotword[]>;
  saveHotword(word: Hotword, previous?: string): Promise<HotwordChange>;
  deleteHotword(text: string): Promise<HotwordChange>;
  voiceprints(): Promise<VoiceprintProfile[]>;
  renameVoiceprint(id: VoiceprintId, name: string): Promise<VoiceprintProfile[]>;
  beginSpeakerCapture(mode: SpeakerCapture, target?: VoiceprintEnrollment): Promise<string | null>;
  finishSpeakerCapture(id: string, audio: Uint8Array): Promise<SpeakerCaptureResult>;
  cancelSpeakerCapture(keepSamples?: boolean): Promise<void>;
  deleteVoiceprint(id: VoiceprintId): Promise<VoiceprintProfile[]>;
  setRecordingMode(mode: RecordingMode): Promise<void>;
  toggleMeetingSource(source: MeetingSource): Promise<void>;
  setWriteTiming(timing: WriteTiming): Promise<void>;
  setTextMode(mode: TextMode): Promise<void>;
  setTranslationLanguage(language: TranslationLanguage): Promise<void>;
  setDockOnEdge(value: boolean): Promise<void>;
  toggleLanguage(language: RecognitionLanguage): Promise<void>;
  setAvatar(avatar: string): Promise<boolean>;
  beginShortcut(action: ShortcutAction): Promise<boolean>;
  finishShortcut(shortcut?: string): Promise<ShortcutFinishResult>;
  confirmShortcut(action: ShortcutAction, shortcut: string): Promise<string | null>;
  recheckShortcuts(): Promise<ShortcutAction[]>;
  checkUpdate(): Promise<void>;
  setAutomaticUpdates(value: boolean): Promise<boolean>;
  setPrereleaseUpdates(value: boolean): Promise<boolean>;
  installUpdate(): Promise<boolean>;
  dismissReboot(target: 'notice' | 'card'): Promise<void>;
  releases(): Promise<void>;
  onDictation(handle: (state: DictationState) => void): () => void;
  onMeetingCapture(handle: (state: MeetingCaptureState) => void): () => void;
  onMeetingLibrary(handle: (value: MeetingLibrary) => void): () => void;
  onPreferences(handle: (state: Preferences) => void): () => void;
  onLanguagePanel(handle: (open: boolean) => void): () => void;
  onSettingsPage(handle: (destination: SettingsDestination) => void): () => void;
  onSettingsDragRefresh(handle: () => void): () => void;
  onUpdate(handle: (state: UpdateStatus) => void): () => void;
  onOverlayDock(handle: (state: OverlayDock) => void): () => void;
  onOverlayPointer(handle: (point: OverlayPointer) => void): () => void;
  onShortcutCancelled(handle: () => void): () => void;
  onShortcutResult(handle: (event: ShortcutCaptureEvent) => void): () => void;
}

declare global {
  interface Window { echoBuddy: DesktopBridge }
}
import type { MeetingCaptureState, MeetingDetail, MeetingLibrary, MeetingSource, NamedMeetingSpeaker } from './meeting-contracts';
