// Run after build: electron tests/windows-input.runtime.cjs
// A fresh Chromium process is essential. The first UIA query initializes accessibility.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
app.setPath('userData', join(process.cwd(), 'release', 'input-validation'));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 440, height: 180, show: false, autoHideMenuBar: true });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<title>EchoBuddy 输入定位测试</title><div contenteditable id="editor">测试输入框</div>'));
  win.show();
  win.focus();
  await win.webContents.executeJavaScript('editor.focus(); getSelection().collapse(editor, 1)');
  await wait(400);
  const helper = spawn(join(process.cwd(), 'dist-native/echo-input.exe'),
    [String(process.ppid), '--only-target', String(process.pid)], { windowsHide: true });
  const lines = createInterface({ input: helper.stdout });
  try {
    for (let i = 0; i < 12; i++) {
      assert.ok(win.isFocused(), 'The test window lost focus');
      const reply = once(lines, 'line', { signal: AbortSignal.timeout(4000) });
      helper.stdin.write('capture 77 3\n');
      const [status] = await reply;
      assert.match(status, /^(captured|captured-tsf|paste-on-stop)$/, 'capture ' + (i + 1) + ': ' + status);
      await wait(100);
    }
    console.log('Chromium initial and repeated capture passed (12/12)');
  } finally { helper.stdin.end(); }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
