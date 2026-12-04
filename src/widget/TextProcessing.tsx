import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CheckCircle, Copy, Sparkle, WarningCircle, X } from '@phosphor-icons/react';
import type { Preferences } from '../../shared/desktop';
import type { TextMode, TextResult, TextServiceDraft, TextServiceState, TranslationLanguage } from '../../shared/text-processing';
import './text-processing.css';

const desktop = window.echoBuddy;
const modeNames: Record<TextMode, string> = { original: '原文', tidy: '整理', translate: '翻译', edit: '改稿' };

export function TextProcessingOptions({ preferences, service, busy, compact = false, style, openService }: {
  preferences: Preferences; service: TextServiceState; busy: boolean; compact?: boolean; style?: CSSProperties; openService?: () => void;
}) {
  const Heading = compact ? 'h3' : 'h2';
  return <>
    <section className="settings-section text-processing-options" style={style}>
      <div className="settings-inline-row"><Heading><span className="text-processing-title">文字处理<span className="text-beta">beta</span></span></Heading>
        <div className="segmented-options text-mode-options" role="group" aria-label="文字处理">
          {(Object.keys(modeNames) as TextMode[]).map(mode => <button type="button" key={mode} disabled={busy}
            aria-pressed={preferences.textMode === mode} onClick={() => void desktop.setTextMode(mode)}>{modeNames[mode]}</button>)}
        </div>
      </div>
      {compact && <p className="text-hint">{preferences.textMode === 'original' ? '在本机识别，断网也能听写。' : service.configured
        ? preferences.textMode === 'edit' ? '选中文字后说修改要求，预览并确认后替换。' : '停录后处理文字，再写入原输入位置。' : <>尚未配置文字模型。<button type="button" className="text-link" onClick={openService}>去配置</button></>}</p>}
    </section>
    {preferences.textMode === 'translate' && <section className="settings-section settings-inline-row" style={style}>
      <Heading>目标语言</Heading><select className="language-selector text-language" value={preferences.translationLanguage} disabled={busy}
        aria-label="目标语言" onChange={event => void desktop.setTranslationLanguage(event.currentTarget.value as TranslationLanguage)}>
        <option value="en">英语</option><option value="zh">简体中文</option>
      </select>
    </section>}
  </>;
}

export function TextServiceSettings({ service, busy }: { service: TextServiceState; busy: boolean }) {
  const [open, setOpen] = useState(false);
  return <section className="settings-section text-service-settings">
    <div className="text-section-heading"><h2>AI 文字服务（LLM）</h2><button type="button" className="text-soft-button" disabled={busy} onClick={() => setOpen(true)}>配置模型</button></div>
    <p className="text-service-state"><span className="text-connection" data-connected={service.configured} />{service.configured ? '已配置 · ' + service.model : '尚未配置文字模型'}</p>
    <p className="text-hint">用于听写整理、文字翻译、选区改稿和会议摘要。</p>
    <p className="text-hint">使用这些功能时发送必要文字；语音识别和声纹匹配仍在本机完成，录音不发送。</p>
    {service.message && <p className="text-error" role="status">{service.message}</p>}
    {open && <TextServiceDialog service={service} busy={busy} onClose={() => setOpen(false)} />}
  </section>;
}

function TextServiceDialog({ service, busy, onClose }: { service: TextServiceState; busy: boolean; onClose: () => void }) {
  const [draft, setDraft] = useState<TextServiceDraft>({ baseUrl: service.baseUrl, model: service.model, apiKey: '' });
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const locked = busy || testing || saving;
  const valid = /^https?:\/\/[^\s/]+/.test(draft.baseUrl.trim()) && !!draft.model.trim();
  async function save(value: TextServiceDraft) {
    setSaving(true); setStatus(null);
    try { await desktop.text.saveService(value); onClose(); }
    catch { setStatus({ ok: false, message: '配置未保存，请检查输入和本机加密存储后重试。' }); }
    finally { setSaving(false); }
  }
  async function test() {
    setTesting(true); setStatus(null);
    try { setStatus(await desktop.text.testService(draft)); }
    catch { setStatus({ ok: false, message: '连接测试未完成，请重试。' }); }
    finally { setTesting(false); }
  }
  return <dialog ref={dialog} className="text-service-dialog" aria-labelledby="text-service-title"
    onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}>
    <header><h2 id="text-service-title">配置文字模型（LLM）</h2><button type="button" aria-label="关闭模型配置" disabled={saving} onClick={onClose}><X size={18} /></button></header>
    <p className="text-hint">用于整理、翻译、选区改稿和会议摘要，不用于语音识别。支持 Chat Completions 兼容接口。</p>
    <form onSubmit={event => { event.preventDefault(); if (valid && !locked) void save(draft); }}>
      <label>服务地址<input type="url" required disabled={locked} value={draft.baseUrl} placeholder="https://服务地址/v1"
        onChange={event => { setDraft({ ...draft, baseUrl: event.currentTarget.value }); setStatus(null); }} /></label>
      <label>模型名称<input required disabled={locked} value={draft.model} placeholder="填写服务提供的模型名称"
        onChange={event => { setDraft({ ...draft, model: event.currentTarget.value }); setStatus(null); }} /></label>
      <label>API 密钥<input type="password" autoComplete="off" disabled={locked} value={draft.apiKey}
        placeholder={service.hasKey && !draft.clearKey ? '已保存；留空保留现有密钥' : '服务需要认证时填写'}
        onChange={event => { setDraft({ ...draft, apiKey: event.currentTarget.value, clearKey: false }); setStatus(null); }} /></label>
      {service.hasKey && <button type="button" className="text-link" disabled={locked} onClick={() => { setDraft({ ...draft, apiKey: '', clearKey: !draft.clearKey }); setStatus(null); }}>{draft.clearKey ? '撤销清除密钥' : '清除已保存的密钥'}</button>}
      <p className="text-hint">测试会发送一次很小的文字请求，可能产生调用费用。保存配置不会请求模型。</p>
      {status && <p role="status" className={status.ok ? 'text-success' : 'text-error'}>{status.message}</p>}
      <footer>{service.configured && <button type="button" className="text-link" disabled={locked} onClick={() => void save({ baseUrl: '', model: '', clearKey: true })}>移除连接</button>}
        <div><button type="button" disabled={locked || !valid} onClick={() => void test()}>{testing ? '正在测试…' : '测试连接'}</button><button type="submit" className="text-soft-button" disabled={locked || !valid}>{saving ? '正在保存…' : '保存'}</button></div>
      </footer>
    </form>
  </dialog>;
}

export function TextProcessingResult({ result }: { result: TextResult }) {
  const [tab, setTab] = useState<'result' | 'original'>('result');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (result.status !== 'processing') setTab(result.text ? 'result' : 'original'); }, [result.status, result.text]);
  async function action(callback: () => Promise<unknown>) {
    setWorking(true); setError('');
    try { await callback(); } catch { setError('操作未完成，请重试。'); } finally { setWorking(false); }
  }
  if (result.status === 'processing') return <div className="text-processing-wait" role="status"><Sparkle size={23} /><strong>{result.mode === 'translate' ? '正在翻译…' : '正在整理口述…'}</strong>
    <p>识别原文已保留。</p><button type="button" disabled={working} onClick={() => void action(() => result.mode === 'translate' ? desktop.text.cancelDictation() : desktop.text.useOriginal())}>{result.mode === 'translate' ? '取消翻译' : '改用原文'}</button>
  </div>;
  return <div className="text-processing-result">
    <div className="text-result-tabs" role="tablist" aria-label="转写内容"><button type="button" role="tab" aria-selected={tab === 'result'} onClick={() => setTab('result')}>处理结果</button><button type="button" role="tab" aria-selected={tab === 'original'} onClick={() => setTab('original')}>识别原文</button></div>
    <p className="text-result-body">{tab === 'original' ? result.original : result.text || '尚无处理结果，原文已保留。'}</p>
    <div className="recover text-result-actions">
      {!result.written && result.text && <button type="button" disabled={working} onClick={() => void action(() => desktop.insertPending())}>写入当前光标</button>}
      {!result.written && !result.text && <><button type="button" disabled={working || result.uncertain} onClick={() => { setError(''); void desktop.text.retryDictation().catch(() => setError('重试未完成，请检查模型配置。')); }}>重试处理</button><button type="button" disabled={working} onClick={() => void action(() => desktop.text.useOriginal())}>写入原文</button></>}
      <button type="button" disabled={working} onClick={() => void action(() => desktop.text.copyResult(tab === 'original'))}><Copy size={13} />复制文字</button>
    </div>
    <p className="text-result-delivery">{result.uncertain ? <WarningCircle size={14} /> : <CheckCircle size={14} />}{result.uncertain ? '可能已写入，请先核对输入框。' : result.written ? result.usedOriginal ? '已使用识别原文写入。' : '已写入输入框。' : '内容已保留，尚未确认写入。'}</p>
    {error && <p className="text-error" role="status">{error}</p>}
  </div>;
}
