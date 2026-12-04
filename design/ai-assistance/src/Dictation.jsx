import { useEffect, useRef, useState } from 'react';
import { ChatCircleDots, Check, CheckCircle, Copy, GearSix, Microphone, Sparkle, Square, WarningCircle, Waveform } from '@phosphor-icons/react';
import { Row, Segments } from './App';
import { ProcessingRow } from './Settings';

const ORIGINAL = '嗯，今天同步一下，EchoBuddy 先支持原文、整理和翻译。周五发版，不对，改成下周一，也就是 12 月 7 日。小王负责测试，周日晚上给结果。';
const TIDIED = 'EchoBuddy 先支持原文、整理和翻译三种文字处理方式。计划于 12 月 7 日发布，小王负责测试，并于周日晚上反馈结果。';
const TRANSLATED = 'EchoBuddy will initially support three text modes: Original, Tidy, and Translate. Release is planned for December 7. Wang will complete testing and report the results on Sunday evening.';

export function Dictation({ settings, scenario, notify, openSettings, openMeetings }) {
  const { mode, changeMode, timing, changeTiming, language, setLanguage, configured, setConfigOpen } = settings;
  const [panel, setPanel] = useState('settings');
  const [recordingMode, setRecordingMode] = useState('dictation');
  const [phase, setPhase] = useState('idle');
  const [result, setResult] = useState(null);
  const [resultTab, setResultTab] = useState('result');
  const [editor, setEditor] = useState('');
  const request = useRef(0);
  const timer = useRef();
  useEffect(() => () => { request.current++; clearTimeout(timer.current); }, []);
  const busy = phase !== 'idle';
  function finish(useOriginal = false) {
    const active = ++request.current;
    setPhase('processing'); setPanel('result');
    timer.current = setTimeout(() => {
      if (request.current !== active) return;
      const failed = !configured || scenario === 'offline';
      const translate = mode === 'translate' && !useOriginal;
      const text = useOriginal || mode === 'original' || (failed && !translate) ? ORIGINAL : translate ? (language === 'en' ? TRANSLATED : TIDIED) : TIDIED;
      const retained = (failed && translate) || scenario === 'moved';
      if (!retained) setEditor(previous => previous + (previous ? '\n\n' : '') + text);
      setResult({ raw: ORIGINAL, text: failed && translate ? '' : text, outcome: retained ? 'retained' : 'written', failed: failed && mode !== 'original' && !useOriginal,
        message: failed && translate ? '翻译未完成，原文已保留。' : scenario === 'moved' ? '输入位置已变化，结果已保留。' : failed && mode === 'tidy' && !useOriginal ? '整理未完成，已使用原文。' : '已写入原输入位置。' });
      setResultTab(failed && translate ? 'original' : 'result'); setPhase('idle');
    }, useOriginal || mode === 'original' ? 450 : 1750);
  }
  function microphone() {
    if (recordingMode === 'meeting') { openMeetings(); return; }
    if (phase === 'recording') finish(); else if (phase === 'idle') { setResult(null); setPhase('recording'); setPanel('result'); }
  }
  function writePending(raw = false) {
    const text = raw ? result.raw : result.text;
    if (!text) return;
    setEditor(previous => previous + (previous ? '\n\n' : '') + text);
    setResult({ ...result, outcome: 'written', message: raw ? '已写入原文。' : '已写入当前光标。' }); notify('示例文字已写入左侧输入框');
  }
  const copy = async text => { try { await navigator.clipboard.writeText(text); notify('已复制文字'); } catch { notify('浏览器未允许复制，请选中文字复制'); } };
  return <div className="eb-dictation-stage">
    <section className="eb-editor" aria-label="示例目标应用"><header><span>周会同步</span><small>示例输入框</small></header><textarea aria-label="目标输入框" placeholder="点击麦克风体验一次口述，结果会出现在这里。" value={editor} onChange={event => setEditor(event.target.value)} />
      <footer><span>{editor ? '文字已写入此示例页面' : '把光标放在输入框，像平时一样开口说。'}</span><button className="eb-link" onClick={() => setEditor('')}>清空</button></footer>
      <details className="eb-demo-speech"><summary>本次示例口述</summary><p>{ORIGINAL}</p><small>录音和 AI 结果均使用固定示例，展示交互流程。</small></details>
    </section>
    <section className="eb-widget" aria-label="EchoBuddy 听写浮窗"><header className="eb-widget-bar"><img src="/assets/echobuddy.png" alt="EchoBuddy" /><div className="eb-wave" aria-label={phase === 'recording' ? '录音中' : '待机'}>
      {phase === 'recording' ? <span>录音中 00:08</span> : phase === 'processing' ? <span>{mode === 'translate' ? '正在翻译…' : mode === 'original' ? '正在识别…' : '正在整理…'}</span> : <img src="/assets/voice-line.png" alt="" />}</div>
      <button className={`eb-round ${panel === 'settings' ? 'is-selected' : ''}`} aria-label="浮窗设置" onClick={() => setPanel(panel === 'settings' ? '' : 'settings')}><GearSix size={22} /></button><button className={`eb-round ${panel === 'result' ? 'is-selected' : ''}`} aria-label="本次转写" onClick={() => setPanel(panel === 'result' ? '' : 'result')}><ChatCircleDots size={22} /></button>
      <button className="eb-microphone" disabled={phase === 'processing'} aria-label={phase === 'recording' ? '停止录音' : '开始录音'} onClick={microphone}>{phase === 'recording' ? <Square size={20} weight="fill" /> : <Microphone size={26} />}</button></header>
      {panel === 'settings' && <div className="eb-widget-panel"><div className="eb-panel-title"><h1>设置</h1><button className="eb-link" onClick={openSettings}>更多设置<GearSix size={13} /></button></div>
        <Row title="录音模式"><Segments label="录音模式" value={recordingMode} disabled={busy} options={[{ id: 'dictation', label: '短听写' }, { id: 'meeting', label: '会议录音' }]} onChange={setRecordingMode} /></Row>
        {recordingMode === 'dictation' ? <><Row title="写入时机"><Segments label="浮窗写入时机" value={timing} disabled={busy} options={[{ id: 'streaming', label: '流式输入' }, { id: 'sentence', label: '整句写入' }]} onChange={changeTiming} /></Row><ProcessingRow {...{ mode, changeMode, language, setLanguage, disabled: busy }} />
          <p className="eb-hint eb-mode-note">{mode === 'original' ? '在本机识别，断网也能听写。' : configured ? '停录后处理文字，再写入原输入位置。' : <>尚未配置文字模型。<button className="eb-link" onClick={() => setConfigOpen(true)}>去配置</button></>}</p></> :
          <Row title="录音来源"><div className="eb-source-options"><button aria-pressed="true" onClick={() => notify('示例使用麦克风和电脑声音双轨')}><Check size={12} />麦克风</button><button aria-pressed="true" onClick={() => notify('电脑声音包含耳机播放的声音')}><Check size={12} />电脑声音</button></div></Row>}
        <div className="eb-widget-footer"><strong><Waveform size={20} />EchoBuddy <small>v0.3.1</small></strong><button className="eb-button eb-compact" onClick={() => notify('这是方案预览，尚未发布 AI 功能')}>检查更新</button></div>
      </div>}
      {panel === 'result' && <div className="eb-widget-panel eb-result-panel"><div className="eb-panel-title"><h2>本次转写</h2><button className="eb-link eb-muted-link" disabled={busy} onClick={() => setResult(null)}>清空</button></div>
        {phase === 'recording' ? <><p className="eb-transcript eb-draft">{ORIGINAL}</p><p className="eb-hint">示例录音中，再点麦克风结束。</p></> : phase === 'processing' ? <div className="eb-generating"><Sparkle className="eb-spin" size={23} /><strong>{mode === 'translate' ? '正在翻译为所选语言…' : mode === 'original' ? '正在识别…' : '正在整理口述…'}</strong><p>识别原文已经保留。</p><button className="eb-button" onClick={() => {
          clearTimeout(timer.current); request.current++;
          if (mode === 'translate') { setPhase('idle'); setResult({ raw: ORIGINAL, text: '', outcome: 'retained', failed: true, message: '翻译已取消，原文已保留。' }); setResultTab('original'); } else finish(true);
        }}>{mode === 'translate' ? '取消翻译' : '改用原文'}</button></div> : result ? <>
          {mode !== 'original' && <div className="eb-result-tabs" role="tablist" aria-label="转写内容"><button role="tab" aria-selected={resultTab === 'result'} onClick={() => setResultTab('result')}>处理结果</button><button role="tab" aria-selected={resultTab === 'original'} onClick={() => setResultTab('original')}>识别原文</button></div>}
          <p className="eb-transcript">{resultTab === 'original' ? result.raw : result.text || '尚无翻译结果。原文已保留，可重试。'}</p><div className="eb-actions">
            {result.outcome !== 'written' && result.text && <button className="eb-button eb-soft" onClick={() => writePending()}>写入当前光标</button>}
            {result.outcome !== 'written' && !result.text && <><button className="eb-button eb-soft" onClick={() => finish()}>重试翻译</button><button className="eb-button" onClick={() => writePending(true)}>写入原文</button></>}
            <button className="eb-button" onClick={() => copy(resultTab === 'original' ? result.raw : result.text || result.raw)}><Copy size={14} />复制文字</button></div>
          <p className={`eb-result-status ${result.failed || result.outcome !== 'written' ? 'is-warning' : ''}`} role="status">{result.failed || result.outcome !== 'written' ? <WarningCircle size={15} /> : <CheckCircle size={15} />}{result.message}</p></> : <p className="eb-hint eb-no-result">暂无转写内容。点麦克风开始。</p>}
      </div>}
    </section>
  </div>;
}
