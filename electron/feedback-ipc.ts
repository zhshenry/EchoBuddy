import { app, clipboard, dialog, ipcMain, net, shell, type WebContents } from 'electron';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { FeedbackChannel, FeedbackDelivery, FeedbackProduct } from '../shared/feedback';
import { FeedbackService, recordFeedbackEvent } from './feedback-service';
import { FeedbackNetwork, FEEDBACK_MAINTAINER } from './feedback-network';
import { FeedbackCli } from './feedback-cli';
import { FeedbackCliInstaller } from './feedback-cli-install';
import { FeedbackWelink } from './feedback-welink';
import { FeedbackWelinkLogin } from './feedback-welink-login';

export function registerFeedbackIpc(product: FeedbackProduct, contents: () => WebContents | undefined, rendererUrl: string): void {
  let service: FeedbackService | undefined;
  const directory = join(app.getPath('userData'), 'feedback');
  const tools = join(app.getPath('userData'), 'tools');
  const cli = new FeedbackCli(directory, [process.resourcesPath, join(app.getAppPath(), 'vendor'), tools]);
  const welink = new FeedbackWelink(() => cli.resolve());
  let loginContents: WebContents | undefined;
  const login = new FeedbackWelinkLogin(() => cli.resolve(), file => welink.auth(file), state => {
    const target = contents();
    if (!target || target.isDestroyed()) return;
    if (loginContents !== target) {
      loginContents = target;
      target.once('destroyed', () => { if (loginContents === target) { loginContents = undefined; void login.cancel(); } });
    }
    target.send('feedback:login-state', state);
  });
  const needIdleLogin = () => { if (login.running()) throw new Error('请先完成或结束当前扫码登录，再操作工具或发送摘要。'); };
  const request: typeof fetch = (url, init) => net.fetch(url instanceof URL ? url.href : url, init);
  const installer = new FeedbackCliInstaller(join(tools, 'welink'), request, state => contents()?.send('feedback:cli-install-state', state));
  const network = new FeedbackNetwork(directory, request, () => welink.available());
  const delivery = async (force = false): Promise<FeedbackDelivery> => {
    const [, state] = await Promise.all([cli.refresh(force), network.read(force)]);
    const cliPath = cli.resolve();
    return { ...state, cliAvailable: !!cliPath, cliPath, cliSelectedPath: cli.selectedPath, cliInstall: installer.snapshot(), login: login.snapshot() };
  };
  void delivery().catch(() => {});
  const getService = () => service ??= new FeedbackService(directory, product, app.getVersion(), request);
  try { getService(); } catch { /* A damaged feedback file must not prevent the application from starting. */ }
  const methods = {
    prepare: (description: string, page: string, images?: unknown) => getService().prepare(description, page, images),
    list: () => getService().list(),
    remove: (id: string) => getService().remove(id),
    images: (id: string) => getService().images(id),
    delivery: (force = false) => delivery(force === true),
    setMode: (mode: unknown) => { network.setMode(mode); return delivery(); },
    chooseCli: async () => {
      needIdleLogin();
      const result = await dialog.showOpenDialog({ title: '选择 WeLink 命令行工具', defaultPath: cli.selectedPath ?? cli.resolve(),
        properties: ['openFile'], filters: [{ name: 'WeLink 命令行工具（welink-cli.exe）', extensions: ['exe'] }] });
      if (!result.canceled && result.filePaths[0]) cli.select(result.filePaths[0]);
      return delivery();
    },
    resetCli: async () => { needIdleLogin(); cli.select(); await cli.refresh(true); return delivery(); },
    installCli: async () => { needIdleLogin(); const state = await installer.install(); if (state.phase === 'done') await login.check(); return delivery(); },
    checkLogin: () => login.check(),
    login: (restart = false) => login.start(restart === true),
    cancelLogin: () => login.cancel(),
    openLoginUrl: async () => {
      const url = login.snapshot().url;
      if (!url || new URL(url).protocol !== 'https:') throw new Error('当前没有可打开的登录网页，请重新生成二维码。');
      await shell.openExternal(url);
    },
    openLoginTerminal: () => login.openTerminal(),
    send: async (id: string, channel: FeedbackChannel) => {
      const record = getService().list().find(item => item.payload.feedbackId === id);
      if (!record) throw new Error('找不到本机反馈记录。');
      if (record.status !== 'local') {
        if (channel !== 'online') throw new Error('这条反馈已经在线发送，请查询原反馈状态。');
        return getService().send(id);
      }
      const route = await delivery();
      if (channel !== route.channel) throw new Error('反馈方式已变化，请核对发送位置后再确认。');
      if (channel === 'welink') {
        needIdleLogin();
        const result = await getService().handoff(id, app.getPath('downloads'), FEEDBACK_MAINTAINER, welink);
        if (result.handoff?.state === 'saved' && result.handoff.error) await login.check();
        return result;
      }
      if (channel === 'online') return getService().send(id);
      throw new Error('暂时没有可用的反馈通道。请保存反馈包，或手动选择反馈方式。');
    },
    refresh: (id: string) => getService().refresh(id),
    copy: (id: string) => { clipboard.writeText(getService().payload(id)); },
    copyWelink: async (id: string) => {
      const record = await getService().savePackage(id, app.getPath('downloads'), FEEDBACK_MAINTAINER);
      clipboard.writeText(getService().summary(id, FEEDBACK_MAINTAINER));
      let opened = false;
      try { await shell.openExternal('welink://'); opened = true; } catch { /* Keep the summary and package available for manual delivery. */ }
      return { record, opened };
    },
    export: async (id: string) => {
      const file = getService().packageFile(id);
      const result = await dialog.showSaveDialog({ title: '保存反馈包', defaultPath: join(app.getPath('downloads'), file.name), filters: [{ name: '反馈包', extensions: [file.name.endsWith('.zip') ? 'zip' : 'json'] }] });
      if (result.canceled || !result.filePath) return false;
      await writeFile(result.filePath, file.data, { mode: 0o600 });
      return true;
    },
  };
  for (const [name, handler] of Object.entries(methods)) ipcMain.handle('feedback:' + name, (event, ...args) => {
    const url = new URL(event.senderFrame?.url ?? 'about:blank');
    const allowed = new URL(rendererUrl);
    url.search = ''; url.hash = ''; allowed.search = ''; allowed.hash = '';
    if (event.sender !== contents() || event.senderFrame !== event.sender.mainFrame || url.href !== allowed.href) throw new Error('仅应用设置窗口可操作反馈。');
    return (handler as (...values: unknown[]) => unknown)(...args);
  });
  app.on('before-quit', () => { void login.cancel(); });
  app.on('child-process-gone', (_event, detail) => recordFeedbackEvent({ stage: 'child-process', status: detail.reason, errorCode: String(detail.exitCode) }));
  app.on('web-contents-created', (_event, target) => target.on('render-process-gone', (_gone, detail) => {
    if (target === contents()) recordFeedbackEvent({ stage: 'renderer-process', status: detail.reason, errorCode: String(detail.exitCode) });
  }));
  return;
}
