import { useEffect, useRef, useState } from 'react';
import { CaretDown, CheckCircle, DotsThree, Info, X } from '@phosphor-icons/react';
import { MODES, Row, Segments } from './App';

export function ProcessingRow({ mode, changeMode, language, setLanguage, disabled }) {
  return <><Row title={<span className="eb-processing-title">文字处理<span className="eb-beta-tag">beta</span></span>}><Segments label="文字处理" value={mode} options={MODES} onChange={changeMode} disabled={disabled} /></Row>
    {mode === 'translate' && <Row title="目标语言"><select aria-label="目标语言" value={language} disabled={disabled} onChange={event => setLanguage(event.target.value)}><option value="en">英语</option><option value="zh">简体中文</option></select></Row>}</>;
}

export function VoiceSettings({ mode, changeMode, timing, changeTiming, language, setLanguage, configured, service, setConfigOpen, notify, words, setWords, future }) {
  const [candidate, setCandidate] = useState(true);
  const [newWord, setNewWord] = useState('');
  const add = word => { if (!words.includes(word)) setWords([...words, word]); notify('已加入热词，下次短听写生效'); };
  return <div className="eb-voice-settings">
    {!future && <><Row title="写入时机"><Segments label="写入时机" value={timing} options={[{ id: 'streaming', label: '流式输入' }, { id: 'sentence', label: '整句写入' }]} onChange={changeTiming} /></Row>
      <Row title="识别语言"><button className="eb-select-button" onClick={() => notify('沿用现有语言多选；示例使用普通话和英语')}>普通话、英语<CaretDown size={14} /></button></Row>
      <ProcessingRow {...{ mode, changeMode, language, setLanguage }} />
      <section className="eb-settings-section"><div className="eb-row-line"><h2>AI 文字服务（LLM）</h2><button className="eb-button eb-soft" onClick={() => setConfigOpen(true)}>配置模型</button></div><div className="eb-service-summary"><span className={`eb-connection ${configured ? 'is-connected' : ''}`} /><span>{configured ? `已连接 · ${service.model}` : '尚未配置文字模型'}</span></div>
        <p className="eb-hint">用于听写文字整理、文字翻译和会议摘要。</p><p className="eb-hint">使用这些功能时发送必要文字；语音识别和声纹匹配仍在本机完成，录音不发送。</p></section>
      <section className="eb-settings-section"><div className="eb-row-line"><h2>声纹库</h2><button className="eb-button eb-soft" onClick={() => notify('声纹录入沿用现有流程')}>新增声纹</button></div><div className="eb-profile-row"><span>我 <small>本人</small></span><button className="eb-icon-button" aria-label="声纹更多操作" onClick={() => notify('声纹改名、重新录入和删除沿用现有流程')}><DotsThree size={20} /></button></div><p className="eb-hint">声纹加密保存在本机，用于标注会议转写中的说话人。</p></section></>}
    <section className="eb-settings-section eb-word-section"><div className="eb-row-line"><h2>自定义热词</h2>{future && <span className="eb-phase-tag">第二期方案</span>}</div><form className="eb-add-word" onSubmit={event => { event.preventDefault(); if (newWord.trim()) { add(newWord.trim()); setNewWord(''); } }}>
      <input aria-label="新增热词" placeholder="输入词语" value={newWord} onChange={event => setNewWord(event.target.value)} /><button className="eb-button eb-soft" disabled={!newWord.trim()}>添加</button></form>
      <div className="eb-word-list">{words.map(word => <span key={word}>{word}<button aria-label={`删除热词 ${word}`} onClick={() => setWords(words.filter(item => item !== word))}><X size={11} /></button></span>)}</div><p className="eb-hint">普通话和英语短听写使用本机词库，下次录音生效。</p>
      {future && (candidate ? <div className="eb-candidate"><div className="eb-row-line"><h3>待确认的纠错</h3><span className="eb-caption">来自手动纠正</span></div><p className="eb-hint">根据你对本次转写的修改推荐，由你确认后加入，不调用 LLM。</p><div className="eb-correction"><span>娄雨晨</span><span className="eb-caption">改为</span><strong>楼宇晨</strong></div><p className="eb-hint">加入后，保留标准写法「楼宇晨」和常见误写「娄雨晨」。</p><div className="eb-actions"><button className="eb-button" onClick={() => { setCandidate(false); notify('已忽略本次候选'); }}>忽略</button><button className="eb-button eb-soft" onClick={() => { add('楼宇晨'); setCandidate(false); }}>加入热词</button></div></div> :
        <div className="eb-word-empty"><CheckCircle size={20} /><p>这条纠错已处理。</p><button className="eb-link" onClick={() => setCandidate(true)}>再看一次候选</button></div>)}
    </section>
  </div>;
}

export function ServiceDialog({ configured, service, onClose, onSave, onDisconnect }) {
  const [base, setBase] = useState(service.base);
  const [model, setModel] = useState(service.model);
  const [key, setKey] = useState('');
  const [status, setStatus] = useState('');
  const timer = useRef();
  const dialog = useRef();
  useEffect(() => { dialog.current?.showModal(); return () => clearTimeout(timer.current); }, []);
  const valid = /^https?:\/\/[^\s/]+/.test(base) && !!model.trim();
  return <dialog className="eb-dialog" ref={dialog} aria-labelledby="service-title" onCancel={onClose} onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <header><h1 id="service-title">配置文字模型（LLM）</h1><button className="eb-icon-button" aria-label="关闭配置" onClick={onClose}><X size={20} /></button></header><p className="eb-hint">用于听写文字整理、文字翻译和会议摘要，不用于语音识别。</p><p className="eb-demo-note"><Info size={15} />演示配置，无需填写真实密钥。</p>
    <form onSubmit={event => { event.preventDefault(); if (valid) onSave({ base, model }); }}><label>服务地址<input aria-label="服务地址" type="url" value={base} required onChange={event => { setBase(event.target.value); setStatus(''); }} /></label><label>模型名称<input aria-label="模型名称" value={model} required onChange={event => { setModel(event.target.value); setStatus(''); }} /></label><label>API 密钥<input aria-label="API 密钥" type="password" autoComplete="off" placeholder={configured ? '已保存；留空保留现有密钥' : '服务需要认证时填写'} value={key} onChange={event => setKey(event.target.value)} /></label><p className="eb-hint">启用 AI 时会把必要文字发送到此服务，录音继续留在本机。</p><div className="eb-dialog-status" role="status">{status && <><CheckCircle size={15} />{status}</>}</div>
      <div className="eb-dialog-footer">{configured && <button type="button" className="eb-link eb-muted-link" onClick={onDisconnect}>移除连接</button>}<div className="eb-actions"><button type="button" className="eb-button" disabled={!valid || status === '正在测试…'} onClick={() => { setStatus('正在测试…'); clearTimeout(timer.current); timer.current = setTimeout(() => setStatus('演示：连接成功，可使用文字处理'), 850); }}>测试连接</button><button className="eb-button eb-primary" disabled={!valid}>保存</button></div></div>
    </form>
  </dialog>;
}
