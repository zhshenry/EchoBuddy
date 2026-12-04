import { useEffect, useRef, useState } from 'react';
import { ArrowSquareOut, CheckCircle, Waveform, Microphone, Palette, Keyboard, ArrowClockwise, PencilSimple, Minus, X } from '@phosphor-icons/react';
import { Dictation } from './Dictation';
import { ServiceDialog, VoiceSettings } from './Settings';
import { Meeting } from './Meeting';

export const MODES = [{ id: 'original', label: '原文' }, { id: 'tidy', label: '整理' }, { id: 'translate', label: '翻译' }];
export const clock = value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
export function Segments({ value, options, onChange, label, disabled = false }) {
  return <div className="eb-segments" role="group" aria-label={label}>{options.map(option =>
    <button key={option.id} type="button" aria-pressed={value === option.id} disabled={disabled} onClick={() => onChange(option.id)}>{option.label}</button>)}</div>;
}
export function Row({ title, children, hint }) {
  return <section className="eb-setting-row"><div className="eb-row-line"><h2>{title}</h2>{children}</div>{hint && <p className="eb-hint">{hint}</p>}</section>;
}

export function App() {
  const [view, setView] = useState('dictation');
  const [scenario, setScenario] = useState('normal');
  const [mode, setMode] = useState('original');
  const [timing, setTiming] = useState('sentence');
  const [language, setLanguage] = useState('en');
  const [configured, setConfigured] = useState(true);
  const [service, setService] = useState({ base: 'https://ai.example.com/v1', model: 'example-text-model' });
  const [configOpen, setConfigOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [words, setWords] = useState(['EchoBuddy', 'WeLink']);
  const toastTimer = useRef();
  const notify = message => { clearTimeout(toastTimer.current); setToast(message); toastTimer.current = setTimeout(() => setToast(''), 3400); };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  function changeMode(next) { if (next !== 'original' && timing === 'streaming') { setTiming('sentence'); notify('已切换为整句写入'); } setMode(next); }
  function changeTiming(next) { setTiming(next); if (next === 'streaming' && mode !== 'original') { setMode('original'); notify('流式输入使用原文'); } }
  const settings = { mode, changeMode, timing, changeTiming, language, setLanguage, configured, service, setConfigOpen, notify };
  return <main className="eb-review">
    <header className="eb-review-header"><div><strong>EchoBuddy</strong><span>AI 文字处理方案</span><span className="eb-preview-tag">第一期评审</span></div><small>示例数据 · 不调用真实 AI 服务</small></header>
    <nav className="eb-review-tabs" aria-label="评审场景">{[['dictation', '听写浮窗'], ['settings', '语音设置'], ['meeting', '会议摘要']].map(([id, label]) =>
      <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>{label}</button>)}
      <label className="eb-scenario">演示状态<select aria-label="演示状态" value={scenario} onChange={event => setScenario(event.target.value)}><option value="normal">正常流程</option><option value="offline">服务不可用</option><option value="moved">光标已变化</option></select></label>
    </nav>
    <div className="eb-stage">{view === 'dictation' ? <Dictation key={scenario} settings={settings} scenario={scenario} notify={notify} openSettings={() => setView('settings')} openMeetings={() => setView('meeting')} /> :
      <SettingsFrame active={view} onNavigate={setView} notify={notify}>{view === 'meeting' ? <Meeting scenario={scenario} configured={configured} modelName={service.model} openConfig={() => setConfigOpen(true)} notify={notify} /> :
        <VoiceSettings {...settings} words={words} setWords={setWords} future={view === 'words'} />}</SettingsFrame>}</div>
    <footer className="eb-review-footer"><span>{view === 'words' ? '第二期评审：确认纠错后加入现有热词。' : '第一期：整句整理、翻译和会议摘要。原文模式继续离线可用。'}</span><a href="/proposal.md" target="_blank" rel="noreferrer">阅读完整方案<ArrowSquareOut size={13} /></a></footer>
    {toast && <div className="eb-toast" role="status"><CheckCircle size={17} />{toast}</div>}
    {configOpen && <ServiceDialog configured={configured} service={service} onClose={() => setConfigOpen(false)} onSave={value => { setService(value); setConfigured(true); setConfigOpen(false); notify('文字模型配置已保存（演示）'); }} onDisconnect={() => { setConfigured(false); setConfigOpen(false); notify('已移除演示连接，原文听写仍可用'); }} />}
  </main>;
}

function SettingsFrame({ active, onNavigate, notify, children }) {
  const items = [['settings', Microphone, '语音'], ['meeting', Waveform, '会议记录'], ['appearance', Palette, '个性化'], ['shortcuts', Keyboard, '快捷键'], ['updates', ArrowClockwise, '版本更新'], ['feedback', PencilSimple, '问题反馈']];
  return <section className="eb-window" aria-label="EchoBuddy 设置"><header className="eb-titlebar"><img src="/assets/echobuddy.png" alt="" /><strong>EchoBuddy 设置</strong><span className="eb-native-controls" aria-hidden="true"><Minus size={19} /><X size={19} /></span></header>
    <div className="eb-window-body"><nav className="eb-sidebar" aria-label="设置分类">{items.map(([id, Icon, label]) => <button key={id} aria-label={label}
      aria-current={(active === 'words' ? 'settings' : active) === id ? 'page' : undefined} onClick={() => ['settings', 'meeting'].includes(id) ? onNavigate(id) : notify(`${label}沿用现有页面，本轮评审聚焦 AI 功能`)}><Icon size={19} />{label}</button>)}</nav>
      <div className={`eb-window-content ${active === 'meeting' ? 'eb-meeting-content' : ''}`}>{children}</div></div></section>;
}
