import type { MeetingSpeaker } from './meeting-contracts';

export const TEXT_MODES = ['original', 'tidy', 'translate', 'edit'] as const;
export type TextMode = typeof TEXT_MODES[number];
export type GeneratedTextMode = 'tidy' | 'translate';
export type TranslationLanguage = 'en' | 'zh';
export const TEXT_PROTOCOLS = ['openai-chat', 'openai-completions', 'anthropic-messages'] as const;
export type TextProtocol = typeof TEXT_PROTOCOLS[number];
export const DEFAULT_TEXT_PROTOCOL: TextProtocol = 'openai-chat';
export const TEXT_PROTOCOL_LABELS: Readonly<Record<TextProtocol, string>> = {
  'openai-chat': 'OpenAI Chat Completions',
  'openai-completions': 'OpenAI Completions',
  'anthropic-messages': 'Anthropic Messages',
};
export const MODEL_PAGE_DESCRIPTION = '用于整理、翻译、改稿和会议摘要，相关文字会发送到所选模型。语音在本机识别，录音留在本机；测试连接可能产生费用。';
export const MODEL_PROMPT_TITLE = '尚未配置文字模型';
export const MODEL_PROMPT_BODY = '「整理」和「翻译」需要先配置文字模型。本机原文听写可以继续使用，不依赖大模型。';
export const MODEL_PROMPT_CONFIGURE = '去配置';
export const MODEL_PROMPT_ORIGINAL = '改用原文听写';
export type ModelPromptAction = 'configure' | 'original';
export interface TextServiceDraft { baseUrl: string; model: string; protocol?: TextProtocol; apiKey?: string; clearKey?: boolean; }
export interface TextServiceState { baseUrl: string; model: string; protocol: TextProtocol; hasKey: boolean; configured: boolean; message: string; }
export const initialTextService: TextServiceState = { baseUrl: '', model: '', protocol: DEFAULT_TEXT_PROTOCOL, hasKey: false, configured: false, message: '' };

export function shouldHoldShortDictation(input: {
  mode: 'dictation' | 'meeting';
  textMode: TextMode;
  configured: boolean;
  phase: 'idle' | 'preparing' | 'recording' | 'finishing';
  voiceEditActive: boolean;
}): boolean {
  return input.mode === 'dictation'
    && input.phase === 'idle'
    && !input.voiceEditActive
    && (input.textMode === 'tidy' || input.textMode === 'translate')
    && !input.configured;
}

export function modelPromptResult(action: ModelPromptAction): {
  openSettings: 'model' | null;
  textMode: 'original' | null;
  startDictation: boolean;
} {
  if (action === 'configure') return { openSettings: 'model', textMode: null, startDictation: false };
  return { openSettings: null, textMode: 'original', startDictation: true };
}
export interface TextResult {
  mode: GeneratedTextMode;
  status: 'processing' | 'done' | 'failed' | 'cancelled';
  original: string;
  text: string;
  usedOriginal: boolean;
  written: boolean;
  uncertain: boolean;
}
export interface SummaryStatement { text: string; sourceLineIds: string[]; }
export interface SummaryTask extends SummaryStatement { ownerSpeakerId: MeetingSpeaker | null; dueText: string | null; }
export interface MeetingSummaryContent {
  overview: SummaryStatement;
  decisions: SummaryStatement[];
  tasks: SummaryTask[];
  openQuestions: SummaryStatement[];
}
export interface SavedMeetingSummary {
  revision: 1;
  meetingId: string;
  sourceRevision: string;
  model: string;
  createdAt: number;
  content: MeetingSummaryContent;
}
export interface MeetingSummaryState {
  id: string;
  phase: 'idle' | 'running';
  completed: number;
  total: number;
  error: string;
  stale: boolean;
  summary: SavedMeetingSummary | null;
}
export interface TextServiceBridge {
  service(): Promise<TextServiceState>;
  saveService(draft: TextServiceDraft): Promise<TextServiceState>;
  testService(draft: TextServiceDraft): Promise<{ ok: boolean; message: string }>;
  cancelDictation(): Promise<void>;
  retryDictation(): Promise<void>;
  useOriginal(): Promise<void>;
  copyResult(original: boolean): Promise<void>;
  summary(id: string): Promise<MeetingSummaryState>;
  generateSummary(id: string): Promise<void>;
  cancelSummary(id: string): Promise<void>;
  copySummary(id: string): Promise<void>;
  onService(handle: (value: TextServiceState) => void): () => void;
  onSummary(handle: (value: MeetingSummaryState) => void): () => void;
}
