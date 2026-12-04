const { execFile, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { promisify } = require('node:util');

const bin = resolve(__dirname, '../../dist-native/tsf-probe');
const direct = process.argv.includes('--direct');
if (!process.versions.electron) {
  const profile = mkdtempSync(join(bin, 'chromium-test-'));
  try {
    const run = spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
      env: { ...process.env, ECHOBUDDY_TSF_TEST_PROFILE: profile }, stdio: 'inherit' });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 2;
  } finally {
    if (dirname(resolve(profile)) === bin) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
  return;
}
const { app, BrowserWindow } = require('electron');
const profile = process.env.ECHOBUDDY_TSF_TEST_PROFILE;
if (!profile || dirname(resolve(profile)) !== bin) throw new Error('Start this fixture with Node.');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');

async function run() {
  await app.whenReady();
  const win = new BrowserWindow({ width: 400, height: 180, show: false, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
    <meta charset="utf-8"><title>EchoBuddy TSF 测试</title>
    <label>本地测试 <input id="plain" value="左右"></label>
    <div id="rich" contenteditable="true">左右</div>
    <script>for (const field of [plain,rich]) {
      field.dataset.edits = '0';
      field.oninput = () => field.dataset.edits = String(Number(field.dataset.edits) + 1);
    }</script>`));
  win.show();
  win.focus();
  win.webContents.focus();
  console.log('chromium=' + process.versions.chrome, 'activation=' + (direct ? 'host-assisted' : 'windows'));
  if (process.argv.includes('--wait-for-click')) {
    await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Test window not selected')), 75000);
      document.addEventListener('pointerdown', () => { clearTimeout(timeout); resolve(true); }, { once: true });
    })`);
  }
  for (const id of ['plain', 'rich']) {
    const evaluate = code => win.webContents.executeJavaScript(code);
    const point = await evaluate(`(() => { const r = document.getElementById('${id}').getBoundingClientRect();
      return { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2) }; })()`);
    for (const type of ['mouseDown', 'mouseUp'])
      win.webContents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
    await evaluate(`(() => {
      const field = document.getElementById('${id}');
      field.focus();
      if (field.tagName === 'INPUT') field.setSelectionRange(1, 1);
      else getSelection().collapse(field.firstChild, 1);
    })()`);
    await new Promise(resolve => setTimeout(resolve, 300));
    const focused = await evaluate(`document.hasFocus() && document.activeElement.id === '${id}'`);
    if (!focused) throw new Error('Test editor did not get DOM keyboard focus: ' + id);
    if (direct && id === 'plain') require(join(bin, 'chromium-host.node'));
    const { stdout } = await promisify(execFile)(join(bin, 'tsf-probe.exe'), ['send', String(process.pid), '--now'],
      { windowsHide: true, timeout: 8000 });
    console.log(stdout.trim());
    const result = await evaluate(`(() => {
      const field = document.getElementById('${id}');
      return { value: field.value ?? field.textContent, edits: Number(field.dataset.edits) };
    })()`);
    const matches = result.value === '左【EchoBuddy TSF 测试】右';
    console.log(id, 'inserted_once_at_caret=' + matches, 'input_events=' + result.edits, 'value=' + JSON.stringify(result.value));
    if (!matches) throw new Error('Chromium field verification failed: ' + id);
  }
}

run().then(() => app.exit(0), err => {
  if (err.stdout) console.error(err.stdout);
  console.error(err.message);
  app.exit(2);
});
