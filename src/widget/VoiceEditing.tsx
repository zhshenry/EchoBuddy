import { useEffect, useId, useState } from 'react';
import { CaretRight, CaretUp, Copy } from '@phosphor-icons/react';
import { initialVoiceEdit, voiceEditBusy, type VoiceEditState } from '../../shared/voice-edit';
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
export function VoiceEditPanel({ state, liveInstruction, configured, onEnd }: { state: VoiceEditState; liveInstruction: string; configured: boolean; onEnd: () => void }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [working, setWorking] = useState(false), [error, setError] = useState('');
  const detailsId = useId(), busy = voiceEditBusy(state);
  const status = state.status === 'applied' ? '已替换' : state.status === 'applying' ? '替换中'
    : state.status === 'ready' && state.result ? state.canReplace ? '待替换' : '仅可复制' : '';
  const message = state.status === 'applied' ? '' : state.message;
  useEffect(() => { setDetailsOpen(false); setError(''); }, [state.rounds, state.original]);
  async function action(run: () => Promise<unknown>) {
    setWorking(true); setError('');
    try { await run(); } catch { setError('操作未完成，原文和改稿结果仍保留，请重试。'); } finally { setWorking(false); }
  }
  return <section className="voice-edit" aria-label="选区语音改稿">
    <div className="edit-heading">
      <div className="edit-heading-title"><strong>改稿结果</strong>{status && <span className="edit-status" role="status">{status}</span>}</div>
      <div className="edit-heading-actions">
        {state.result && <button type="button" className="edit-copy" aria-label="复制结果" title="复制结果" disabled={working || state.status === 'applying'} onClick={() => void action(() => desktop.edit.copy(false))}><Copy size={18} /></button>}
        <button type="button" className="transcript-clear" aria-label="结束本次改稿" disabled={working || state.status === 'applying'} onClick={onEnd}>结束</button>
      </div>
    </div>
    <div className="edit-body">
    {!state.original && <p className="text-hint">先在应用里选中文字，再按麦克风说“简短一点”“语气正式一点”等修改要求。</p>}
    {!configured && <p className="text-hint">改稿需要文字模型。<button type="button" className="text-link" onClick={() => void desktop.openSettings('model')}>配置 LLM</button></p>}
    {state.result && <p className="edit-text" tabIndex={0}>{state.result}</p>}
    {state.status === 'selecting' && <p className="text-hint" role="status">正在读取选中的文字…</p>}
    {state.status === 'recording' && <p className="edit-live-instruction" role="status">{liveInstruction || '请说修改要求，停录后生成预览'}</p>}
    {state.status === 'generating' && <div className="edit-generating" role="status"><span>正在改稿…</span><button type="button" className="text-link" disabled={working} onClick={() => void action(() => desktop.edit.cancel())}>取消生成</button></div>}
    {state.original && <div className="edit-details">
      <button type="button" className="edit-details-toggle" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen(!detailsOpen)}>
        <span>{detailsOpen ? '原文与要求' : '查看原文与要求'}</span><span>{detailsOpen && '收起'}{detailsOpen ? <CaretUp size={14} /> : <CaretRight size={14} />}</span>
      </button>
      <dl id={detailsId} className="edit-detail-content" hidden={!detailsOpen}>
        <dt>原文</dt><dd tabIndex={0}>{state.original}</dd>
        {state.instruction && <><dt>修改要求</dt><dd>{state.instruction}</dd></>}
      </dl>
    </div>}
    {(message || error) && <p className="edit-message" role="status" data-warning={!!error || state.status === 'error' || state.status === 'uncertain'}>{error || message}</p>}
    {state.canRetry && <div className="edit-retry"><button type="button" className="text-link" disabled={working || busy} onClick={() => void action(() => desktop.edit.retry())}>重试本次改稿</button></div>}
    </div>
    {(state.canReplace || state.canContinue) && <div className="recover edit-actions">
      {state.canReplace && <button type="button" disabled={working || busy} onClick={() => void action(() => desktop.edit.apply())}>替换原文</button>}
      {state.canContinue && <button type="button" className="edit-secondary" disabled={working || busy} onClick={() => void desktop.toggle()}>继续修改</button>}
    </div>}
  </section>;
}
