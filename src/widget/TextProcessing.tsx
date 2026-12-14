import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CheckCircle, Copy, Sparkle, WarningCircle } from '@phosphor-icons/react';
import type { Preferences } from '../../shared/desktop';
import { MODEL_PAGE_DESCRIPTION, MODEL_PROMPT_BODY, MODEL_PROMPT_CONFIGURE, MODEL_PROMPT_ORIGINAL, MODEL_PROMPT_TITLE, TEXT_PROTOCOL_LABELS, TEXT_PROTOCOLS, type TextMode, type TextProtocol, type TextResult, type TextServiceDraft, type TextServiceState, type TranslationLanguage } from '../../shared/text-processing';
import './text-processing.css';

const desktop = window.echoBuddy;
const modeNames: Record<TextMode, string> = { original: '原文', tidy: '润色', translate: '翻译', edit: '改稿' };

export function TextProcessingOptions({ preferences, service, busy, compact = false, style, openService }: {
  preferences: Preferences; service: TextServiceState; busy: boolean; compact?: boolean; style?: CSSProperties; openService?: () => void;
}) {
  const Heading = compact ? 'h3' : 'h2';
  const modes: readonly TextMode[] = compact ? ['original', 'tidy', 'translate'] : Object.keys(modeNames) as TextMode[];
  const configure = <>尚未配置文字模型。<button type="button" className="text-link" onClick={openService}>去配置</button></>;
  if (compact && preferences.textMode === 'edit') return <section className="settings-section">
    <p className="text-hint edit-task-hint">选中文字后，说出修改要求。<br />预览确认后替换选区。</p>
    {!service.configured && <p className="text-hint">{configure}</p>}
  </section>;
  const description = preferences.textMode === 'original' ? '按识别原文写入'
    : preferences.textMode === 'tidy' ? '停录后AI润色并写入，保留原意' : '停录后翻译为目标语言并写入';
  return <>
    <section className="settings-section text-processing-options" style={style}>
      <div className="settings-inline-row"><Heading><span className="text-processing-title">文字处理{!compact && <span className="text-beta">beta</span>}</span></Heading>
        <div className="segmented-options text-mode-options" role="group" aria-label="文字处理">
          {modes.map(mode => <button type="button" key={mode} disabled={busy}
            aria-pressed={preferences.textMode === mode} onClick={() => void desktop.setTextMode(mode)}>{modeNames[mode]}</button>)}
        </div>
      </div>
      {compact && <p className="text-hint">{preferences.textMode !== 'original' && !service.configured ? configure : description}</p>}
    </section>
    {preferences.textMode === 'translate' && <section className="settings-section text-translation-options" style={style}>
      <div className="settings-inline-row"><Heading>目标语言</Heading><select className="language-selector text-language" value={preferences.translationLanguage} disabled={busy}
        aria-label="目标语言" onChange={event => void desktop.setTranslationLanguage(event.currentTarget.value as TranslationLanguage)}>
        <option value="en">英语</option><option value="zh">简体中文</option>
      </select></div>
    </section>}
  </>;
}

export function ModelSettings({ service, busy }: { service: TextServiceState; busy: boolean }) {
  const [draft, setDraft] = useState<TextServiceDraft>({ baseUrl: service.baseUrl, model: service.model, protocol: service.protocol, apiKey: '' });
  const [replacing, setReplacing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setDraft({ baseUrl: service.baseUrl, model: service.model, protocol: service.protocol, apiKey: '' });
    setReplacing(false);
  }, [service.baseUrl, service.model, service.protocol, service.hasKey]);
  useEffect(() => { if (replacing) keyInput.current?.focus(); }, [replacing]);
  const locked = busy || testing || saving;
  const protocol = draft.protocol ?? service.protocol;
  const valid = /^https?:\/\/[^\s/]+/.test(draft.baseUrl.trim()) && !!draft.model.trim();
  const savedKey = service.hasKey && !draft.clearKey;
  function edit(patch: Partial<TextServiceDraft>) {
    setDraft(current => ({ ...current, ...patch }));
    setStatus(null);
  }
  async function save(value: TextServiceDraft) {
    setSaving(true); setStatus(null);
    try { await desktop.text.saveService({ ...value, protocol }); setReplacing(false); }
    catch { setStatus({ ok: false, message: '配置未保存，请检查输入和本机加密存储后重试。' }); }
    finally { setSaving(false); }
  }
  async function test() {
    setTesting(true); setStatus(null);
    try { setStatus(await desktop.text.testService({ ...draft, protocol })); }
    catch { setStatus({ ok: false, message: '连接测试未完成，请重试。' }); }
    finally { setTesting(false); }
  }
  return <section className="settings-section model-settings" aria-labelledby="model-settings-title">
    <h2 id="model-settings-title">AI 模型</h2>
    <p className="text-hint model-settings-note">{MODEL_PAGE_DESCRIPTION}</p>
    <p className="text-service-state"><span className="text-connection" data-connected={service.configured} />{service.configured ? '已配置 · ' + service.model : '尚未配置文字模型'}</p>
    {service.message && <p className="text-error" role="status">{service.message}</p>}
    <form onSubmit={event => { event.preventDefault(); if (valid && !locked) void save(draft); }}>
      <label>接口协议<select aria-label="接口协议" disabled={locked} value={protocol}
        onChange={event => edit({ protocol: event.currentTarget.value as TextProtocol })}>
        {TEXT_PROTOCOLS.map(item => <option key={item} value={item}>{TEXT_PROTOCOL_LABELS[item]}</option>)}
      </select></label>
      <label>服务地址<input type="url" required disabled={locked} value={draft.baseUrl} placeholder="https://服务地址/v1"
        onChange={event => edit({ baseUrl: event.currentTarget.value })} /></label>
      <label>模型名称<input required disabled={locked} value={draft.model} placeholder="填写服务提供的模型名称"
        onChange={event => edit({ model: event.currentTarget.value })} /></label>
      <label>API 密钥{savedKey && !replacing
        ? <span className="model-key-saved"><input type="text" aria-label="已保存的 API 密钥" value="********" readOnly disabled={locked} onFocus={() => { edit({ apiKey: '' }); setReplacing(true); }} /></span>
        : <input ref={keyInput} type="password" autoComplete="off" disabled={locked} value={draft.apiKey ?? ''}
          placeholder={savedKey ? '输入新密钥，留空则保留原密钥' : '服务需要认证时填写'}
          onChange={event => edit({ apiKey: event.currentTarget.value, clearKey: false })} />}</label>
      {service.hasKey && <button type="button" className="text-link" disabled={locked} onClick={() => { edit({ apiKey: '', clearKey: !draft.clearKey }); setReplacing(false); }}>{draft.clearKey ? '撤销清除密钥' : '清除已保存的密钥'}</button>}
      {status && <p role="status" className={status.ok ? 'text-success' : 'text-error'}>{status.message}</p>}
      <div className="model-actions">{service.configured && <button type="button" className="text-link" disabled={locked} onClick={() => void save({ baseUrl: '', model: '', protocol, clearKey: true })}>移除连接</button>}
        <div><button type="button" disabled={locked || !valid} onClick={() => void test()}>{testing ? '正在测试…' : '测试连接'}</button><button type="submit" className="text-soft-button" disabled={locked || !valid}>{saving ? '正在保存…' : '保存'}</button></div>
      </div>
    </form>
  </section>;
}

export function ModelRequiredDialog({ onConfigure, onOriginal, onDismiss }: { onConfigure: () => void; onOriginal: () => void; onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const current = dialog.current; current?.showModal(); current?.querySelector<HTMLButtonElement>('.settings-confirm')?.focus(); }, []);
  return <dialog ref={dialog} className="settings-confirm-dialog model-required-dialog" role="alertdialog"
    aria-labelledby="model-required-title" aria-describedby="model-required-description"
    onCancel={event => { event.preventDefault(); onDismiss(); }}>
    <h3 id="model-required-title">{MODEL_PROMPT_TITLE}</h3>
    <p id="model-required-description">{MODEL_PROMPT_BODY}</p>
    <div className="settings-confirm-actions">
      <button type="button" onClick={onOriginal}>{MODEL_PROMPT_ORIGINAL}</button>
      <button type="button" className="settings-confirm" onClick={onConfigure}>{MODEL_PROMPT_CONFIGURE}</button>
    </div>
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
