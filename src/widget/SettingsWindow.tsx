import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowsClockwise, BookOpenText, CheckCircle, Keyboard, Microphone, Minus, Palette, PencilSimple, Sparkle, Warning, WarningCircle, Waveform, X } from '@phosphor-icons/react';
import { botAvatarChoice, botAvatarColors } from '../../shared/bot-avatar';
import { SHORTCUT_ACTIONS, SHORTCUT_NAMES, resolveSettingsPage, type DesktopSnapshot, type SettingsDestination, type ShortcutAction, type ShortcutFinishResult } from '../../shared/desktop';
import { classifyShortcut } from '../../shared/shortcuts';
import { BotAvatar } from '../avatars/BotAvatar';
import { AvatarPicker } from './AvatarPicker';
import { HotwordSettings } from './HotwordSettings';
import { MeetingRecords } from './MeetingRecords';
import { LanguageSelector, WriteOptions } from './SpeechOptions';
import { refreshSettingsDragRegion } from './settings-drag-region';
import { SpeakerSettings } from './SpeakerSettings';
import { AutomaticUpdateSetting, PrereleaseSetting, UpdateSettings } from './UpdateSettings';
import { FeedbackPanel } from '../views/FeedbackPanel';
import { ModelSettings, TextProcessingOptions } from './TextProcessing';
import { useVoiceEdit } from './VoiceEditing';
import { voiceEditBusy } from '../../shared/voice-edit';

const pages = [
  { id: 'voice', label: '语音', icon: Microphone },
  { id: 'hotwords', label: '热词库', icon: BookOpenText },
  { id: 'model', label: 'AI 模型', icon: Sparkle },
  { id: 'meetings', label: '会议记录', icon: Waveform },
  { id: 'appearance', label: '个性化', icon: Palette },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'updates', label: '版本更新', icon: ArrowsClockwise },
  { id: 'feedback', label: '问题反馈', icon: PencilSimple },
] as const;

const shortcutDescriptions: Record<ShortcutAction, string> = {
  meeting: '开始会议录音，再按一次停止并保存。',
  translate: '停录后翻译为已选目标语言，再写入。',
  edit: '选中文字后说修改要求，预览后确认替换。',
  original: '按识别原文写入，沿用当前写入时机。',
  tidy: '停录后润色并写入，保留原意。',
};

function combination(event: KeyboardEvent): string {
  const key = event.code.replace(/^(Key|Digit)/, '');
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key)) return '';
  if (!(event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || /^F\d/.test(key))) return '';
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Win', key].filter(Boolean).join('+');
}

export function SettingsWindow({ dictation, meeting, preferences, update, textService }: DesktopSnapshot) {
  const desktop = window.echoBuddy;
  const [{ page, meetingId }, setDestination] = useState<SettingsDestination>(() => {
    const [initialPage, id] = window.location.hash.slice(1).split('/', 2);
    return { page: resolveSettingsPage(initialPage), meetingId: id };
  });
  const [languagesOpen, setLanguagesOpen] = useState(false);
  const [binding, setBinding] = useState<ShortcutAction | null>(null);
  const [bindingError, setBindingError] = useState<{ action: ShortcutAction; message: string } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{ action: ShortcutAction; shortcut: string; reason: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [recovered, setRecovered] = useState<ShortcutAction[]>([]);
  const header = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const { color } = botAvatarChoice(preferences.avatar);
  const palette = botAvatarColors.find(item => item.id === color)!;
  const voiceTheme = { '--accent': palette.lo, '--tint': palette.soft } as CSSProperties;
  const meetingBusy = meeting.phase !== 'idle';
  const voiceEdit = useVoiceEdit();
  const busy = meetingBusy || dictation.phase !== 'idle' || voiceEditBusy(voiceEdit);
  const updateBlocked = meetingBusy ? '会议录音保存后可重启' : busy ? '本次听写完成后可重启'
    : dictation.pending ? '请先写入或复制本次转写' : voiceEdit.original && voiceEdit.status !== 'applied' ? '请先结束本次改稿' : binding ? '请先完成快捷键设置' : '';

  function applyShortcutResult(action: ShortcutAction, result: ShortcutFinishResult) {
    if (typeof result === 'string') {
      setPendingConfirm(null);
      setBindingError({ action, message: result });
    } else if (result && typeof result === 'object') {
      setBindingError(null);
      setPendingConfirm({ action, shortcut: result.shortcut, reason: result.reason });
    } else {
      setBindingError(null);
      setPendingConfirm(null);
    }
  }

  useLayoutEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    let active = true, navigated = false;
    const apply = (target: SettingsDestination) => {
      setDestination(previous => ({ page: target.page, meetingId: target.meetingId ?? previous.meetingId }));
    };
    const cancel = desktop.onShortcutCancelled(() => setBinding(null));
    const shortcutResult = desktop.onShortcutResult(event => {
      setBinding(null);
      setRecovered([]);
      if (event.status === 'error') {
        setPendingConfirm(null);
        setBindingError({ action: event.action, message: event.message });
      } else if (event.status === 'warning') {
        setBindingError(null);
        setPendingConfirm({ action: event.action, shortcut: event.shortcut, reason: event.reason });
      } else {
        setBindingError(null);
        setPendingConfirm(null);
      }
    });
    const languages = desktop.onLanguagePanel(setLanguagesOpen);
    const navigate = desktop.onSettingsPage(target => {
      navigated = true;
      apply(target);
      setBinding(null);
      setPendingConfirm(null);
      setBindingError(null);
      setRecovered([]);
      void desktop.finishShortcut();
    });
    void desktop.settingsDestination().then(target => { if (active && !navigated) apply(target); }).catch(() => {});
    return () => { active = false; cancel(); shortcutResult(); languages(); navigate(); };
  }, [desktop]);
  const hasInactiveShortcut = SHORTCUT_ACTIONS.some(action => preferences.shortcuts[action] && !preferences.shortcutActive[action]);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const shortcutsVisible = useRef(false);
  shortcutsVisible.current = page === 'shortcuts' && !binding;
  useEffect(() => {
    if (page !== 'shortcuts' || binding || !hasInactiveShortcut) return;
    const check = () => {
      void desktop.recheckShortcuts().then(items => {
        if (mounted.current && shortcutsVisible.current && items.length) setRecovered(items);
      }).catch(() => {});
    };
    check();
    window.addEventListener('focus', check);
    return () => { window.removeEventListener('focus', check); };
  }, [binding, desktop, hasInactiveShortcut, page]);
  useEffect(() => desktop.onSettingsDragRefresh(() => {
    if (header.current) refreshSettingsDragRegion(header.current, run => { requestAnimationFrame(run); });
  }), [desktop]);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing) return;
      if (event.key === 'Escape') {
        if (document.querySelector('dialog:modal, [popover]:popover-open, select:open')) return;
        event.preventDefault();
        if (languagesOpen) void desktop.closeLanguagePanel();
        else if (binding) {
          const action = binding;
          setBinding(null);
          if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
            void desktop.finishShortcut('Ctrl+Shift+Esc').then(result => applyShortcutResult(action, result));
          } else {
            void desktop.finishShortcut();
          }
        } else if (pendingConfirm) {
          setPendingConfirm(null);
        } else void desktop.closeSettings();
        return;
      }
      if (!binding) return;
      const shortcut = combination(event);
      if (!shortcut) return;
      event.preventDefault();
      const action = binding;
      setBinding(null);
      setRecovered([]);
      void desktop.finishShortcut(shortcut).then(result => applyShortcutResult(action, result));
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [binding, desktop, languagesOpen, pendingConfirm]);

  async function editShortcut(action: ShortcutAction) {
    setBindingError(null);
    setPendingConfirm(null);
    setRecovered([]);
    if (binding) {
      setBinding(null);
      void desktop.finishShortcut();
    } else if (await desktop.beginShortcut(action)) setBinding(action);
  }
  async function clearShortcut(action: ShortcutAction) {
    setBindingError(null);
    setPendingConfirm(null);
    setRecovered([]);
    if (await desktop.beginShortcut(action)) {
      const result = await desktop.finishShortcut('');
      applyShortcutResult(action, result);
    }
  }
  async function confirmPendingShortcut() {
    if (!pendingConfirm || confirming || busy) return;
    const { action, shortcut } = pendingConfirm;
    setConfirming(true);
    try {
      const error = await desktop.confirmShortcut(action, shortcut);
      setPendingConfirm(null);
      setBindingError(error ? { action, message: error } : null);
    } finally {
      setConfirming(false);
    }
  }
  return <main className="settings-window" aria-labelledby="settings-title" onPointerDown={event => {
    if (languagesOpen && event.target instanceof Element && !event.target.closest('.language-selector')) void desktop.closeLanguagePanel();
  }}>
    <header className="settings-header" ref={header}>
      <BotAvatar avatar="drop:coral" />
      <h1 id="settings-title" tabIndex={-1} ref={title}>EchoBuddy 设置</h1>
      <button type="button" className="window-button" aria-label="最小化设置" onClick={() => void desktop.minimizeSettings()}><Minus size={18} /></button>
      <button type="button" className="window-button" aria-label="关闭设置" onClick={() => void desktop.closeSettings()}><X size={18} /></button>
    </header>
    <div className="settings-layout">
      <nav className="settings-sidebar" aria-label="设置分类">
        {pages.map(({ id, label, icon: Icon }) => <button key={id} type="button"
          aria-current={page === id ? 'page' : undefined} onClick={() => { if (id !== page) void desktop.openSettings(id); }}>
          <Icon size={18} aria-hidden="true" />{label}
        </button>)}
      </nav>
      {page === 'meetings' &&
        <MeetingRecords selected={meetingId} textService={textService} onSelect={id => setDestination(previous => ({ ...previous, meetingId: id }))} />}
      {page !== 'meetings' && <div className="settings-content" key={page} onScroll={() => { if (languagesOpen) void desktop.closeLanguagePanel(); }}>
        {page === 'feedback' && <FeedbackPanel api={desktop.feedback} product="EchoBuddy" context="settings-feedback" />}
        {page === 'model' && <ModelSettings service={textService} busy={busy} />}
        {page === 'hotwords' && <HotwordSettings languages={preferences.languages} />}
        {page === 'voice' && <>
          <section className="settings-section settings-inline-row" style={voiceTheme}>
            <h2>{preferences.textMode === 'edit' ? '替换方式' : '写入时机'}</h2>
            {preferences.textMode === 'edit' ? <span className="edit-confirm-note">预览后确认</span> : <WriteOptions timing={preferences.writeTiming} busy={busy} />}
          </section>
          <section className="settings-section settings-inline-row" style={voiceTheme}>
            <h2>识别语言</h2>
            <LanguageSelector languages={preferences.languages} open={languagesOpen} />
          </section>
          <TextProcessingOptions preferences={preferences} service={textService} busy={busy} style={voiceTheme} />
          <SpeakerSettings busy={busy} />
        </>}
        {page === 'appearance' && <>
          <AvatarPicker avatar={preferences.avatar} />
          <section className="settings-section">
            <div className="row">
              <h2 id="dock-preference-title">贴边自动收起</h2>
              <div className="switch" role="group" aria-labelledby="dock-preference-title">
                <button type="button" aria-pressed={preferences.dockOnEdge}
                  onClick={() => void desktop.setDockOnEdge(true)}>是</button>
                <button type="button" aria-pressed={!preferences.dockOnEdge}
                  onClick={() => void desktop.setDockOnEdge(false)}>否</button>
              </div>
            </div>
          </section>
        </>}
        {page === 'shortcuts' && <>
          <p className="text-hint shortcut-intro">每个快捷键执行固定任务，按一次开始，再按同一个停止。录音中不切换任务；设置组合键时按 Esc 取消。</p>
          <section className="settings-section">
            <h2>快捷键</h2>
            {SHORTCUT_ACTIONS.map(action => {
              const label = SHORTCUT_NAMES[action] + '快捷键';
              const shortcut = preferences.shortcuts[action];
              const isBinding = binding === action;
              const pending = pendingConfirm?.action === action ? pendingConfirm : null;
              const transientError = bindingError?.action === action ? bindingError.message : '';
              const occupied = !binding && !!shortcut && !preferences.shortcutActive[action];
              const error = transientError
                || (occupied ? `${shortcut} 当前已被占用，请换一组；关闭冲突软件后切回本页会自动重检。` : '');
              const savedRisk = !isBinding && !occupied && shortcut ? classifyShortcut(shortcut) : undefined;
              const savedWarning = !isBinding && !error && !pending && savedRisk?.level === 'warning' ? savedRisk.shortReason : '';
              const isRecovered = !isBinding && !error && !pending && recovered.includes(action) && !!shortcut;
              const keysClass = occupied ? 'keys is-error' : savedRisk?.level === 'warning' ? 'keys is-warn' : 'keys';
              return <div className="shortcut-row" key={action}>
                <div className="shortcut-row-main">
                  <div className="shortcut-copy">
                    <h3>{SHORTCUT_NAMES[action]}</h3>
                    <p className="text-hint" id={'shortcut-' + action}>{shortcutDescriptions[action]}</p>
                    {isBinding && <p className="shortcut-binding-hint" role="status">直接按下组合键，已被系统或其他软件占用的按键也会直接检测并提示；按 Esc 取消。</p>}
                    {!isBinding && error && <p className="shortcut-error" role="status"><WarningCircle size={13} aria-hidden="true" /><span>{error}</span></p>}
                    {isRecovered && <p className="shortcut-recovered" role="status"><CheckCircle size={13} aria-hidden="true" /><span>冲突已解除，{shortcut} 已自动恢复生效。</span></p>}
                    {!isRecovered && savedWarning && <p className="shortcut-warning"><Warning size={13} aria-hidden="true" /><span>{savedWarning}</span></p>}
                  </div>
                  <div className="shortcut-controls">
                    <button type="button" className="key-button" aria-label={'修改' + label} aria-pressed={isBinding}
                      aria-describedby={'shortcut-' + action} disabled={busy || confirming || (binding !== null && !isBinding)} onClick={() => void editShortcut(action)}>
                      {isBinding ? <><span className="shortcut-pulse" aria-hidden="true" />按下新组合键</>
                        : shortcut ? <span className={keysClass}>{shortcut.split('+').map(key => <kbd key={key}>{key}</kbd>)}</span> : '未设置'}
                      {!isBinding && <PencilSimple size={14} aria-hidden="true" />}
                    </button>
                    {action !== 'original' && action !== 'meeting' && shortcut && <button type="button" className="key-button shortcut-clear"
                      aria-label={'清除' + label} title="清除绑定" disabled={busy || confirming || binding !== null} onClick={() => void clearShortcut(action)}><X size={14} /></button>}
                  </div>
                </div>
                {pending && <div className="shortcut-confirm" role="alert">
                  <div className="shortcut-confirm-body">
                    <Warning size={15} className="shortcut-confirm-icon" aria-hidden="true" />
                    <div className="shortcut-confirm-text">
                      <div className="shortcut-confirm-heading">
                        <span>确认将快捷键设为</span>
                        <span className="keys is-warn">{pending.shortcut.split('+').map(key => <kbd key={key}>{key}</kbd>)}</span>
                        <span>？</span>
                      </div>
                      <p>{pending.reason}</p>
                    </div>
                  </div>
                  <div className="shortcut-confirm-actions">
                    <button type="button" className="shortcut-confirm-accept" disabled={busy || confirming} onClick={() => void confirmPendingShortcut()}>仍要使用</button>
                    <button type="button" className="shortcut-confirm-cancel" disabled={confirming} onClick={() => setPendingConfirm(null)}>取消</button>
                  </div>
                </div>}
              </div>;
            })}
          </section>
        </>}
        {page === 'updates' && <section className="settings-section settings-updates">
          <h2>版本更新</h2>
          <UpdateSettings update={update} blocked={updateBlocked} showReleaseLink />
          <AutomaticUpdateSetting enabled={update.autoUpdate} />
          <PrereleaseSetting enabled={update.allowPrerelease} />
        </section>}
      </div>}
    </div>
  </main>;
}
