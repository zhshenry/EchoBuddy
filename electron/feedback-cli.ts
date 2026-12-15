import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';

const CACHE_MS = 10 * 60 * 1000;
const WINDOWS_DISCOVERY = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$directories = @(
  foreach ($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion', 'HKLM:\Software\Microsoft\Windows\CurrentVersion', 'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion')) {
    Get-ItemProperty -Path "$root\Uninstall\*" -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -match 'WeClaw|UniAssistant|WeLink CLI' } |
      ForEach-Object {
        if ($_.InstallLocation) { $_.InstallLocation.Trim('"') }
        if ($_.DisplayIcon) { [System.IO.Path]::GetDirectoryName(($_.DisplayIcon -replace ',\s*-?\d+$', '').Trim('"')) }
      }
    Get-ItemProperty -Path "$root\App Paths\*" -ErrorAction SilentlyContinue |
      Where-Object { $_.PSChildName -match 'WeClaw|UniAssistant|^welink-cli\.exe$' } |
      ForEach-Object {
        if ($_.'(default)') { [System.IO.Path]::GetDirectoryName($_.'(default)'.Trim('"')) }
      }
  }
  Get-Process -Name '*WeClaw*', '*UniAssistant*', 'welink-cli' -ErrorAction SilentlyContinue |
    ForEach-Object { if ($_.Path) { [System.IO.Path]::GetDirectoryName($_.Path) } }
)
ConvertTo-Json -InputObject @($directories | Where-Object { $_ } | Select-Object -Unique) -Compress
`;

type DiscoveryRunner = (exe: string, args: string[]) => Promise<string>;
const runDiscovery: DiscoveryRunner = (exe, args) => new Promise((resolve, reject) => {
  execFile(exe, args, { windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024 }, (error, stdout) => {
    if (error) reject(error); else resolve(String(stdout));
  });
});
export async function discoverWindowsCliRoots(runner: DiscoveryRunner = runDiscovery): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  try {
    const stdout = await runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_DISCOVERY]);
    const roots: unknown = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
    return Array.isArray(roots) ? roots.filter((root): root is string => typeof root === 'string' && isAbsolute(root)) : [];
  } catch { return []; } // System discovery is optional; manual selection must remain available.
}

function isCliFile(path: unknown): path is string {
  if (typeof path !== 'string' || !isAbsolute(path) || basename(path).toLowerCase() !== 'welink-cli.exe') return false;
  try { return statSync(path).isFile(); } catch { return false; }
}

export class FeedbackCli {
  private readonly path: string;
  private selected?: string;
  private installations: string[] = [];
  private checkedAt?: number;
  private active?: Promise<void>;
  constructor(private readonly directory: string, private readonly roots: string[], private readonly env = process.env,
    private readonly discover: () => Promise<string[]> = discoverWindowsCliRoots, private readonly clock = Date.now) {
    this.path = join(directory, 'welink-cli.json');
    try {
      const saved: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      if (typeof saved === 'string' && isAbsolute(saved) && basename(saved).toLowerCase() === 'welink-cli.exe') this.selected = saved;
    } catch { /* A missing or damaged preference falls back to automatic discovery. */ }
  }
  get selectedPath(): string | undefined { return this.selected; }
  private preferred(): string | undefined {
    return [this.selected, ...this.roots.map(root => join(root, 'welink', 'welink-cli.exe')),
      ...(this.env.PATH ?? this.env.Path ?? '').split(delimiter).filter(Boolean).map(root => resolve(root.replace(/^"|"$/g, ''), 'welink-cli.exe'))].find(isCliFile);
  }
  resolve(): string | undefined {
    return this.preferred() ?? [...this.installations.flatMap(root => [join(root, 'welink-cli.exe'), join(root, 'resources', 'bundled', 'opencode', 'welink-cli.exe')]),
      join(this.env.ProgramFiles || String.raw`C:\Program Files`, 'WeClaw Desktop', 'resources', 'bundled', 'opencode', 'welink-cli.exe')].find(isCliFile);
  }
  select(path?: string): void {
    if (path !== undefined && !isCliFile(path)) throw new Error('请选择存在的 welink-cli.exe 文件。');
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(this.path + '.tmp', JSON.stringify(path ?? null), { mode: 0o600 });
    renameSync(this.path + '.tmp', this.path);
    this.selected = path;
  }
  refresh(force = false): Promise<void> {
    if (this.active) return this.active;
    if (!force && (this.preferred() || this.checkedAt !== undefined && this.clock() - this.checkedAt < CACHE_MS)) return Promise.resolve();
    this.active = this.discover().then(roots => { this.installations = roots; })
      .catch(() => { /* Restricted system queries must not prevent feedback. */ })
      .finally(() => { this.checkedAt = this.clock(); this.active = undefined; });
    return this.active;
  }
}
