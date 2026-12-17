import { ArrowClockwise, ArrowUpRight, DownloadSimple, Monitor, Waveform, X } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { UpdateStatus } from '../../shared/desktop';

function RebootIcon() {
  return <div className="reboot-icon" aria-hidden="true">
    <Monitor size={30} /><ArrowClockwise size={13} weight="bold" />
  </div>;
}

function hideNotice() { void window.echoBuddy.dismissReboot('notice'); }

export function RebootNotice() {
  useEffect(() => {
    const timer = window.setTimeout(hideNotice, 8000);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className="update-notice reboot-notice">
    <RebootIcon />
    <span role="status"><strong>更新已安装</strong>部分功能将在电脑重启后生效。</span>
    <button type="button" onClick={hideNotice}>知道了</button>
  </div>;
}

export function UpdateSettings({ update, blocked, showReleaseLink = false }: {
  update: UpdateStatus; blocked: string; showReleaseLink?: boolean;
}) {
  const ready = update.phase === 'ready';
  const checking = update.phase === 'checking';
  const downloading = update.phase === 'downloading';
  const preparing = update.phase === 'preparing';
  const restarting = update.phase === 'restarting';
  const action = ready ? (update.prepared ? '重启' : '重启并安装') : restarting ? '重启中…'
    : preparing ? '准备中…' : checking ? '检查中…' : downloading ? update.progress + '%' : '检查更新';
  const desktop = window.echoBuddy;
  return <section className="update" aria-label="版本更新" data-update={update.phase}>
    <div className="row">
      <strong className="update-brand">
        <Waveform size={17} weight="bold" aria-hidden="true" />
        EchoBuddy {update.current && <small>v{update.current}</small>}
      </strong>
      <button className={'update-action' + (ready ? ' install' : '')}
        disabled={!update.enabled || checking || downloading || preparing || restarting || (ready && !!blocked)}
        onClick={() => void (ready ? desktop.installUpdate() : desktop.checkUpdate())}>{action}</button>
    </div>
    {(update.message || showReleaseLink) && <div className="row update-meta">
      <span role="status">{update.message}</span>
      {showReleaseLink && <button type="button" className="release-link"
        onClick={() => void desktop.releases()} title="在 GitHub 查看更新日志">
        更新日志 <ArrowUpRight size={13} aria-hidden="true" />
      </button>}
    </div>}
    {downloading && <progress aria-label="更新下载进度" value={update.progress} max={100} />}
    {preparing && <progress aria-label="正在准备更新" />}
    {ready && blocked && <p className="update-hold">{blocked}</p>}
    {update.reboot && <div className="reboot-card">
      <RebootIcon />
      <div role="status"><strong>需要重启电脑</strong>部分功能将在下次电脑重启后生效。<br />你可以继续使用 EchoBuddy。</div>
      <button type="button" aria-label="关闭本次重启提醒" title="关闭本次重启提醒"
        onClick={() => void desktop.dismissReboot('card')}><X size={14} weight="bold" /></button>
    </div>}
  </section>;
}

export function AutomaticUpdateSetting({ enabled }: { enabled: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function change(value: boolean) {
    setSaving(true); setError('');
    try {
      if (!await window.echoBuddy.setAutomaticUpdates(value)) setError('无法保存更新偏好，请稍后重试。');
    } catch { setError('无法保存更新偏好，请稍后重试。'); }
    finally { setSaving(false); }
  }
  return <div className="update-channel">
    <label className="row">
      <span className="update-channel-title">自动更新</span>
      <input type="checkbox" role="switch" checked={enabled} disabled={saving}
        aria-label="自动更新" aria-describedby="automatic-update-description" onChange={event => void change(event.target.checked)} />
    </label>
    <p id="automatic-update-description">自动下载并准备新版本，由你决定何时重启。关闭后仍可手动检查和更新。</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function PrereleaseSetting({ enabled }: { enabled: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function change(value: boolean) {
    setSaving(true); setError('');
    try {
      if (!await window.echoBuddy.setPrereleaseUpdates(value)) setError('无法保存更新偏好，请稍后重试。');
    } catch { setError('无法保存更新偏好，请稍后重试。'); }
    finally { setSaving(false); }
  }
  return <div className="update-channel">
    <label className="row">
      <span className="update-channel-title">接收预发布更新 <small className="beta-tag">BETA</small></span>
      <input type="checkbox" role="switch" checked={enabled} disabled={saving}
        aria-label="接收预发布更新" aria-describedby="prerelease-description" onChange={event => void change(event.target.checked)} />
    </label>
    <p id="prerelease-description">开启后可接收 RC 候选版本和正式版。关闭后停止接收 RC，不会降级当前版本。</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function UpdateNotice({ version, prepared, install, dismiss }: { version: string; prepared?: boolean; install: () => void; dismiss: () => void }) {
  return <div className="update-notice">
    <DownloadSimple size={17} weight="bold" aria-hidden="true" />
    <span role="status">v{version} {prepared ? '已就绪' : '已下载'}</span>
    <button type="button" onClick={install}>{prepared ? '重启' : '重启并安装'}</button>
    <button className="dismiss-update" aria-label="收起更新提示" onClick={dismiss}><X size={14} /></button>
  </div>;
}
