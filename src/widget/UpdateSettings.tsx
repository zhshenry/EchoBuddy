import { ArrowUpRight, DownloadSimple, Waveform, X } from '@phosphor-icons/react';
import { useState } from 'react';
import type { UpdateStatus } from '../../shared/desktop';

export function UpdateSettings({ update, blocked, showReleaseLink = false }: {
  update: UpdateStatus; blocked: string; showReleaseLink?: boolean;
}) {
  const ready = update.phase === 'ready';
  const checking = update.phase === 'checking';
  const downloading = update.phase === 'downloading';
  const action = ready ? '重启并安装' : checking ? '检查中…' : downloading ? update.progress + '%' : '检查更新';
  const desktop = window.echoBuddy;
  return <section className="update" aria-label="版本更新" data-update={update.phase}>
    <div className="row">
      <strong className="update-brand">
        <Waveform size={17} weight="bold" aria-hidden="true" />
        EchoBuddy {update.current && <small>v{update.current}</small>}
      </strong>
      <button className={'update-action' + (ready ? ' install' : '')}
        disabled={!update.enabled || checking || downloading || (ready && !!blocked)}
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
    {ready && blocked && <p className="update-hold">{blocked}</p>}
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
    <p id="automatic-update-description">自动检查并下载新版本，由你确认重启安装。关闭后仍可手动检查和更新。</p>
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

export function UpdateNotice({ version, install, dismiss }: { version: string; install: () => void; dismiss: () => void }) {
  return <div className="update-notice">
    <DownloadSimple size={17} weight="bold" aria-hidden="true" />
    <span role="status">v{version} 已下载</span>
    <button type="button" onClick={install}>重启并安装</button>
    <button className="dismiss-update" aria-label="收起更新提示" onClick={dismiss}><X size={14} /></button>
  </div>;
}
