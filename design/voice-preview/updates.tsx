import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, DownloadSimple, X } from '@phosphor-icons/react';

export const updateDemo = new URLSearchParams(location.search).get('demo') === 'update';
const releases = 'https://github.com/zhshenry/EchoBuddy/releases';
const exampleTag = 'v0.1.1';
type Phase = 'idle' | 'checking' | 'empty' | 'published' | 'error' | 'downloading' | 'ready' | 'done';
type Status = { phase: Phase; tag?: string; progress?: number };

export function useReleaseUpdate() {
  const [status, setStatus] = useState<Status>({ phase: 'idle' });
  const [dismissedTag, setDismissedTag] = useState('');
  const check = useCallback(() => {
    setStatus(old => ['checking', 'downloading', 'ready'].includes(old.phase) ? old : { phase: 'checking' });
    if (updateDemo) setDismissedTag('');
  }, []);

  useEffect(() => {
    const first = window.setTimeout(check, updateDemo ? 850 : 30000);
    const repeat = updateDemo ? undefined : window.setInterval(check, 4 * 60 * 60 * 1000);
    return () => { window.clearTimeout(first); window.clearInterval(repeat); };
  }, [check]);

  useEffect(() => {
    if (status.phase === 'checking') {
      if (updateDemo) {
        const timer = window.setTimeout(() => setStatus({ phase: 'downloading', tag: exampleTag, progress: 0 }), 500);
        return () => window.clearTimeout(timer);
      }
      const controller = new AbortController();
      async function readRelease() {
        try {
          const res = await fetch('/updates/check', { method: 'POST', signal: controller.signal });
          if (!res.ok) throw new Error('Release check failed');
          const { tag } = await res.json();
          if (!controller.signal.aborted) setStatus(tag ? { phase: 'published', tag } : { phase: 'empty' });
        } catch {
          if (!controller.signal.aborted) setStatus({ phase: 'error' });
        }
      }
      void readRelease();
      return () => controller.abort();
    }
    if (updateDemo && status.phase === 'downloading') {
      const timer = window.setInterval(() => setStatus(old => {
        if (old.phase !== 'downloading') return old;
        const progress = (old.progress ?? 0) + 10;
        return progress >= 100 ? { phase: 'ready', tag: exampleTag } : { ...old, progress };
      }), 450);
      return () => window.clearInterval(timer);
    }
  }, [status.phase]);

  function finishDemo() {
    if (updateDemo) setStatus(old => old.phase === 'ready' ? { phase: 'done', tag: exampleTag } : old);
  }
  return { status, check, finishDemo, dismissedTag, dismiss: () => setDismissedTag(status.tag ?? '') };
}

type ReleaseUpdate = ReturnType<typeof useReleaseUpdate>;

export function UpdateSettings({ update, blocked }: { update: ReleaseUpdate; blocked: string }) {
  const { phase, tag, progress } = update.status;
  const ready = phase === 'ready';
  const statusText = {
    idle: updateDemo ? '当前示例版本 v0.1.0' : '启动 30 秒后首次检查',
    checking: updateDemo ? '正在检查示例版本…' : '正在查询 GitHub Releases…',
    empty: '暂无已发布的正式版',
    published: '最新正式版 ' + tag,
    error: '无法检查更新，请稍后重试',
    downloading: tag + ' 正在后台下载',
    ready: tag + ' 已下载',
    done: '演示完成 · ' + tag,
  }[phase];
  let action = '检查更新';
  if (phase === 'checking') action = '检查中…';
  if (phase === 'downloading') action = progress + '%';
  if (ready) action = '重启并安装';
  if (phase === 'done') action = '再看一次';
  return <section className="update" aria-label="版本更新" data-update={phase}>
    <div className="row">
      <strong>版本更新<small>{updateDemo ? '演示' : '每 4 小时自动检查'}</small></strong>
      <button className={'update-action' + (ready ? ' install' : '')} disabled={phase === 'checking' || phase === 'downloading' || (ready && !!blocked)}
        onMouseDown={e => e.preventDefault()} onClick={() => { if (!ready) update.check(); else if (!blocked) update.finishDemo(); }}>{action}</button>
    </div>
    <div className="row update-meta"><span role="status">{statusText}</span>
      <a href={phase === 'published' && tag ? releases + '/tag/' + encodeURIComponent(tag) : releases} target="_blank" rel="noreferrer">
        {phase === 'published' ? '前往下载' : 'GitHub Releases'} <ArrowUpRight size={13} /></a>
    </div>
    {phase === 'downloading' && <progress aria-label="更新下载进度" value={progress} max={100} />}
    {ready && blocked && <p className="update-hold">{blocked}</p>}
  </section>;
}

export function UpdateNotice({ update, onOpen }: { update: ReleaseUpdate; onOpen: () => void }) {
  const { phase, tag } = update.status;
  if (!tag || tag === update.dismissedTag || (phase !== 'ready' && phase !== 'published')) return null;
  return <div className="update-notice">
    <DownloadSimple size={17} weight="bold" aria-hidden="true" />
    <span role="status">{updateDemo ? '演示 · ' : ''}{tag} {phase === 'ready' ? '已下载' : '已发布'}</span>
    <button onMouseDown={e => e.preventDefault()} onClick={onOpen}>查看更新</button>
    <button className="dismiss-update" aria-label="收起更新提示" title="稍后处理" onMouseDown={e => e.preventDefault()} onClick={update.dismiss}><X size={14} /></button>
  </div>;
}
