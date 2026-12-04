import type { MeetingSpeaker } from './meeting-contracts';

export const TEXT_MODES = ['original', 'tidy', 'translate', 'edit'] as const;
export type TextMode = typeof TEXT_MODES[number];
export type GeneratedTextMode = 'tidy' | 'translate';
export type TranslationLanguage = 'en' | 'zh';
export interface TextServiceDraft { baseUrl: string; model: string; apiKey?: string; clearKey?: boolean; }
export interface TextServiceState { baseUrl: string; model: string; hasKey: boolean; configured: boolean; message: string; }
export const initialTextService: TextServiceState = { baseUrl: '', model: '', hasKey: false, configured: false, message: '' };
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
