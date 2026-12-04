import type { HotwordChange } from './hotwords';

export const WORD_OBSERVE_MS = 90_000;
export const WORD_OBSERVE_MAX = 4096;
export interface WordCorrection { wrong: string; text: string; }
export interface WordCandidate extends WordCorrection { id: string; sourceId: string; createdAt: number; }
export interface LearningSource { id: string; original: string; selected: string; }
export interface LearningTranscript { id: string; original: string; observable: boolean; }
export interface WordLearningState {
  source: LearningSource | null;
  editing: boolean;
  watching: boolean;
  candidates: WordCandidate[];
  lastAdded: { id: string; text: string } | null;
  message: string;
}
export const initialWordLearning: WordLearningState = { source: null, editing: false, watching: false, candidates: [], lastAdded: null, message: '' };
export type ObservedText = { status: 'active'; text?: string } | { status: 'stopped' };
export interface WordLearningBridge {
  snapshot(): Promise<WordLearningState>;
  open(selected?: string): Promise<void>;
  close(): Promise<void>;
  remember(sourceId: string, correction: WordCorrection): Promise<HotwordChange>;
  accept(id: string): Promise<HotwordChange>;
  ignore(id: string): Promise<void>;
  undo(id: string): Promise<HotwordChange>;
  onState(handle: (state: WordLearningState) => void): () => void;
}
