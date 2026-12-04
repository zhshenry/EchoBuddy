import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatCircleDots, GearSix, Keyboard, Microphone, Notebook, PencilSimple, Stop, Waveform } from '@phosphor-icons/react';
import { BotAvatar } from 'ono-avatar';
import { botAvatarCharacters, botAvatarChoice, botAvatarColors, botAvatarGraphics, isBotAvatar } from 'ono-catalog';
import { Capture, type Source } from './capture';
import { UpdateNotice, UpdateSettings, updateDemo, useReleaseUpdate } from './updates';

type Phase = 'idle' | 'preparing' | 'recording' | 'finishing';
type Pane = 'settings' | 'transcript' | null;
const initialShortcut = 'Ctrl+Alt+M';
const states = { idle: '待机', preparing: '正在准备', recording: '录音中', finishing: '正在转写' };
const prefKey = 'echobuddy.voice-preview.v1';
const preferences = (() => {
  try { return JSON.parse(localStorage.getItem(prefKey) || '{}') || {}; } catch { return {}; }
})();

function combination(event: KeyboardEvent) {
  const key = event.code.replace(/^Key|^Digit/, '');
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key)) return '';
  if (!(event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || /^F\d/.test(key))) return '';
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Win', key].filter(Boolean).join('+');
}
function joined(lines: string[]) {
  return lines.reduce((text, line) => text + (/[a-z\d.,!?]$/i.test(text) && /^[a-z\d]/i.test(line) ? ' ' : '') + line, '');
}
function Keys({ shortcut }: { shortcut: string }) {
  return <span className="keys">{shortcut.split('+').map(key => <kbd key={key}>{key}</kbd>)}</span>;
}

function App() {
  const [source, setSource] = useState<Source>('sample');
  const [phase, setPhase] = useState<Phase>('idle');
  const [pane, setPane] = useState<Pane>(updateDemo ? 'settings' : null);
  const update = useReleaseUpdate();
  const [avatar, setAvatar] = useState<string>(isBotAvatar(preferences.avatar) ? preferences.avatar : 'drop:coral');
  const [shortcut, setShortcut] = useState<string>(typeof preferences.shortcut === 'string' ? preferences.shortcut : initialShortcut);
  const [binding, setBinding] = useState(false);
  const [lines, setLines] = useState<string[]>([]), [draft, setDraft] = useState('');
  const [levels, setLevels] = useState<number[]>(Array(25).fill(0));
  const [message, setMessage] = useState(''), [held, setHeld] = useState('');
  const phaseRef = useRef<Phase>('idle'), capture = useRef<Capture | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null), liveText = useRef<HTMLDivElement>(null);
  const target = useRef({ value: '', start: 0, end: 0 });
  const category = botAvatarChoice(avatar);
  const lastFigure = useRef({ character: 'drop', graphic: 'waves' });
  lastFigure.current[category.kind as 'character' | 'graphic'] = category.figure;
  const busy = phase !== 'idle';
  const installBlocked = busy ? '本次听写完成后可安装' : held ? '请先写入或复制本次转写' : '';
  function transition(next: Phase) { phaseRef.current = next; setPhase(next); }
  useEffect(() => {
    const field = editor.current!;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(prefKey, JSON.stringify({ shortcut, avatar })); } catch { /* Preferences are optional. */ }
  }, [shortcut, avatar]);
  useEffect(() => {
    const node = liveText.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lines, draft, pane]);

  function insert(text: string) {
    const field = editor.current!;
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
    field.focus({ preventScroll: true });
    setHeld(''); setMessage('已写入工作笔记');
  }
  async function copyHeld() {
    try {
      await navigator.clipboard.writeText(held);
      setHeld(''); setPane(null); setMessage('已复制本次转写');
    } catch { setMessage('请选中气泡中的文字复制'); }
  }
  async function stop() {
    const current = capture.current;
    if (!current || phaseRef.current === 'finishing') return;
    transition('finishing');
    try {
      const text = joined(await current.stop());
      const original = target.current, field = editor.current!;
      if (!text) setMessage('这次没有识别到语音');
      else if (field.value === original.value && field.selectionStart === original.start && field.selectionEnd === original.end) insert(text);
      else { setHeld(text); setPane('transcript'); setMessage('光标已移动，本次文字已保留'); }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '转写未完成，请重试。');
      const recovered = current.confirmed();
      if (recovered.length) { setHeld(joined(recovered)); setPane('transcript'); }
    } finally {
      capture.current = null; transition('idle'); setBinding(false); setDraft('');
    }
  }
  async function start() {
    if (phaseRef.current !== 'idle') return;
    const field = editor.current!;
    target.current = { value: field.value, start: field.selectionStart, end: field.selectionEnd };
    setLines([]); setDraft(''); setLevels(Array(25).fill(0)); setMessage(''); setBinding(false);
    const current = new Capture({
      level: value => setLevels(old => [...old.slice(1), value]),
      words: (confirmed, partial) => { setLines([...confirmed]); setDraft(partial); },
      ended: () => { if (phaseRef.current === 'recording') void stop(); },
    });
    capture.current = current;
    transition('preparing');
    try {
      await current.start(source);
      if (capture.current === current && phaseRef.current === 'preparing') transition('recording');
    } catch (error) {
      if (capture.current !== current || phaseRef.current === 'finishing') return;
      await current.stop().catch(() => {});
      capture.current = null; transition('idle');
      const name = error instanceof Error ? error.name : '';
      setMessage(name === 'NotAllowedError' ? '麦克风权限未开启。可允许麦克风后重试，或选择示例语音。'
        : name === 'NotFoundError' ? '未找到麦克风。请接入设备，或选择示例语音。'
        : error instanceof Error ? error.message : '录音未能开始，请重试。');
    }
  }
  function toggleRecording() {
    if (held && phaseRef.current === 'idle') { setPane('transcript'); return; }
    if (phaseRef.current === 'idle') void start(); else void stop();
  }
  function togglePane(next: Exclude<Pane, null>) {
    setBinding(false);
    setPane(old => old === next ? null : next);
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      if (event.key === 'Escape') {
        if (binding || pane) { event.preventDefault(); if (binding) setBinding(false); else setPane(null); }
        return;
      }
      const key = combination(event);
      if (binding) {
        if (key) { event.preventDefault(); setShortcut(key); setBinding(false); setMessage('快捷键已保存'); }
      } else if (key === shortcut) { event.preventDefault(); toggleRecording(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const recording = phase === 'recording';
  const waiting = phase === 'preparing' || phase === 'finishing';
  const activeLabel = phase === 'preparing' ? '取消准备' : recording ? '结束录音并写入' : phase === 'finishing' ? '正在转写' : held ? '查看待写入文字' : '开始听写';
  const figures = category.kind === 'character' ? botAvatarCharacters : botAvatarGraphics;

  return <main>
    <header className="page-head">
      <div className="brand"><Waveform size={25} weight="bold" /><strong>EchoBuddy</strong><span>{updateDemo ? '更新演示' : '交互预览'}</span></div>
      <fieldset className="source"><legend>预览声源</legend>
        {(['sample', 'microphone'] as const).map(id => <label key={id}><input type="radio" name="source" checked={source === id} disabled={busy} onChange={() => setSource(id)} /><span>{id === 'sample' ? '示例语音' : '我的麦克风'}</span></label>)}
      </fieldset>
    </header>
    <section className="desk" aria-label="桌面预览">
      <article className="note">
        <div className="note-bar"><Notebook size={19} />工作笔记</div>
        <div className="paper"><h1>评审记录</h1>
          <textarea ref={editor} aria-label="工作笔记正文" defaultValue={'今天讨论听写浮窗的交互。\n\n'} spellCheck={false} />
        </div>
      </article>
      <div className="dock">
        <section className="shell" data-phase={phase} aria-label="听写浮窗"
          onContextMenu={event => { event.preventDefault(); togglePane('settings'); }}>
          <div className="bar">
            <div className="tools">
              <BotAvatar avatar={avatar} motionId="echobuddy-dictation" activity={recording ? 'working' : waiting ? 'thinking' : 'idle'} />
              <div className="meter" role="img" aria-label={states[phase]}>
                {levels.map((v, i) => <i key={i} style={{ height: (recording ? 3 + Math.min(1, v ** 0.65) * 24 : 3) + 'px', opacity: 0.35 + i / 40 }} />)}
              </div>
              <button className="tool" aria-label="设置" title="设置" aria-expanded={pane === 'settings'} onMouseDown={e => e.preventDefault()} onClick={() => togglePane('settings')}><GearSix size={21} /></button>
              <button className="tool" aria-label="转写气泡" title="显示或收起转写" aria-expanded={pane === 'transcript'} onMouseDown={e => e.preventDefault()} onClick={() => togglePane('transcript')}><ChatCircleDots size={22} /></button>
            </div>
            <button type="button" className="power" disabled={phase === 'finishing'} aria-label={activeLabel}
              title={activeLabel + ' · ' + shortcut} onMouseDown={e => e.preventDefault()} onClick={toggleRecording}>
              {recording || phase === 'preparing' ? <Stop weight="fill" size={19} /> : <Microphone size={22} weight="bold" />}
            </button>
          </div>
          {pane === 'settings' && <div className="panel settings">
            <div className="row"><strong>听写快捷键</strong><button className="key-button" aria-label="修改快捷键" aria-pressed={binding} onClick={() => setBinding(!binding)}>
              {binding ? '按下新组合键' : <Keys shortcut={shortcut} />}<PencilSimple size={14} /></button></div>
            <div className="row shape-heading"><strong>图标样式</strong><div className="switch" role="group" aria-label="图标类别">
              {(['character', 'graphic'] as const).map(kind => <button key={kind} aria-pressed={category.kind === kind} onClick={() => setAvatar(lastFigure.current[kind] + ':' + category.color)}>{kind === 'character' ? '角色' : '图形'}</button>)}</div></div>
            <div className="figures" role="group" aria-label="选择图标">
              {figures.map(item => <button key={item.id} title={item.name} aria-label={item.name} aria-pressed={item.id === category.figure} onClick={() => setAvatar(item.id + ':' + category.color)}><BotAvatar avatar={item.id + ':' + category.color} /></button>)}
            </div>
            <div className="swatches" role="group" aria-label="图标颜色">{botAvatarColors.map(color => <button key={color.id} title={color.name} aria-label={color.name} aria-pressed={color.id === category.color} style={{ '--swatch': color.base } as React.CSSProperties} onClick={() => setAvatar(category.figure + ':' + color.id)} />)}</div>
            <UpdateSettings update={update} blocked={installBlocked} />
          </div>}
          {pane === 'transcript' && <div className="panel transcript">
            <div className="row transcript-heading"><strong>本次转写</strong><span>{held ? '待写入' : states[phase]}</span></div>
            <div className="words" ref={liveText} role="log" aria-live="polite">
              {held ? <p>{held}</p> : <>{lines.map((line, i) => <p key={i}>{line}</p>)}{draft && <p className="draft">{draft}</p>}</>}
              {!held && !lines.length && !draft && <p className="empty">{busy ? '等待语音…' : '暂无转写内容'}</p>}
            </div>
            {held && <div className="recover"><button onMouseDown={e => e.preventDefault()} onClick={() => { insert(held); setPane(null); }}>写入当前光标</button><button onClick={copyHeld}>复制文字</button></div>}
          </div>}
          {pane === null && !installBlocked && <UpdateNotice update={update} onOpen={() => togglePane('settings')} />}
        </section>
      </div>
    </section>
    <footer><div className="hint"><Keyboard size={18} /><span>点击麦克风或按 <Keys shortcut={shortcut} /> 开始，再按一次写入光标处。</span></div>
      <div className="feedback" role="status">{message}</div>
      <a className="demo-link" href={updateDemo ? '/' : '?demo=update'} target="_blank" rel="noreferrer">{updateDemo ? '打开听写预览' : '体验更新演示'}</a>
    </footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
