import type { AppUpdater } from 'electron-updater';
import type { UpdateStatus } from '../shared/desktop';

export const releasesUrl = 'https://github.com/zhshenry/EchoBuddy/releases';
const manualUpdateMessage = '自动更新已关闭，仍可手动检查和更新。';
type UpdateDriver = Pick<AppUpdater, 'on' | 'checkForUpdates' | 'quitAndInstall' | 'autoDownload' | 'autoInstallOnAppQuit' | 'allowPrerelease' | 'allowDowngrade'>;

// Mirrors the OnoSan updater. The main process owns both the download status and the install guard.
export class AppUpdates {
  private state: UpdateStatus;
  private installing = false;
  private revision = 0;
  private activeRevision = 0;
  private request?: Promise<void>;
  private checking = false;
  private cancelDownload?: () => void;
  private recheck = false;

  constructor(
    current: string, private readonly driver: UpdateDriver | null,
    private readonly publish: (state: UpdateStatus) => void,
    private readonly blocksInstall: () => boolean,
    allowPrerelease = false,
    autoUpdate = true,
  ) {
    this.state = { current, enabled: !!driver, autoUpdate, allowPrerelease, phase: 'idle', version: '', progress: 0,
      message: driver ? autoUpdate ? '启动后自动检查，每 4 小时检查一次。' : manualUpdateMessage : '' };
    if (!driver) return;
    driver.autoInstallOnAppQuit = false;
    this.configure();
    const acceptsEvents = () => this.activeRevision === this.revision && (this.state.autoUpdate || this.checking);
    const accept = (changes: Partial<UpdateStatus>) => { if (acceptsEvents()) this.set(changes); };
    driver.on('checking-for-update', () => accept({ phase: 'checking', message: '正在检查更新…' }));
    driver.on('update-not-available', () => accept({ phase: 'latest', version: '', progress: 0, message: '当前已是最新版本。' }));
    driver.on('update-available', info => accept({ phase: 'downloading', version: info.version, progress: 0, message: `v${info.version} 正在后台下载` }));
    driver.on('download-progress', progress => accept({ progress: Math.max(0, Math.min(100, Math.floor(progress.percent))) }));
    driver.on('update-downloaded', info => accept({ phase: 'ready', version: info.version, progress: 100, message: `v${info.version} 已下载` }));
    driver.on('error', error => { if (acceptsEvents()) this.fail(error); });
  }

  snapshot(): UpdateStatus { return this.state; }
  isInstalling(): boolean { return this.installing; }

  setAutomaticUpdates(value: boolean): boolean {
    if (this.installing) return false;
    if (value === this.state.autoUpdate) return true;
    this.state = { ...this.state, autoUpdate: value };
    if (!value) this.reset();
    else {
      this.configure();
      this.set({});
      void this.checkAutomatically();
    }
    return true;
  }

  setAllowPrerelease(value: boolean): boolean {
    if (this.installing) return false;
    if (value === this.state.allowPrerelease) return true;
    this.state = { ...this.state, allowPrerelease: value };
    this.reset();
    return true;
  }

  private reset(): void {
    this.revision++;
    this.configure();
    this.cancelDownload?.();
    this.set({ phase: 'idle', version: '', progress: 0, message: this.state.autoUpdate ? '' : manualUpdateMessage });
    this.recheck = this.state.autoUpdate;
    void this.checkAutomatically();
  }

  checkAutomatically(): Promise<void> {
    return this.state.autoUpdate ? this.check() : Promise.resolve();
  }

  check(): Promise<void> {
    if (!this.driver || this.installing) return Promise.resolve();
    if (this.request) {
      if (this.activeRevision !== this.revision) this.recheck = true;
      return this.request;
    }
    if (['checking', 'downloading', 'ready'].includes(this.state.phase)) return Promise.resolve();
    this.recheck = false;
    this.activeRevision = this.revision;
    this.driver.autoDownload = true;
    this.checking = true;
    this.request = this.checkCurrent(this.revision).finally(() => {
      this.request = undefined;
      this.checking = false;
      this.cancelDownload = undefined;
      this.driver!.autoDownload = this.state.autoUpdate;
      if (this.recheck) void this.check();
    });
    return this.request;
  }

  private configure(): void {
    if (!this.driver) return;
    this.driver.autoDownload = this.state.autoUpdate;
    this.driver.allowPrerelease = this.state.allowPrerelease;
    this.driver.allowDowngrade = false;
  }

  private async checkCurrent(revision: number): Promise<void> {
    this.set({ phase: 'checking', progress: 0, message: '正在检查更新…' });
    try {
      const result = await this.driver!.checkForUpdates();
      this.cancelDownload = () => result?.cancellationToken?.cancel();
      if (revision !== this.revision) this.cancelDownload();
      await result?.downloadPromise;
      if (revision !== this.revision) return;
      if (!result && this.state.phase === 'checking') this.set({ phase: 'idle', message: '暂时无法检查更新。' });
    }
    catch (error) { if (revision === this.revision) this.fail(error); }
  }

  install(): boolean {
    if (!this.driver || this.installing || this.state.phase !== 'ready' || this.blocksInstall()) return false;
    this.installing = true;
    try {
      this.driver.quitAndInstall(false, true);
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  private fail(error: unknown): void {
    this.installing = false;
    const detail = error instanceof Error ? error.message : String(error);
    const message = /404|ERR_UPDATER_LATEST_VERSION_NOT_FOUND|Cannot find latest|No published/i.test(detail)
      ? '发布页暂时没有可用版本。'
      : '无法检查或安装更新，请稍后重试。';
    this.set({ phase: 'error', progress: 0, message });
  }

  private set(changes: Partial<UpdateStatus>): void {
    this.state = { ...this.state, ...changes };
    this.publish(this.state);
  }
}
