import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Review this isolated prototype through Chrome's protocol. No user browser or app is touched.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'screenshots');
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(path.join(tmpdir(), 'echobuddy-ai-review-'));
const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-extensions',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let diagnostics = '';
chrome.stderr.on('data', data => { diagnostics = (diagnostics + data).slice(-1200); });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;
let serial = 0;
const pending = new Map();
const errors = [];
const checks = [];
const requests = new Set();
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++serial;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Protocol timeout: ${method}`)); }, 10000);
  pending.set(id, { resolve, reject, timer });
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}
async function wait(expression) {
  for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await sleep(80); }
  throw new Error(`UI wait failed: ${expression}`);
}
async function click(selector, text) {
  const point = await evaluate(`(()=>{const list=[...document.querySelectorAll(${JSON.stringify(selector)})];const e=list.find(x=>${text === undefined ? 'true' : `x.textContent.trim()===${JSON.stringify(text)}`});if(!e||e.disabled)throw Error('Button unavailable: '+${JSON.stringify(text ?? selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await sleep(70);
}
async function choose(selector, value) {
  await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await sleep(80);
}
async function screenshot(name, selector) {
  const clip = selector ? await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`) : undefined;
  const image = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, ...(clip ? { clip } : {}) });
  writeFileSync(path.join(shots, name), Buffer.from(image.data, 'base64'));
}
async function check(name, expression) {
  if (!await evaluate(expression)) throw new Error(`Review failed: ${name}`);
  checks.push(name); console.log(`PASS ${name}`);
}
async function record() { await click('[aria-label="开始录音"]'); await click('[aria-label="停止录音"]'); await wait(`!!document.querySelector('.eb-result-status')`); }
async function view(label) { await click('.eb-review-tabs>button', label); }
async function mode(label) { await click('.eb-widget [aria-label="文字处理"]>button', label); }

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !existsSync(portFile); i++) await sleep(80);
  if (!existsSync(portFile)) throw new Error(`Chrome did not initialize: ${diagnostics}`);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const request = pending.get(message.id); pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text);
    else if (message.method === 'Network.requestWillBeSent') requests.add(message.params.request.url);
  });
  await call('Runtime.enable'); await call('Page.enable'); await call('Log.enable'); await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: 'http://127.0.0.1:43931/' });
  await wait(`!!document.querySelector('.eb-widget')`);
  await check('original is the initial mode', `document.querySelector('.eb-widget [aria-label="文字处理"] button[aria-pressed="true"]').textContent==='原文'`);
  await check('processing beta badge is beside the widget label', `document.querySelector('.eb-widget .eb-processing-title')?.textContent==='文字处理beta'`);
  await check('floating widget has no feedback entry', `!document.querySelector('.eb-widget').textContent.includes('问题反馈')&&!document.querySelector('.eb-widget').textContent.includes('前往反馈')`);
  await mode('整理'); await screenshot('01-dictation.png');
  await record();
  await check('tidied result writes once', `document.querySelector('[aria-label="目标输入框"]').value.includes('计划于 12 月 7 日发布')&&document.querySelectorAll('.eb-result-panel .eb-soft').length===0`);
  const before = await evaluate(`document.querySelector('[aria-label="目标输入框"]').value`);
  await click('.eb-result-tabs>button', '识别原文'); await click('.eb-result-tabs>button', '处理结果');
  await check('switching result tabs never reinserts', `document.querySelector('[aria-label="目标输入框"]').value===${JSON.stringify(before)}`);
  await screenshot('02-tidied-result.png');
  await click('[aria-label="浮窗设置"]'); await mode('翻译');
  await check('translation reveals language choice', `!!document.querySelector('[aria-label="目标语言"]')`);
  await record(); await check('translation produces English', `document.querySelector('[aria-label="目标输入框"]').value.includes('Release is planned for December 7')`);
  await screenshot('03-translation.png');
  await click('[aria-label="开始录音"]'); await click('[aria-label="停止录音"]'); await click('.eb-generating .eb-button', '取消翻译');
  const afterCancel = await evaluate(`document.querySelector('[aria-label="目标输入框"]').value`);
  await sleep(1900);
  await check('cancelled translation cannot write a late result', `document.querySelector('[aria-label="目标输入框"]').value===${JSON.stringify(afterCancel)}&&document.querySelector('.eb-result-status').textContent.includes('已取消')`);
  await choose('[aria-label="演示状态"]', 'offline'); await record();
  await check('failed translation preserves original without insertion', `document.querySelector('[aria-label="目标输入框"]').value===''&&document.querySelector('.eb-result-status').textContent.includes('原文已保留')`);
  await screenshot('04-translation-failure.png');
  await click('.eb-result-panel .eb-button', '写入原文');
  await check('explicit original fallback inserts once', `document.querySelector('[aria-label="目标输入框"]').value.startsWith('嗯，今天')&&!document.querySelector('.eb-result-panel .eb-soft')`);
  await choose('[aria-label="演示状态"]', 'moved'); await mode('整理'); await record();
  await check('moved caret retains processed text', `document.querySelector('[aria-label="目标输入框"]').value===''&&!!document.querySelector('.eb-result-panel .eb-soft')`);
  await screenshot('05-retained-result.png'); await click('.eb-result-panel .eb-soft', '写入当前光标');
  await check('manual insertion completes retained result', `document.querySelector('[aria-label="目标输入框"]').value.startsWith('EchoBuddy')&&!document.querySelector('.eb-result-panel .eb-soft')`);
  await choose('[aria-label="演示状态"]', 'normal'); await view('语音设置');
  await check('voice processing keeps the same beta badge', `document.querySelector('.eb-voice-settings .eb-processing-title')?.textContent==='文字处理beta'`);
  await check('feedback remains in the settings sidebar', `!!document.querySelector('.eb-sidebar [aria-label="问题反馈"]')`);
  await check('LLM service scope and local speech are explicit', `document.querySelector('.eb-voice-settings').textContent.includes('AI 文字服务（LLM）')&&document.querySelector('.eb-voice-settings').textContent.includes('用于听写文字整理、文字翻译和会议摘要')&&document.querySelector('.eb-voice-settings').textContent.includes('语音识别和声纹匹配仍在本机完成')`);
  await click('.eb-voice-settings [aria-label="写入时机"]>button', '流式输入');
  await check('streaming switches to original', `document.querySelector('.eb-voice-settings [aria-label="文字处理"] button[aria-pressed="true"]').textContent==='原文'`);
  await click('.eb-voice-settings [aria-label="文字处理"]>button', '整理');
  await check('AI switches to sentence timing', `document.querySelector('.eb-voice-settings [aria-label="写入时机"] button[aria-pressed="true"]').textContent==='整句写入'`);
  await check('voice first row uses canonical type scale', `getComputedStyle(document.querySelector('.eb-voice-settings h2')).fontSize==='13px'&&getComputedStyle(document.querySelector('.eb-voice-settings h2')).fontWeight==='600'`);
  await screenshot('06-settings.png'); await screenshot('06-settings-window.png', '.eb-window');
  await click('.eb-settings-section .eb-button', '配置模型'); await click('.eb-dialog .eb-button', '测试连接');
  await wait(`document.querySelector('.eb-dialog-status').textContent.includes('连接成功')`);
  await screenshot('07-service-dialog.png'); await click('.eb-dialog .eb-primary', '保存');
  await check('saving config returns to same page', `!document.querySelector('dialog')&&!!document.querySelector('.eb-voice-settings')`);
  await click('.eb-settings-section .eb-button', '配置模型'); await click('.eb-dialog .eb-link', '移除连接');
  await check('removing AI keeps the voice settings available', `document.querySelector('.eb-service-summary').textContent.includes('尚未配置')`);
  await view('听写浮窗'); await mode('原文'); await record();
  await check('original dictation works without AI configuration', `document.querySelector('[aria-label="目标输入框"]').value.startsWith('嗯，今天')&&document.querySelector('.eb-result-status').textContent.includes('已写入')`);
  await view('语音设置'); await click('.eb-settings-section .eb-button', '配置模型');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await check('Escape closes service dialog', `!document.querySelector('dialog')`);
  await click('.eb-settings-section .eb-button', '配置模型'); await click('.eb-dialog .eb-primary', '保存');
  const voiceHeight = await evaluate(`document.querySelector('.eb-window').getBoundingClientRect().height`);
  await view('会议摘要');
  await check('meeting uses the same window size', `document.querySelector('.eb-window').getBoundingClientRect().height===${voiceHeight}`);
  await click('.eb-summary-empty .eb-soft', '生成摘要'); await wait(`!!document.querySelector('.eb-summary-actions')`);
  await check('summary links to real transcript IDs', `document.querySelectorAll('.eb-source-link').length===8`);
  await screenshot('08-meeting-summary.png'); await screenshot('08-meeting-window.png', '.eb-window');
  await evaluate(`document.querySelector('.eb-meeting-review').scrollTop=9999`); await screenshot('08-meeting-pending.png');
  await click('.eb-source-link', '01:05');
  await check('source click locates transcript and playback', `document.querySelector('.eb-meeting-tabs [aria-selected="true"]').textContent==='转写原文'&&document.querySelector('[aria-label="录音播放进度"]').value==='65'&&document.querySelector('[data-line="l3"]').classList.contains('is-highlighted')`);
  await screenshot('09-source-jump.png');
  await click('.eb-meeting-tabs>button', '会议摘要'); await click('.eb-summary-actions .eb-link', '重新生成'); await click('.eb-summary-empty .eb-button', '取消生成'); await sleep(2100);
  await check('cancelled regeneration preserves the previous summary', `!!document.querySelector('.eb-summary-actions')&&document.querySelectorAll('.eb-source-link').length===8`);
  await choose('[aria-label="演示状态"]', 'offline'); await click('.eb-summary-actions .eb-link', '重新生成');
  await wait(`document.querySelector('.eb-summary [role="status"]')?.textContent.includes('保留上一次')`);
  await check('failed regeneration preserves previous results', `!!document.querySelector('.eb-summary-actions')&&document.querySelectorAll('.eb-source-link').length===8`);
  await screenshot('09-preserved-summary.png');
  await view('语音设置'); await view('会议摘要'); await click('.eb-summary-empty .eb-soft', '生成摘要');
  await wait(`document.querySelector('.eb-summary-empty h2')?.textContent==='暂时无法生成摘要'`);
  await click('.eb-meeting-tabs>button', '转写原文'); await check('summary failure leaves transcript available', `document.querySelectorAll('.eb-transcript-row').length===7`);
  await call('Emulation.setDeviceMetricsOverride', { width: 820, height: 900, deviceScaleFactor: 1, mobile: false }); await view('语音设置');
  await check('compact settings has no horizontal overflow', `document.documentElement.scrollWidth<=innerWidth`); await screenshot('11-compact-settings.png');
  await view('会议摘要'); await check('compact meeting keeps controls inside the window', `document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.eb-player').getBoundingClientRect().right<=document.querySelector('.eb-window').getBoundingClientRect().right`);
  await screenshot('12-compact-meeting.png');
  await call('Emulation.setDeviceMetricsOverride', { width: 640, height: 900, deviceScaleFactor: 1, mobile: false });
  await check('narrow meeting remains horizontally contained', `document.documentElement.scrollWidth<=innerWidth`);
  await screenshot('13-narrow-meeting.png');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await choose('[aria-label="演示状态"]', 'normal'); await click('.eb-summary-empty .eb-soft', '生成摘要'); await wait(`!!document.querySelector('.eb-summary-actions')`);
  await check('prototype makes no external service requests', JSON.stringify([...requests].every(url => /^(http|ws):\/\/127\.0\.0\.1:43931\//.test(url))));
  const publicReview = path.join(root, 'public', 'review');
  mkdirSync(publicReview, { recursive: true });
  copyFileSync(path.join(shots, '06-settings-window.png'), path.join(publicReview, 'settings-window.png'));
  await call('Emulation.setDeviceMetricsOverride', { width: 1900, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: 'http://127.0.0.1:43931/comparison.html' });
  await wait(`document.images.length===2&&[...document.images].every(image=>image.complete&&image.naturalWidth>0)`);
  await screenshot('14-visual-comparison.png');
  if (errors.length) throw new Error(`Browser errors: ${errors.join('; ')}`);
  writeFileSync(path.join(shots, 'review-results.json'), JSON.stringify({ browser: 'Isolated headless Chrome via CDP; IAB launch failed with HRESULT 0x800705AA', viewport: [1280, 900], compactViewport: [820, 900], checks, consoleErrors: errors, externalRequests: [...requests].filter(url => !url.startsWith('http://127.0.0.1:43931/')), final: 'passed' }, null, 2));
  console.log(`Review passed: ${checks.length} checks; ${errors.length} console errors`);
} finally {
  for (const item of pending.values()) clearTimeout(item.timer);
  try { if (ws?.readyState === WebSocket.OPEN) await call('Browser.close'); } catch {}
  ws?.close(); chrome.kill();
  await sleep(500);
  // Verify the resolved target is the exact task-owned temp profile before recursive cleanup.
  const target = path.resolve(profile);
  const expectedParent = path.resolve(tmpdir());
  if (path.dirname(target) !== expectedParent || !path.basename(target).startsWith('echobuddy-ai-review-')) throw new Error('Unexpected profile cleanup target');
  try { rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.warn(`Temporary browser profile remains: ${target}`); }
}
