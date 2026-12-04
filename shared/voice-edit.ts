import type { DictationState } from './desktop';

export const EDIT_SOURCE_MAX = 8192;
export const EDIT_RESULT_MAX = 16384;
export const EDIT_ROUNDS_MAX = 6;
export const EDIT_LIFETIME_MS = 10 * 60 * 1000;
export interface SelectedText { status: 'selected' | 'unavailable'; text?: string; replaceable?: boolean; }
export interface VoiceEditState {
  capture: DictationState;
  status: 'idle' | 'selecting' | 'recording' | 'generating' | 'ready' | 'applying' | 'applied' | 'uncertain' | 'error';
  original: string;
  result: string;
  instruction: string;
  rounds: number;
  canReplace: boolean;
  canContinue: boolean;
  canRetry: boolean;
  message: string;
  reveal: number;
}
export const initialVoiceEdit: VoiceEditState = {
  capture: { phase: 'idle', sessionId: null, recordingStartedAt: null, hotwordsActive: false, pending: '', message: '', reveal: 0, clearRevision: 0 },
  status: 'idle', original: '', result: '', instruction: '', rounds: 0, canReplace: false, canContinue: false, canRetry: false, message: '', reveal: 0,
};
export const voiceEditBusy = (state: VoiceEditState) => ['selecting', 'recording', 'generating', 'applying'].includes(state.status);
export interface VoiceEditBridge {
  snapshot(): Promise<VoiceEditState>;
  retry(): Promise<void>;
  cancel(): Promise<void>;
  apply(): Promise<void>;
  copy(original?: boolean): Promise<void>;
  end(): Promise<void>;
  onState(handle: (state: VoiceEditState) => void): () => void;
}
