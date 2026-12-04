import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, X } from '@phosphor-icons/react';
import { initialWordLearning, type WordLearningState } from '../../shared/word-learning';
import './word-learning.css';

const desktop = window.echoBuddy;
function useLearning() {
  const [state, setState] = useState<WordLearningState>(initialWordLearning);
  useEffect(() => {
    let mounted = true, notified = false;
    const cancel = desktop.learning.onState(value => { notified = true; setState(value); });
    void desktop.learning.snapshot().then(value => { if (mounted && !notified) setState(value); }).catch(() => {});
    return () => { mounted = false; cancel(); };
  }, []);
  return state;
}

export function RememberCorrection({ busy }: { busy: boolean }) {
  const state = useLearning();
  const [error, setError] = useState('');
  if (!state.source || busy) return null;
  return <div className="learning-entry"><button type="button" onClick={() => {
    setError('');
    const selection = window.getSelection();
    const inside = selection?.anchorNode?.parentElement?.closest('.words, .text-result-body');
    void desktop.learning.open(inside ? selection?.toString().trim() : undefined).catch(() => setError('请在本次转写仍保留时重新打开纠正。'));
  }}>纠正并记住</button>{state.watching && <span>本次词语纠正可生成待确认候选</span>}{error && <p role="status">{error}</p>}</div>;
}

export function WordLearningPanel({ usable }: { usable: boolean }) {
  const state = useLearning();
  const [expanded, setExpanded] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function action(callback: () => Promise<unknown>) {
    setWorking(true); setError('');
    try { const result = await callback(); if (result && typeof result === 'object' && 'error' in result) setError(String(result.error)); }
    catch { setError('学词操作未完成，请重试。'); }
    finally { setWorking(false); }
  }
  const candidates = expanded ? state.candidates : state.candidates.slice(0, 3);
  return <>
    {state.candidates.length > 0 && <section className="learning-candidates" aria-labelledby="learning-candidates-title">
      <div className="learning-heading"><h3 id="learning-candidates-title">待确认的纠错 <span>（{state.candidates.length}）</span></h3><small>来自听写后的词语修改</small></div>
      <ul>{candidates.map(pair => <li key={pair.id}>
        <div className="learning-pair"><span>{pair.wrong}</span><ArrowRight size={13} aria-label="改为" /><strong>{pair.text}</strong></div>
        <div className="hotword-controls"><button type="button" className="hotword-secondary" disabled={working} onClick={() => void action(() => desktop.learning.ignore(pair.id))}>忽略</button><button type="button" disabled={working} onClick={() => void action(() => desktop.learning.accept(pair.id))}>加入热词</button></div>
      </li>)}</ul>
      {state.candidates.length > 3 && <button className="learning-link" type="button" onClick={() => setExpanded(!expanded)}>{expanded ? '收起候选' : `展开其余 ${state.candidates.length - 3} 项`}</button>}
    </section>}
    {state.lastAdded && <p className="learning-receipt" role="status">已加入「{state.lastAdded.text}」。{usable ? '下次短听写生效。' : '请将识别语言设为普通话／英语后使用。'}<button type="button" className="learning-link" disabled={working} onClick={() => void action(() => desktop.learning.undo(state.lastAdded!.id))}>撤销</button></p>}
    {(state.message || error) && <p className="hotword-error" role="status">{error || state.message}</p>}
    {state.editing && state.source && <CorrectionDialog key={state.source.id} source={state.source} />}
  </>;
}

function CorrectionDialog({ source }: { source: NonNullable<WordLearningState['source']> }) {
  const [wrong, setWrong] = useState(source.selected);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const correct = useRef<HTMLInputElement>(null);
  useEffect(() => { dialog.current?.showModal(); if (source.selected) correct.current?.focus(); }, [source.selected]);
  const close = () => { if (!saving) void desktop.learning.close().catch(() => setError('关闭未完成，请重试。')); };
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const result = await desktop.learning.remember(source.id, { wrong, text });
      if ('error' in result) setError(result.error);
    } catch { setError('热词未保存，请重试。'); }
    finally { setSaving(false); }
  }
  return <dialog className="learning-dialog" ref={dialog} aria-labelledby="learning-dialog-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="learning-dialog-title">纠正并记住</h2><button type="button" aria-label="关闭纠正" disabled={saving} onClick={close}><X size={18} /></button></header>
    <p className="settings-note">只记住这次识别错的词，不会重新写入应用或修改会议转写。</p>
    <label>本次识别原文<textarea rows={3} readOnly value={source.original} onSelect={event => {
      const target = event.currentTarget, value = target.value.slice(target.selectionStart, target.selectionEnd).trim();
      if (value && value.length <= 40) { setWrong(value); setError(''); }
    }} /></label>
    <form onSubmit={event => void submit(event)}>
      <label>识别成<input autoFocus={!source.selected} maxLength={40} value={wrong} readOnly={saving} placeholder="选中上面原文中的错词，或输入词语" onChange={event => { setWrong(event.currentTarget.value); setError(''); }} /></label>
      <label>正确写法<input ref={correct} maxLength={40} value={text} readOnly={saving} placeholder="输入人名、术语或品牌名" onChange={event => { setText(event.currentTarget.value); setError(''); }} /></label>
      <p className="settings-note">确认后保存到本机热词库。日期、金额与整句改写不记忆。</p>
      {error && <p className="hotword-error" role="alert">{error}</p>}
      <footer><button type="button" disabled={saving} onClick={close}>取消</button><button type="submit" disabled={saving || !wrong.trim() || !text.trim()}>{saving ? '正在保存…' : '加入热词'}</button></footer>
    </form>
  </dialog>;
}
