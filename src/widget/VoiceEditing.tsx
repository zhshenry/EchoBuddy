import { useEffect, useState } from 'react';
import { Copy } from '@phosphor-icons/react';
import { EDIT_ROUNDS_MAX, initialVoiceEdit, voiceEditBusy, type VoiceEditState } from '../../shared/voice-edit';
import './voice-edit.css';

const desktop = window.echoBuddy;
export function useVoiceEdit() {
  const [state, setState] = useState<VoiceEditState>(initialVoiceEdit);
  useEffect(() => {
    let mounted = true, notified = false;
    const cancel = desktop.edit.onState(value => { notified = true; setState(value); });
    void desktop.edit.snapshot().then(value => { if (mounted && !notified) setState(value); }).catch(() => {});
    return () => { mounted = false; cancel(); };
  }, []);
  return state;
}
export function VoiceEditPanel({ state, liveInstruction, configured }: { state: VoiceEditState; liveInstruction: string; configured: boolean }) {
  const [tab, setTab] = useState<'result' | 'original'>('result');
  const [working, setWorking] = useState(false), [error, setError] = useState('');
  const busy = voiceEditBusy(state), original = tab === 'original' || !state.result;
  useEffect(() => { setTab('result'); setError(''); }, [state.rounds, state.original]);
  async function action(run: () => Promise<unknown>) {
    setWorking(true); setError('');
    try { await run(); } catch { setError('操作未完成，原文和改稿结果仍保留，请重试。'); } finally { setWorking(false); }
  }
  return <section className="voice-edit" aria-label="选区语音改稿">
    {!state.original && <p className="text-hint">先在应用里选中文字，再按麦克风说“简短一点”“语气正式一点”等修改要求。</p>}
    {!configured && <p className="text-hint">改稿需要文字模型。<button type="button" className="text-link" onClick={() => void desktop.openSettings('voice')}>配置 LLM</button></p>}
    {state.original && <>
      <div className="text-result-tabs" role="tablist" aria-label="改稿内容">
        <button type="button" role="tab" aria-selected={!original} disabled={!state.result} onClick={() => setTab('result')}>改稿结果</button>
        <button type="button" role="tab" aria-selected={original} onClick={() => setTab('original')}>选区原文</button>
        <span className="edit-rounds">{state.rounds}/{EDIT_ROUNDS_MAX} 轮</span>
      </div>
      <p className="edit-text" tabIndex={0}>{original ? state.original : state.result}</p>
      {(liveInstruction || state.instruction) && <p className="edit-instruction"><strong>修改要求</strong>{liveInstruction || state.instruction}</p>}
    </>}
    {state.status === 'selecting' && <p className="text-hint" role="status">正在读取选中的文字…</p>}
    {state.status === 'recording' && <p className="text-hint" role="status">请说修改要求，结束录音后生成预览。</p>}
    {state.status === 'generating' && <div className="edit-generating" role="status"><span>正在改稿，原文暂不替换…</span><button type="button" className="text-link" disabled={working} onClick={() => void action(() => desktop.edit.cancel())}>取消生成</button></div>}
    <div className="recover edit-actions">
      {state.canReplace && <button type="button" disabled={working || busy} onClick={() => void action(() => desktop.edit.apply())}>确认替换选区</button>}
      {state.original && <button type="button" disabled={working || state.status === 'applying'} onClick={() => void action(() => desktop.edit.copy(original))}><Copy size={13} />{original ? '复制原文' : '复制结果'}</button>}
      {state.canContinue && <button type="button" className="edit-secondary" disabled={working || busy} onClick={() => void desktop.toggle()}>继续语音调整</button>}
      {state.canRetry && <button type="button" disabled={working || busy} onClick={() => void action(() => desktop.edit.retry())}>重试本次改稿</button>}
    </div>
    {(state.message || error) && <p className="edit-message" role="status" data-warning={state.status === 'error' || state.status === 'uncertain'}>{error || state.message}</p>}
    {state.canReplace && <p className="text-hint">确认前会核对原选区；位置或原文变化时保留结果供复制。</p>}
    {state.original && <p className="text-hint">选区文字和修改要求会发送到已配置的文字模型，语音在本机识别。</p>}
  </section>;
}
