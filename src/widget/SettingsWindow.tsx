import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowsClockwise, Keyboard, Microphone, Minus, Palette, PencilSimple, Sparkle, Waveform, X } from '@phosphor-icons/react';
import { botAvatarChoice, botAvatarColors } from '../../shared/bot-avatar';
import { SHORTCUT_NAMES, resolveSettingsPage, type DesktopSnapshot, type SettingsDestination, type ShortcutAction } from '../../shared/desktop';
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
  { id: 'model', label: 'AI 模型', icon: Sparkle },
  { id: 'meetings', label: '会议记录', icon: Waveform },
  { id: 'appearance', label: '个性化', icon: Palette },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'updates', label: '版本更新', icon: ArrowsClockwise },
  { id: 'feedback', label: '问题反馈', icon: PencilSimple },
] as const;

const shortcutGroups = [
  { label: '常用操作', actions: ['dictation', 'meeting', 'overlay'] },
  { label: '指定任务', actions: ['translate', 'edit', 'original', 'tidy'] },
] as const;
const shortcutDescriptions: Record<ShortcutAction, string> = {
  dictation: '使用当前设置开始听写，再按一次停止。',
  meeting: '开始会议录音，再按一次停止并保存。',
  overlay: '显示并展开浮窗，不开始录音。',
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
  const header = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const { color } = botAvatarChoice(preferences.avatar);
  const palette = botAvatarColors.find(item => item.id === color)!;
  const voiceTheme = { '--accent': palette.lo, '--tint': palette.soft } as CSSProperties;
  const meetingBusy = meeting.phase !== 'idle';
  const voiceEdit = useVoiceEdit();
  const busy = meetingBusy || dictation.phase !== 'idle' || voiceEditBusy(voiceEdit);
  const updateBlocked = meetingBusy ? '会议录音保存后可安装' : busy ? '本次听写完成后可安装'
    : dictation.pending ? '请先写入或复制本次转写' : voiceEdit.original && voiceEdit.status !== 'applied' ? '请先结束本次改稿' : binding ? '请先完成快捷键设置' : '';

  useLayoutEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    let active = true, navigated = false;
    const apply = (target: SettingsDestination) => {
      setDestination(previous => ({ page: target.page, meetingId: target.meetingId ?? previous.meetingId }));
    };
    const cancel = desktop.onShortcutCancelled(() => setBinding(null));
    const languages = desktop.onLanguagePanel(setLanguagesOpen);
    const navigate = desktop.onSettingsPage(target => {
      navigated = true;
      apply(target);
      setBinding(null);
      void desktop.finishShortcut();
    });
    void desktop.settingsDestination().then(target => { if (active && !navigated) apply(target); }).catch(() => {});
    return () => { active = false; cancel(); languages(); navigate(); };
  }, [desktop]);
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
          setBinding(null);
          void desktop.finishShortcut();
        } else void desktop.closeSettings();
        return;
      }
      if (!binding) return;
      const shortcut = combination(event);
      if (!shortcut) return;
      event.preventDefault();
      setBinding(null);
      void desktop.finishShortcut(shortcut).then(message => setBindingError(message ? { action: binding, message } : null));
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [binding, desktop, languagesOpen]);

  async function editShortcut(action: ShortcutAction) {
    setBindingError(null);
    if (binding) {
      setBinding(null);
      void desktop.finishShortcut();
    } else if (await desktop.beginShortcut(action)) setBinding(action);
  }
  async function clearShortcut(action: ShortcutAction) {
    setBindingError(null);
    if (await desktop.beginShortcut(action)) {
      const message = await desktop.finishShortcut('');
      setBindingError(message ? { action, message } : null);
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
          <HotwordSettings languages={preferences.languages} />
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
          <p className="text-hint shortcut-intro">任务快捷键按一次开始，再按一次停止。录音中不切换任务；录入时按 Esc 取消。</p>
          {shortcutGroups.map(group => <section className="settings-section" key={group.label}>
            <h2>{group.label}</h2>
            {group.label === '指定任务' && <p className="text-hint">仅用于本次任务，结束后恢复原设置。新增项可按需设置。</p>}
            {group.actions.map(action => {
              const label = SHORTCUT_NAMES[action] + '快捷键';
              const shortcut = preferences.shortcuts[action];
              const isBinding = binding === action;
              const error = bindingError?.action === action ? bindingError.message
                : !binding && shortcut && !preferences.shortcutActive[action] ? '快捷键已被占用，请换一组。' : '';
              return <div className="shortcut-row" key={action}>
                <div className="shortcut-copy">
                  <h3>{SHORTCUT_NAMES[action]}</h3>
                  <p className="text-hint" id={'shortcut-' + action}>{shortcutDescriptions[action]}</p>
                  {error && <p className="shortcut-error" role="status">{error}</p>}
                </div>
                <div className="shortcut-controls">
                  <button type="button" className="key-button" aria-label={'修改' + label} aria-pressed={isBinding}
                    aria-describedby={'shortcut-' + action} disabled={busy || (binding !== null && !isBinding)} onClick={() => void editShortcut(action)}>
                    {isBinding ? '按下新组合键' : shortcut ? <span className="keys">{shortcut.split('+').map(key => <kbd key={key}>{key}</kbd>)}</span> : '未设置'}
                    <PencilSimple size={14} aria-hidden="true" />
                  </button>
                  {action !== 'dictation' && action !== 'meeting' && shortcut && <button type="button" className="key-button shortcut-clear"
                    aria-label={'清除' + label} title="清除绑定" disabled={busy || binding !== null} onClick={() => void clearShortcut(action)}><X size={14} /></button>}
                </div>
              </div>;
            })}
          </section>)}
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
