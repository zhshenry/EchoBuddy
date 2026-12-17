import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ArrowClockwise, ArrowRight, ChatCircleDots, CloudArrowUp, DownloadSimple, FloppyDisk, ImageSquare, ShieldCheck } from '@phosphor-icons/react';
import { feedbackCanRefreshStatus, feedbackCapsuleState, feedbackStatus, feedbackSummary, feedbackMessageParts, type FeedbackAttachment, type FeedbackBridge, type FeedbackChannel, type FeedbackDelivery, type FeedbackImageUpload, type FeedbackLoginState, type FeedbackMode, type FeedbackRecord } from '../../shared/feedback';
import { describeFeedbackImage, feedbackClipboardImages, feedbackImageBytes, feedbackImageRejection, feedbackImageTransportNote, removeFeedbackImage, takeFeedbackImages, type FeedbackImageDraft } from '../../shared/feedback-images';

function detectionClock(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function FeedbackNetworkStatus({ checking, error, delivery }: {
  checking: boolean;
  error: string;
  delivery?: Pick<FeedbackDelivery, 'company' | 'online' | 'checkedAt'>;
}) {
  const state = feedbackCapsuleState(checking || (!delivery && !error), !!error, delivery?.company || delivery?.online);
  const time = state === 'confirmed' ? detectionClock(delivery?.checkedAt) : '';
  const label = state === 'checking' ? '正在检测…' : state === 'confirmed' ? '反馈通道可用' : '反馈通道不可用';
  return <div className="feedback-network" role="status" aria-busy={state === 'checking' || undefined}>
    <div className="feedback-capsules">
      <span className={`feedback-capsule is-${state}`}><span className="feedback-capsule-dot" />{label}</span>
    </div>
    {time && <span className="feedback-network-note">· {time}</span>}
  </div>;
}

export type FeedbackThumb = { key: string; name: string; label: string; url?: string };

export function FeedbackAttachmentSection({ images, error = '', notice = '', canEdit, disabled = false, onAdd, onRemove }: {
  images: readonly FeedbackThumb[];
  error?: string;
  notice?: string;
  canEdit: boolean;
  disabled?: boolean;
  onAdd?: () => void;
  onRemove?: (key: string) => void;
}) {
  return <div className="feedback-attachments" role="group" aria-label="图片附件">
    <div className="feedback-attachment-head">
      {canEdit ? <>
        <button type="button" disabled={disabled} onClick={onAdd}><ImageSquare size={17} aria-hidden />添加图片</button>
        <small>可选，支持粘贴，最多 5 张</small>
      </> : <span>图片附件（{images.length} 张）</span>}
    </div>
    {!!images.length && <div className="feedback-thumbs">
      {images.map(image => <figure className="feedback-thumb" key={image.key}>
        {image.url ? <img src={image.url} alt="" /> : <span className="feedback-thumb-pending" role="img" aria-label={image.label} />}
        <figcaption title={`${image.label} · ${image.name}`}>{image.label}</figcaption>
        {canEdit && <button type="button" className="feedback-thumb-remove" aria-label={`移除${image.label}`} onClick={() => onRemove?.(image.key)}>×</button>}
      </figure>)}
    </div>}
    {!!images.length && <p className="feedback-muted feedback-attachment-files">图片 {images.length} 张：{images.map(image => image.name).join('、')}</p>}
    {error && <p role="alert" className="feedback-error">{error}</p>}
    {notice && <p className="feedback-image-note" role="status">{notice}</p>}
  </div>;
}

function imageBlob(data: Uint8Array, type = ''): Blob {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return new Blob([copy], type ? { type } : undefined);
}

function imageUrl(data: Uint8Array, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('无法读取图片。'));
    reader.readAsDataURL(imageBlob(data, type));
  });
}

async function bitmapToPng(data: Uint8Array): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(imageBlob(data));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context || !bitmap.width || !bitmap.height) throw new Error('bitmap');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('bitmap');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { bitmap.close(); }
}

function thumbsFrom(images: readonly { key: string; name: string; label: string; url?: string }[]): FeedbackThumb[] {
  return images.map(image => ({ key: image.key, name: image.name, label: image.label, url: image.url }));
}

function savedThumbs(attachments: readonly FeedbackAttachment[], opened?: { id: string; images: FeedbackThumb[] }, id?: string): FeedbackThumb[] {
  if (opened && opened.id === id) return opened.images;
  return attachments.map(item => ({ key: item.name, name: item.name, label: item.label || item.name }));
}

export function FeedbackPanel({ api, product, context = 'settings-about' }: { api: FeedbackBridge; product: string; context?: string }) {
  const key = `feedback-draft:${product}`;
  const [description, setDescription] = useState(() => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } });
  const [drafts, setDrafts] = useState<FeedbackImageDraft[]>([]);
  const [preview, setPreview] = useState<FeedbackRecord>();
  const [opened, setOpened] = useState<{ id: string; images: FeedbackThumb[] }>();
  const [history, setHistory] = useState<FeedbackRecord[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [imageError, setImageError] = useState('');
  const [imageLoadError, setImageLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [handoffMessage, setHandoffMessage] = useState<{ error?: string; notice?: string }>();
  const [pendingDelete, setPendingDelete] = useState<string>();
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [delivery, setDelivery] = useState<FeedbackDelivery>();
  const [checking, setChecking] = useState(true);
  const [networkError, setNetworkError] = useState('');
  const networkRevision = useRef(0);
  const loginRevision = useRef(0);
  const loginRef = useRef<FeedbackLoginState | undefined>(undefined);
  loginRef.current = delivery?.login;
  const gate = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const deletingRef = useRef(false);
  const refreshingRef = useRef(false);
  const moreMenu = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const draftsRef = useRef(drafts);
  const adding = useRef(Promise.resolve());
  const alive = useRef(true);
  const previewRef = useRef(preview);
  const openedRef = useRef(opened);
  previewRef.current = preview;
  openedRef.current = opened;
  const id = useId();
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    let active = true;
    void api.list().then(value => { if (active) setHistory(value); }, () => { if (active) setError('无法读取本机反馈，请重新打开此页。'); });
    return () => { active = false; };
  }, [api]);
  useEffect(() => {
    const feedbackId = preview?.payload.feedbackId;
    const attachments = preview?.attachments ?? [];
    if (!feedbackId || !attachments.length) return;
    let active = true;
    setImageLoadError('');
    void api.images(feedbackId).then(async files => {
      if (!active || previewRef.current?.payload.feedbackId !== feedbackId) return;
      const images = await Promise.all(attachments.map(async item => {
        const file = files.find(entry => entry.name === item.name);
        if (!file) return { key: item.name, name: item.name, label: item.label || item.name };
        return { key: item.name, name: item.name, label: item.label || item.name, url: await imageUrl(file.data, file.type) };
      }));
      if (!active || previewRef.current?.payload.feedbackId !== feedbackId) return;
      setOpened({ id: feedbackId, images });
      if (images.some(item => !item.url)) setImageLoadError('无法读取已保存的图片。');
    }, () => { if (active && previewRef.current?.payload.feedbackId === feedbackId) setImageLoadError('无法读取已保存的图片。'); });
    return () => { active = false; };
  }, [api, preview?.payload.feedbackId, preview?.attachments]);
  async function checkDelivery(force = false) {
    const revision = ++networkRevision.current;
    const authRevision = loginRevision.current;
    setChecking(true); setNetworkError('');
    try {
      const value = await api.delivery(force);
      if (revision === networkRevision.current) setDelivery(current => ({ ...value, login: authRevision === loginRevision.current ? value.login ?? current?.login : current?.login }));
      return value;
    } catch {
      if (revision === networkRevision.current) setNetworkError('无法检测反馈通道，可重新检测或手动选择。');
    } finally { if (revision === networkRevision.current) setChecking(false); }
  }
  useEffect(() => api.onCliInstallState(state => {
    setDelivery(value => value ? { ...value, cliInstall: state } : value);
    if (state.phase === 'done') void checkDelivery();
  }), [api]);
  async function loginAction(action: () => Promise<FeedbackLoginState>) {
    const revision = loginRevision.current;
    const state = await action();
    if (alive.current && revision === loginRevision.current) setDelivery(value => value ? { ...value, login: state } : value);
  }
  useEffect(() => api.onLoginState(state => {
    loginRevision.current++;
    setDelivery(value => value ? { ...value, login: state } : value);
  }), [api]);
  useEffect(() => {
    if (delivery?.channel !== 'welink' || !delivery.company || !delivery.cliPath) return;
    let active = true;
    const revision = loginRevision.current;
    void api.checkLogin().then(state => {
      if (active && revision === loginRevision.current) setDelivery(value => value ? { ...value, login: state } : value);
    })
      .catch(() => { if (active) setHandoffMessage({ error: '无法检查登录状态，请重新检测。' }); });
    return () => { active = false; loginRevision.current++; };
  }, [api, delivery?.cliPath, delivery?.channel, delivery?.company]);
  useEffect(() => () => {
    if (['checking', 'requesting', 'waiting', 'scanned', 'verifying'].includes(loginRef.current?.phase ?? '')) void api.cancelLogin().catch(() => {});
  }, [api]);
  useEffect(() => {
    const check = () => { void checkDelivery(); };
    const recheck = () => { void checkDelivery(true); };
    check();
    const timer = window.setInterval(check, 30000);
    window.addEventListener('online', recheck); window.addEventListener('offline', recheck); window.addEventListener('focus', check);
    return () => {
      networkRevision.current++; window.clearInterval(timer);
      window.removeEventListener('online', recheck); window.removeEventListener('offline', recheck); window.removeEventListener('focus', check);
    };
  }, [api]);
  useEffect(() => { if (preview) previewTitle.current?.focus(); }, [preview?.payload.feedbackId]);
  useEffect(() => {
    if (!preview && returnFocus.current) {
      returnFocus.current = false;
      input.current?.focus();
    }
  }, [preview]);
  function remember(images: FeedbackImageDraft[]) {
    draftsRef.current = images;
    setDrafts(images);
  }
  async function addFilesNow(list: File[], source: 'file' | 'paste') {
    const errors: string[] = [];
    const incoming: FeedbackImageUpload[] = [];
    for (const file of list) {
      const shown = file.name || (source === 'paste' ? '粘贴的图片' : '未命名图片');
      if (file.size > feedbackImageBytes) { errors.push(feedbackImageRejection('size', shown)); continue; }
      let data: Uint8Array;
      try { data = new Uint8Array(await file.arrayBuffer()); }
      catch { errors.push(feedbackImageRejection('type', shown)); continue; }
      if (source === 'paste' && describeFeedbackImage(data) === 'bmp') {
        try { data = await bitmapToPng(data); }
        catch { errors.push(feedbackImageRejection('bitmap', shown)); continue; }
      }
      incoming.push({ key: crypto.randomUUID(), name: file.name, source, data });
    }
    if (!alive.current) return;
    const result = takeFeedbackImages(draftsRef.current, incoming);
    const next = await Promise.all(result.images.map(async item => item.url ? item : { ...item, url: await imageUrl(item.data, item.type) }));
    remember(next);
    setImageError(errors.concat(result.error).filter(Boolean).join(''));
  }
  function addFiles(list: File[], source: 'file' | 'paste') {
    const run = adding.current.then(() => addFilesNow(list, source));
    adding.current = run.then(() => undefined, () => undefined);
    return run;
  }
  function removeImage(imageKey: string) {
    remember(removeFeedbackImage(draftsRef.current, imageKey));
  }
  async function onPaste(event: ClipboardEvent<HTMLFormElement>) {
    if (preview || busy) return;
    const files = [...event.clipboardData.files];
    const itemFiles = [...event.clipboardData.items].flatMap(item => item.kind === 'file' ? [item.getAsFile()].filter((file): file is File => !!file) : []);
    const images = feedbackClipboardImages(files, itemFiles);
    if (!images) return;
    event.preventDefault();
    await addFiles(images, 'paste');
  }
  function askDelete(target: string) {
    setDeleteError('');
    setPendingDelete(target);
    const dialog = deleteDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }
  function finishRemoved(target: string) {
    if (openedRef.current?.id === target) {
      openedRef.current = undefined;
      setOpened(undefined);
    }
    if (previewRef.current?.payload.feedbackId === target) {
      previewRef.current = undefined;
      returnFocus.current = true;
      setPreview(undefined);
    }
  }
  async function confirmDelete() {
    const target = pendingDelete;
    if (!target || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.remove(target);
      if (!alive.current) return;
      let next: FeedbackRecord[] | undefined;
      try { next = await api.list(); } catch { next = undefined; }
      if (!alive.current) return;
      if (next?.some(item => item.payload.feedbackId === target)) {
        setHistory(next);
        setDeleteError('无法删除本机反馈，记录仍保留。');
        return;
      }
      setHistory(current => next ?? current?.filter(item => item.payload.feedbackId !== target));
      finishRemoved(target);
      if (deleteDialog.current?.open) deleteDialog.current.close();
    } catch (cause) {
      if (!alive.current) return;
      const message = cause instanceof Error && cause.message ? cause.message : '无法删除本机反馈，请重试。';
      let next: FeedbackRecord[] | undefined;
      try { next = await api.list(); } catch { next = undefined; }
      if (!alive.current) return;
      if (next) setHistory(next);
      if (next && !next.some(item => item.payload.feedbackId === target)) {
        finishRemoved(target);
        setError(message);
        if (deleteDialog.current?.open) deleteDialog.current.close();
        return;
      }
      setDeleteError(message);
    } finally {
      deletingRef.current = false;
      if (alive.current) setDeleting(false);
    }
  }
  async function act(action: () => Promise<void>, reportError: (message: string) => void = setError) {
    if (gate.current) return;
    gate.current = true; setBusy(true); setError(''); setNotice(''); setHandoffMessage(undefined);
    try { await action(); } catch (cause) { reportError(cause instanceof Error ? cause.message : '操作未完成，请重试。'); }
    finally { gate.current = false; setBusy(false); }
  }
  function handoffAction(action: () => Promise<void>) {
    return act(action, error => setHandoffMessage({ error }));
  }
  async function changeCli(automatic = false) {
    await handoffAction(async () => {
      const value = await (automatic ? api.resetCli() : api.chooseCli());
      networkRevision.current++; setChecking(false); setNetworkError(''); setDelivery(value);
    });
  }
  function closeMore() {
    const menu = moreMenu.current;
    if (!menu || typeof menu.hidePopover !== 'function') return;
    try { menu.hidePopover(); } catch { /* The menu is already closed, or this environment has no popover. */ }
  }
  function onMoreKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') { closeMore(); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : event.key === 'ArrowDown' ? (current + 1) % items.length
          : (current <= 0 ? items.length - 1 : current - 1);
    items[next]?.focus({ preventScroll: true });
  }
  async function refreshStatuses() {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    let failed = false;
    const refreshed = new Map<string, FeedbackRecord>();
    try {
      const current = await api.list();
      if (!alive.current) return;
      for (const record of current) {
        if (!feedbackCanRefreshStatus(record)) continue;
        try { refreshed.set(record.payload.feedbackId, await api.refresh(record.payload.feedbackId)); }
        catch { failed = true; }
      }
      if (!alive.current) return;
      let next: FeedbackRecord[] | undefined;
      try { next = await api.list(); } catch { failed = true; }
      if (!alive.current) return;
      if (next) setHistory(next);
      else if (refreshed.size) setHistory(existing => existing?.map(item => refreshed.get(item.payload.feedbackId) ?? item));
      const openId = previewRef.current?.payload.feedbackId;
      if (openId && refreshed.has(openId)) {
        const updated = next?.find(item => item.payload.feedbackId === openId) ?? refreshed.get(openId);
        if (updated) setPreview(updated);
      }
      if (failed) setError('部分反馈状态暂时无法刷新，已保留上次记录。');
    } catch {
      if (alive.current) setError('无法刷新反馈状态，请稍后重试。');
    } finally {
      refreshingRef.current = false;
      if (alive.current) setRefreshing(false);
    }
  }
  async function update(record: FeedbackRecord) {
    setPreview(record); setHistory(await api.list());
    if (record.status === 'submitted' && !record.error || (record.status === 'pending' && !record.error) || record.handoff?.state === 'sent') {
      setDescription(''); localStorage.removeItem(key);
      remember([]);
      setNotice(record.images?.status === 'pending' ? '服务器已接收反馈和图片，正在转交到 Issue。'
        : record.status === 'submitted' ? '反馈已提交，可在下方查看处理状态。' : record.handoff?.state === 'sent'
        ? '摘要已发给维护人，请继续把下载文件夹中的完整反馈包发给对方。' : '反馈已接收，正在转交。');
    }
  }
  const pending = !!preview && (preview.status === 'local' || preview.status === 'pending');
  const company = !checking && !networkError && delivery?.company;
  const channel: FeedbackChannel | undefined = preview && preview.status !== 'local' ? 'online'
    : checking || networkError || (delivery?.channel === 'welink' && !company) ? 'unavailable' : delivery?.channel;
  const handedOff = !!preview?.handoff && preview.handoff.state !== 'saved';
  const welink = channel === 'welink';
  const installing = welink && !!delivery?.cliInstall && ['checking', 'downloading', 'verifying'].includes(delivery.cliInstall.phase);
  const qrActive = ['requesting', 'waiting', 'scanned', 'verifying'].includes(delivery?.login?.phase ?? '');
  const loggingIn = welink && (qrActive || delivery?.login?.phase === 'checking');
  const transport = feedbackImageTransportNote(channel, preview ? preview.attachments?.length ?? 0 : drafts.length, !!preview, preview?.images);
  const uploadImages = channel === 'online' && !!preview?.attachments?.length && !preview.images && preview.status !== 'local';
  const routing = <div className="feedback-routing">
      <div className="feedback-route-controls">
        <label htmlFor={`${id}-mode`}>反馈方式</label>
        <select id={`${id}-mode`} value={delivery?.mode ?? 'auto'} disabled={busy || checking || installing || loggingIn || !!preview && preview.status !== 'local'} onChange={event => {
          const mode = event.target.value as FeedbackMode;
          void act(async () => {
            const revision = ++networkRevision.current;
            const value = await api.setMode(mode);
            if (revision === networkRevision.current) { setNetworkError(''); setDelivery(value); }
          });
        }}>
          <option value="auto">自动选择</option><option value="online">在线提交</option>
          {company ? <option value="intranet">转交维护人</option>
            : delivery?.mode === 'intranet' && <option value="intranet" disabled>{checking ? '手动选择' : '所选方式不可用'}</option>}
        </select>
        <div className="feedback-detection">
          <FeedbackNetworkStatus checking={checking} error={networkError} delivery={delivery} />
          {!checking && <button type="button" disabled={busy || installing || loggingIn} onClick={() => void checkDelivery(true)}>
            <ArrowClockwise size={15} aria-hidden />重新检测
          </button>}
        </div>
      </div>
      {!checking && <div className="feedback-destination">
        <div className="feedback-recipient">
          {welink ? <ChatCircleDots size={22} aria-hidden /> : channel === 'online' ? <CloudArrowUp size={22} aria-hidden /> : <FloppyDisk size={22} aria-hidden />}
          <div>
            <strong>{welink ? (preview ? `WeLink 维护人 ${delivery?.receiver}` : '转交维护人') : channel === 'online' ? '在线反馈服务' : '仅保存在本机'}</strong>
            <p>{welink ? '发送摘要后，请将完整反馈包发给维护人。' : channel === 'online' ? '提交后可在「我的反馈」中查询处理状态。'
              : '你可以手动选择反馈方式，或保存反馈包。'}</p>
          </div>
        </div>
        {welink && (preview || !delivery?.cliAvailable || delivery.login?.phase !== 'ready' || installing) && <div className="feedback-cli">
          <div className="feedback-cli-info">
            <strong>{delivery?.cliAvailable
              ? '已找到 WeLink 命令行工具，发送前会检查登录状态。' : installing ? '正在安装 WeLink 命令行工具' : '未找到 WeLink 命令行工具'}</strong>
            {!delivery?.cliAvailable && !installing && <p>一键安装需要连接公司内网或 VPN。</p>}
            {delivery?.cliPath && <p className="feedback-cli-path">{delivery.cliSelectedPath === delivery.cliPath ? '手动选择' : '自动找到'}：{delivery.cliPath}</p>}
            {delivery?.cliSelectedPath && delivery.cliSelectedPath !== delivery.cliPath && <p>已保存的工具路径已失效。{delivery.cliAvailable ? '当前使用自动找到的工具。' : '请重新选择或恢复自动查找。'}</p>}
          </div>
          <div className="feedback-cli-controls">
            {(!delivery?.cliAvailable || installing) && <button type="button" className="feedback-install" disabled={busy || checking || installing || loggingIn} onClick={() => void handoffAction(async () => {
              const value = await api.installCli();
              networkRevision.current++; setChecking(false); setNetworkError(''); setDelivery(value);
              if (value.cliInstall?.phase === 'done') setNotice('工具已安装。');
            })}><DownloadSimple size={16} aria-hidden />{installing ? '安装中…' : delivery?.cliInstall?.phase === 'error' ? '重试安装' : '一键安装工具'}</button>}
            <button type="button" disabled={busy || checking || installing || loggingIn} onClick={() => void changeCli()}>{delivery?.cliSelectedPath ? '重新选择工具' : '选择命令行工具'}</button>
            {delivery?.cliSelectedPath && <button type="button" disabled={busy || checking || installing || loggingIn} onClick={() => void changeCli(true)}>恢复自动查找</button>}
          </div>
          {!delivery?.cliAvailable && !installing && <p className="feedback-muted">预览后可在「更多」中复制摘要，手动发送。</p>}
          {installing && <p className="feedback-muted" role="status">{delivery?.cliInstall?.message || '正在安装 WeLink 命令行工具…'}</p>}
          {!delivery?.cliAvailable && delivery?.cliInstall?.phase === 'error' && <p className="feedback-error" role="alert">{delivery.cliInstall.message}</p>}
          {delivery?.cliAvailable && <div className="feedback-login" aria-label="WeLink 登录">
            <p className={delivery.login?.phase === 'error' ? 'feedback-error' : 'feedback-muted'} role={delivery.login?.phase === 'error' ? 'alert' : 'status'}>{delivery.login?.message || '尚未检查 WeLink 命令行登录状态。'}</p>
            {delivery.login?.qr && delivery.login.phase === 'waiting' && <img className="feedback-login-qr" src={delivery.login.qr} alt="WeLink 登录二维码，请用手机 WeLink 扫码" />}
            {delivery.login?.phase !== 'ready' && <p className="feedback-muted">请先打开并登录本机 WeLink 桌面端，再用手机扫码确认。</p>}
            <div className="feedback-login-controls">
              {delivery.login?.phase !== 'ready' && <button type="button" disabled={busy || installing || delivery.login?.phase === 'checking'} onClick={() => void handoffAction(() => loginAction(() => api.login(qrActive || delivery.login?.phase === 'error')))}>{qrActive || delivery.login?.phase === 'error' ? '重新生成二维码' : '扫码登录'}</button>}
              <button type="button" disabled={busy || installing} onClick={() => void handoffAction(() => loginAction(() => api.checkLogin()))}>检查登录状态</button>
              {delivery.login?.url && <button type="button" disabled={busy || installing} onClick={() => void handoffAction(() => api.openLoginUrl())}>在浏览器中扫码</button>}
              {delivery.login?.phase !== 'ready' && <button type="button" disabled={busy || installing} onClick={() => void handoffAction(() => loginAction(() => api.openLoginTerminal()))}>在命令行窗口中登录</button>}
              {qrActive && <button type="button" onClick={() => void loginAction(() => api.cancelLogin()).catch(() => setError('未能结束本次登录，请稍后重试。'))}>结束本次扫码</button>}
            </div>
          </div>}
        </div>}
      </div>}
    </div>;
  const attachments = <FeedbackAttachmentSection
    images={preview ? savedThumbs(preview.attachments ?? [], opened, preview.payload.feedbackId) : thumbsFrom(drafts)}
    error={preview ? imageLoadError : imageError}
    notice={transport}
    canEdit={!preview}
    disabled={busy}
    onAdd={() => picker.current?.click()}
    onRemove={removeImage} />;
  return <section className="settings-section feedback-panel" aria-label="问题反馈">
    <header className="row feedback-heading">
      <h2 id={`${id}-title`} ref={previewTitle} tabIndex={preview ? -1 : undefined}>
        {preview ? '核对反馈内容' : <label htmlFor={`${id}-description`}>问题描述</label>}
      </h2>
      {preview ? <span className="feedback-status" role="status">{feedbackStatus(preview)}</span>
        : <span className="feedback-limit">{description.length} / 4000</span>}
    </header>
    {!preview ? <form noValidate onPasteCapture={event => { void onPaste(event); }} onSubmit={event => { event.preventDefault(); void act(async () => {
      if (!description.trim()) { setError('请填写问题描述。'); input.current?.focus(); return; }
      await adding.current;
      const images = draftsRef.current.map(({ key: imageKey, originalName, source, data }) => ({ key: imageKey, name: originalName, source, data }));
      setPreview(await api.prepare(description, context, images)); setHistory(await api.list()); setImageError('');
    }); }}>
      <div className="feedback-editor">
        <textarea ref={input} id={`${id}-description`} maxLength={4000} rows={4} value={description} disabled={busy} style={{ resize: 'none' }}
          placeholder="请描述你的操作、预期结果和实际遇到的问题"
          aria-describedby={`${id}-help`} onChange={event => { const value = event.target.value; setDescription(value); try { localStorage.setItem(key, value); } catch { setError('无法保存本机草稿，请先复制问题描述。'); } }} />
        {attachments}
      </div>
      <input ref={picker} className="visually-hidden" tabIndex={-1} aria-hidden="true" type="file" multiple
        accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
        onChange={event => { const list = [...event.target.files ?? []]; event.target.value = ''; if (list.length) void addFiles(list, 'file'); }} />
      {routing}
      <div className="feedback-compose-footer">
        <p id={`${id}-help`} className="feedback-muted"><ShieldCheck size={17} aria-hidden /><span>自动附带版本、系统和近期操作诊断。<br />不自动读取聊天、记忆、录音或文件。</span></p>
        <div className="feedback-actions"><button type="submit" className="feedback-primary" disabled={busy || !description.trim()}>{busy ? '准备中…' : '预览反馈'}<ArrowRight size={16} aria-hidden /></button></div>
      </div>
    </form> : <div className="feedback-preview">
      {routing}
      <p className="feedback-description">{preview.payload.description}</p>
      <dl><div><dt>产品版本</dt><dd>{product} · {preview.payload.appVersion}</dd></div><div><dt>反馈编号</dt><dd>{preview.payload.feedbackId}</dd></div></dl>
      {welink && <details className="feedback-diagnostics"><summary>查看将发给维护人的摘要</summary>
        <p className="feedback-muted">含最近异常与关键操作，最多分两条发送。以下内容已脱敏。</p>
        {feedbackMessageParts(feedbackSummary(preview.payload, delivery!.receiver, preview.attachments ?? [])).map((part, index) => <pre key={index} className="feedback-summary">{part}</pre>)}
      </details>}
      <details className="feedback-diagnostics"><summary>查看将附带的诊断</summary><pre>{JSON.stringify(preview.payload.diagnostics, null, 2)}</pre></details>
      <p className="feedback-muted">内容仅供维护人员查看。请检查描述和诊断中是否还包含不希望发送的信息。</p>
      {!!preview.attachments?.length && attachments}
      {preview.error && <p role="alert" className="feedback-error">{preview.error}</p>}
      {preview.handoff && <p className="feedback-muted">完整反馈包：{preview.handoff.packagePath}</p>}
      {welink && preview.handoff?.error && <p role="alert" className="feedback-error">{preview.handoff.error}</p>}
      <div className="feedback-actions">
        <button type="button" disabled={busy} onClick={() => { setPreview(undefined); requestAnimationFrame(() => input.current?.focus()); }}>返回填写</button>
        <button type="button" className="feedback-more" popoverTarget={`${id}-more`} aria-haspopup="menu" disabled={busy || deleting || refreshing}>更多</button>
        <button type="button" className="feedback-primary" disabled={busy || refreshing || checking || installing || loggingIn || preview.status === 'failed' || preview.status === 'local' && !handedOff && (!channel || channel === 'unavailable' || welink && (!delivery?.cliAvailable || delivery.login?.phase !== 'ready'))} onClick={() => void (welink ? handoffAction : act)(async () => {
          try { await update(await (uploadImages || pending && !handedOff ? api.send(preview.payload.feedbackId, channel!) : api.refresh(preview.payload.feedbackId))); }
          finally { await checkDelivery(); }
        })}>
          {busy ? '处理中…' : uploadImages ? '补传图片' : handedOff || !pending ? '查询处理状态' : welink ? '确认发送摘要' : preview.status === 'local' ? '确认发送' : '重试发送 / 查询'}
        </button>
      </div>
      <div id={`${id}-more`} ref={moreMenu} popover="auto" className="feedback-more-menu" role="menu" aria-label="更多反馈操作"
        onToggle={event => { if (event.newState === 'open') event.currentTarget.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true }); }}
        onKeyDown={onMoreKeyDown}>
        <button type="button" role="menuitem" tabIndex={-1} disabled={busy || refreshing} onClick={() => { closeMore(); void act(async () => { await api.copy(preview.payload.feedbackId); setNotice(preview.attachments?.length ? '已复制反馈文字和诊断。图片在反馈包中，尚未发送。' : '已复制反馈内容，尚未发送。'); }); }}>复制反馈</button>
        <button type="button" role="menuitem" tabIndex={-1} disabled={busy || refreshing} onClick={() => { closeMore(); void act(async () => { if (await api.export(preview.payload.feedbackId)) setNotice(preview.attachments?.length ? '反馈包已保存，内含图片，尚未因此发送。' : '反馈包已保存，尚未因此发送。'); }); }}>保存反馈包</button>
        {welink && <button type="button" role="menuitem" tabIndex={-1} disabled={busy || refreshing} onClick={() => { closeMore(); void handoffAction(async () => {
          const result = await api.copyWelink(preview.payload.feedbackId); await update(result.record);
          setHandoffMessage({ notice: result.opened ? `摘要已复制，请在 WeLink 中发给 ${delivery?.receiver ?? preview.handoff?.receiver}，并附上下载文件夹中的反馈包。`
            : `摘要已复制。请手动打开 WeLink 发给 ${delivery?.receiver ?? preview.handoff?.receiver}，并附上反馈包。` });
        }); }}>复制摘要并打开 WeLink</button>}
        <div className="feedback-more-separator" role="separator" />
        <button type="button" role="menuitem" className="feedback-more-delete" tabIndex={-1} disabled={busy || deleting || refreshing} onClick={() => { closeMore(); askDelete(preview.payload.feedbackId); }}>删除本条反馈</button>
      </div>
    </div>}
    {error && <p role="alert" className="feedback-error">{error}</p>}
    {notice && <p role="status" className="feedback-notice">{notice}</p>}
    {welink && handoffMessage?.error && <p role="alert" className="feedback-error">{handoffMessage.error}</p>}
    {welink && preview && handoffMessage?.notice && <p role="status" className="feedback-notice">{handoffMessage.notice}</p>}
    <dialog ref={deleteDialog} className="settings-confirm-dialog" role="alertdialog"
      aria-labelledby={`${id}-delete-title`} aria-describedby={`${id}-delete-description`}
      onCancel={event => { if (deletingRef.current) event.preventDefault(); }}
      onClose={() => { setPendingDelete(undefined); setDeleteError(''); }}>
      <h3 id={`${id}-delete-title`}>删除本机反馈记录？</h3>
      <p id={`${id}-delete-description`}>只会从这台设备移除这条反馈记录，以及应用数据目录中这条反馈的图片。不会撤回已经提交到反馈服务的报告，也不会撤回已经发出的摘要，并且不会自动删除此前保存到下载文件夹的反馈包。</p>
      {deleteError && <p className="feedback-error" role="alert">{deleteError}</p>}
      <div className="settings-confirm-actions">
        <button type="button" disabled={deleting} onClick={() => deleteDialog.current?.close()}>取消</button>
        <button type="button" className="settings-confirm" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? '正在删除…' : '删除'}</button>
      </div>
    </dialog>
    <div className="feedback-history">
      <div className="feedback-history-heading">
        <button type="button" className="feedback-history-disclosure" aria-expanded={historyOpen} aria-controls={`${id}-history`}
          onClick={() => setHistoryOpen(open => !open)}>
          <span className="feedback-history-caret" aria-hidden="true" />
          <span>我的反馈{history ? `（${history.length}）` : ''}</span>
        </button>
        <button type="button" className="feedback-history-refresh" aria-busy={refreshing || undefined} disabled={refreshing}
          onClick={() => void refreshStatuses()}>{refreshing ? '正在刷新…' : '刷新状态'}</button>
      </div>
      <div id={`${id}-history`} hidden={!historyOpen}>
      {history === undefined ? <p role="status">正在读取本机记录…</p> : !history.length ? <p className="feedback-muted">还没有反馈记录。</p> :
        <ul>{history.map(record => {
          const title = record.payload.description.split('\n')[0];
          return <li key={record.payload.feedbackId}>
            <div className="feedback-history-row">
              <button type="button" className="feedback-history-open" disabled={busy || deleting} onClick={() => { setError(''); setNotice(''); setHandoffMessage(undefined); setPreview(record); }}>
                <span>{title}</span><small>{new Date(record.createdAt).toLocaleString('zh-CN')} · {feedbackStatus(record)}</small>
              </button>
              <button type="button" className="feedback-history-delete" disabled={busy || deleting || refreshing} onClick={() => askDelete(record.payload.feedbackId)}>删除</button>
            </div>
          </li>;
        })}</ul>}
      </div>
    </div>
  </section>;
}
