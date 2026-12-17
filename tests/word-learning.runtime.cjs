// Run after build: electron tests/word-learning.runtime.cjs
// Production main, preload, renderer and storage. Native capture/ASR are fixtures;
// all windows stay hidden, global hotkeys/tray are suppressed and all data is isolated.
const electron = require('electron');
electron.app.disableHardwareAcceleration();
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const root = process.cwd(), output = path.join(root, 'release/word-learning-validation');
const profile = path.join(output, 'isolated-' + randomUUID());
process.env.LOCALAPPDATA = path.join(profile, 'Local');
const roaming = path.join(profile, 'Roaming'), user = path.join(roaming, 'echobuddy');
for (const dir of [user, path.join(profile, 'Chromium')]) fs.mkdirSync(dir, { recursive: true });
electron.app.setPath('appData', roaming); electron.app.setPath('userData', user); electron.app.setPath('sessionData', path.join(profile, 'Chromium'));
fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ languages: ['zh', 'en'], dockOnEdge: false }));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const windows = [], errors = [], checks = [], writes = [], network = [];
let observed = { status: 'stopped' };
global.__fixtureInput = { capture: async () => 'captured', clear() {}, close() {}, readSelection: async () => ({status:'unavailable'}), replaceSelection: async () => 'moved', clearSelection() {}, insert: async text => { writes.push(text); return 'written'; }, observe: async () => observed, stopObservation: async () => {} };
global.__fixtureSpeech = { begin() {}, end() {}, transcribe: async () => '' };
class SilentTray extends EventEmitter { setToolTip() {} setContextMenu() {} isDestroyed() { return !!this.gone; } destroy() { this.gone = true; } }
for (const name of ['show', 'showInactive', 'focus', 'moveTop']) electron.BrowserWindow.prototype[name] = function () {};
const appFacade = new Proxy(electron.app, { get(target, key) {
  if (key === 'getAppPath') return () => root;
  if (key === 'getVersion') return () => pkg.version;
  if (key === 'focus') return () => {};
  const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
} });
const WindowFacade = new Proxy(electron.BrowserWindow, { construct(_target, args) {
  const window = new electron.BrowserWindow({ ...args[0], show: false, webPreferences: { ...args[0].webPreferences, offscreen: true, backgroundThrottling: false } });
  windows.push(window); window.webContents.on('console-message', (_event, level, message) => { if (level >= 2 && !message.includes('Electron Security Warning')) errors.push(message); });
  return window;
} });
const shortcuts = new Set();
const facade = { ...electron, app: appFacade, BrowserWindow: WindowFacade, Tray: SilentTray,
  net: { ...electron.net, fetch: (...args) => { if (String(args[0]).startsWith('file:')) return electron.net.fetch(...args); network.push(String(args[0])); throw Error('Unexpected network request'); } },
  globalShortcut: { register: key => { shortcuts.add(key); return true; }, unregister: key => shortcuts.delete(key), unregisterAll: () => shortcuts.clear(), isRegistered: key => shortcuts.has(key) } };
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'electron' ? facade : originalLoad.call(this, name, ...args); };
const mainPath = path.join(root, 'dist-electron/main.cjs');
let source = fs.readFileSync(mainPath, 'utf8');
function substitute(from, to) { assert.equal(source.split(from).length, 2, 'one exact test injection point'); source = source.replace(from, to); }
substitute('const input = new WindowsInput(inputPath);', 'const input = global.__fixtureInput;');
substitute('void delivery().catch(', 'void Promise.resolve().catch('); // Skip startup network and CLI discovery.
substitute('new Dictation(speech, input,', 'new Dictation(global.__fixtureSpeech, input,');
substitute('say("dictation:state", value);', 'say("dictation:state", {...value, sessionId:null});');
substitute('let editing = null;', 'global.__tested={wordLearning,dictation,meeting,toggle,saveHotwords}; let editing = null;');
const production = new Module(mainPath, module); production.filename = mainPath; production.paths = Module._nodeModulePaths(path.dirname(mainPath)); production._compile(source, mainPath);
const pause = ms => new Promise(done => setTimeout(done, ms));
const evaluate = (window, expression) => window.webContents.executeJavaScript(expression);
async function until(action) { for (let index = 0; index < 150; index++) { const value = await action(); if (value) return value; await pause(50); } throw new Error('Wait timed out'); }
function pass(label, condition) { assert.ok(condition, label); checks.push(label); console.log('PASS ' + label); }
async function click(window, selector, text) {
  const point = await evaluate(window, `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>${text === undefined ? 'true' : `e.textContent.trim()===${JSON.stringify(text)}`});if(!e||e.disabled||e.closest('[inert]'))throw Error('Unavailable button');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
  await pause(150);
}
async function fill(window, selector, value) {
  await evaluate(window, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await pause(30);
}
async function shot(window, file) { await pause(150); fs.writeFileSync(path.join(output, file), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG()); }
const words = window => evaluate(window, 'window.echoBuddy.hotwords()');
const learning = window => evaluate(window, 'window.echoBuddy.learning.snapshot()');
async function utterance(text, changed) {
  observed = changed ? { status: 'active', text: changed } : { status: 'stopped' };
  global.__tested.dictation.toggle(undefined, 'sentence', []);
  await global.__tested.dictation.complete(global.__tested.dictation.snapshot().sessionId, text);
  await pause(90);
}
void (async () => {
  let failed = false;
  try {
    await electron.app.whenReady();
    const overlay = await until(() => windows.find(window => window.webContents.getURL() === 'echobuddy://app/index.html'));
    await until(() => evaluate(overlay, 'typeof window.echoBuddy === "object"'));
    await evaluate(overlay, 'window.echoBuddy.openSettings("voice")');
    const settings = await until(() => windows.find(window => window.webContents.getURL().includes('view=settings')));
    await until(() => evaluate(settings, '!!document.querySelector(".settings-sidebar")'));
    pass('voice no longer embeds the library', await evaluate(settings, '!document.querySelector("#hotword-title")'));
    for (const window of [overlay, settings]) { window.webContents.debugger.attach('1.3'); await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }); }
    await pause(600);
    const initialNetwork = [...network];
    pass('new profile has no learning source, candidate or vocabulary', (await learning(settings)).source === null && (await words(settings)).length === 0);
    const raw = '我们请娄雨晨来开会。';
    await utterance(raw);
    await click(overlay, '[aria-label="转写气泡"]');
    await until(() => evaluate(overlay, '!!document.querySelector(".learning-entry button")'));
    await shot(overlay, '01-current-transcript.png');
    await click(overlay, '.learning-entry button');
    await until(() => evaluate(settings, 'document.querySelector(".learning-dialog")?.open'));
    pass('manual correction opens the library with this transcript only', await evaluate(settings, `document.querySelector('.settings-sidebar [aria-current]').textContent==='热词库'&&document.querySelector('.learning-dialog textarea').readOnly&&document.querySelector('.learning-dialog textarea').value===${JSON.stringify(raw)}`));
    await fill(settings, '.learning-dialog form label:nth-of-type(1) input', '不在本次转写里');
    await fill(settings, '.learning-dialog form label:nth-of-type(2) input', '楼宇晨');
    await click(settings, '.learning-dialog button[type=submit]');
    pass('invalid source word stays in the dialog and does not alter vocabulary', await evaluate(settings, '!!document.querySelector(".learning-dialog [role=alert]")') && (await words(settings)).length === 0);
    await evaluate(settings, '(()=>{const e=document.querySelector(".learning-dialog textarea");e.focus();e.setSelectionRange(3,6);e.dispatchEvent(new KeyboardEvent("keyup",{bubbles:true,key:"ArrowRight",shiftKey:true}))})()');
    await until(() => evaluate(settings, 'document.querySelector(".learning-dialog input").value==="娄雨晨"'));
    pass('selecting the mistaken word in the original fills the correction field', true);
    await shot(settings, '02-remember-word.png');
    await click(settings, '.learning-dialog button[type=submit]');
    await until(() => evaluate(settings, '!document.querySelector(".learning-dialog")'));
    pass('manual confirmation updates the actual settings vocabulary and saved alias', (await words(settings))[0].aliases.includes('娄雨晨') && await evaluate(settings, 'document.querySelector(".hotword-list").textContent.includes("楼宇晨")'));
    pass('manual confirmation does not reinsert text into the application', writes.length === 1);
    pass('learning storage contains only the word pair and no complete transcript', !fs.readFileSync(path.join(user, 'word-learning.json'), 'utf8').includes(raw));
    await evaluate(settings, 'window.echoBuddy.toggleLanguage("ja")');
    await until(() => evaluate(settings, 'document.querySelector(".hotword-list small")?.textContent==="已启用"'));
    pass('learned aliases stay active when additional languages are selected', !await evaluate(settings, 'document.querySelector(".learning-receipt").textContent.includes("请将识别语言")'));
    await evaluate(settings, 'window.echoBuddy.toggleLanguage("ja")');
    await click(settings, '.learning-receipt button', '撤销');
    pass('undo removes only the newly created word through production storage', (await words(settings)).length === 0 && JSON.parse(fs.readFileSync(path.join(user, 'settings.json'), 'utf8')).hotwords.length === 0);
    for (const language of ['ja', 'ko', 'yue']) await evaluate(settings, `window.echoBuddy.toggleLanguage("${language}")`);
    for (const text of ['welink', '高保真']) await evaluate(settings, `window.echoBuddy.saveHotword({text:"${text}",aliases:[]})`);
    await until(() => evaluate(settings, 'document.querySelectorAll(".hotword-list small[data-active=true]").length===2'));
    pass('standard spellings are active with all five languages and no mistakes', await evaluate(settings,
      '[...document.querySelectorAll(".hotword-list small")].every(el=>el.textContent==="已启用") && document.querySelectorAll(".hotword-list th").length===3'));
    settings.setContentSize(960, 650);
    await shot(settings, '06-all-languages-before.png');
    await click(settings, '[aria-label="编辑 高保真"]');
    pass('advanced spelling corrections start collapsed', await evaluate(settings, 'document.querySelector(".hotword-editor details")?.open===false'));
    await shot(settings, '11-simple-editor.png');
    await click(settings, '.hotword-editor summary');
    await evaluate(settings, `(()=>{const e=document.querySelector('.hotword-editor textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'高保珍');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await shot(settings, '10-library-edit.png');
    await click(settings, '.hotword-editor button', '保存');
    await until(async () => (await words(settings)).find(word => word.text === '高保真')?.aliases.includes('高保珍'));
    await shot(settings, '07-all-languages-after.png');
    global.__fixtureSpeech.transcribe = async (_id, _audio, words, languages) => {
      assert.equal(languages.length, 5);
      assert.deepEqual(words.find(word => word.text === '高保真')?.aliases, ['高保珍']);
      return '最好有个高保真。';
    };
    global.__tested.toggle('original');
    const dictation = global.__tested.dictation, id = dictation.snapshot().sessionId;
    const corrected = await dictation.transcribe(id, new Uint8Array());
    await dictation.complete(id, corrected);
    pass('all five languages forward vocabulary and write the speech result without enabling automatic observation',
      writes.at(-1) === '最好有个高保真。' && !(await learning(settings)).watching);
    for (const language of ['ja', 'ko', 'yue']) await evaluate(settings, `window.echoBuddy.toggleLanguage("${language}")`);
    await until(() => evaluate(settings, 'document.querySelectorAll(".hotword-list small[data-active=true]").length===2'));
    await shot(settings, '08-bilingual.png');
    for (const text of ['welink', '高保真']) await evaluate(settings, `window.echoBuddy.deleteHotword("${text}")`);
    await utterance(raw, '我们请楼宇晨来开会。');
    await until(async () => (await learning(settings)).candidates.length === 1);
    pass('stable in-range fixture edits create a proposal without changing vocabulary', (await words(settings)).length === 0);
    await click(settings, '.hotword-tools button:nth-child(2)');
    await shot(settings, '03-candidate-default.png');
    await click(settings, '.learning-candidates button', '加入热词');
    pass('candidate confirmation merges the alias and dismisses the proposal', (await words(settings))[0].text === '楼宇晨' && (await learning(settings)).candidates.length === 0);
    await click(settings, '.learning-receipt button', '撤销');
    await utterance('使用 we link 开会。', '使用 WeLink 开会。');
    await until(async () => (await learning(settings)).candidates.length === 1);
    await click(settings, '.learning-candidates button', '忽略');
    await utterance('使用 we link 开会。', '使用 WeLink 开会。'); await pause(1750);
    pass('ignored proposals do not reappear in a later dictation', (await learning(settings)).candidates.length === 0);
    await evaluate(overlay, 'window.echoBuddy.learning.open()');
    await until(() => evaluate(settings, 'document.querySelector(".learning-dialog")?.open'));
    await settings.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await settings.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(() => evaluate(settings, '!document.querySelector(".learning-dialog")'));
    pass('Escape closes correction without changing vocabulary or settings', (await words(settings)).length === 0 && await evaluate(settings, '!!document.querySelector(".settings-window")'));
    await evaluate(overlay, 'window.echoBuddy.learning.open()');
    await evaluate(overlay, 'window.echoBuddy.clearTranscript()');
    await until(() => evaluate(settings, '!document.querySelector(".learning-dialog")'));
    pass('clearing current dictation closes stale correction and invalidates its source', (await learning(settings)).source === null);
    const denied = await evaluate(overlay, 'window.echoBuddy.learning.remember("old",{wrong:"we link",text:"WeLink"}).then(()=>false,()=>true)');
    pass('overlay cannot invoke the settings-only mutation handler', denied);
    settings.setContentSize(760, 520);
    await utterance(raw); await evaluate(overlay, 'window.echoBuddy.learning.open("娄雨晨")');
    await until(() => evaluate(settings, 'document.querySelector(".learning-dialog")?.open'));
    pass('narrow dialog stays within viewport and supports keyboard entry', await evaluate(settings, '(()=>{const r=document.querySelector(".learning-dialog").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&document.activeElement===document.querySelectorAll(".learning-dialog input")[1]})()'));
    await shot(settings, '04-correction-narrow.png');
    await evaluate(settings, 'window.echoBuddy.learning.close()');
    await utterance(raw, '我们请楼宇晨来开会。'); await until(async () => (await learning(settings)).candidates.length === 1);
    pass('narrow candidate list does not overflow its settings content', await evaluate(settings, 'document.documentElement.scrollWidth<=innerWidth&&document.querySelector(".settings-content").scrollWidth<=document.querySelector(".settings-content").clientWidth'));
    await evaluate(settings, 'document.querySelector(".learning-candidates").scrollIntoView({block:"center"})'); await shot(settings, '05-candidate-narrow.png');
    await fill(settings, '.hotword-tools input', '娄雨晨');
    pass('candidate search includes original spelling', await evaluate(settings, 'document.querySelector(".learning-candidates")?.textContent.includes("楼宇晨")'));
    await fill(settings, '.hotword-tools input', '');
    await click(settings, '.hotword-library > footer button');
    pass('language link returns to voice', await evaluate(settings, 'document.querySelector(".settings-sidebar [aria-current]").textContent==="语音"'));
    await click(settings, '.settings-sidebar button', '热词库');
    await click(settings, '.hotword-heading button');
    await fill(settings, '.hotword-editor input', '测试热词');
    await click(settings, '.hotword-editor button', '保存');
    pass('create from the library persists', (await words(settings))[0].text === '测试热词');
    await click(settings, '[aria-label="更多操作 测试热词"]');
    await click(settings, '[aria-label="删除 测试热词"]');
    pass('delete from the row menu persists', (await words(settings)).length === 0);
    settings.setContentSize(960, 580);
    await evaluate(settings, 'window.echoBuddy.toggleLanguage("ja")');
    const sample = [['高保真','高保珍'],['WeLink','微联','威联'],['EchoBuddy','Echo Body','艾可巴迪'],['GrokBot'],['Codex','扣得克斯'],['知识图谱','知识图普']];
    global.__tested.saveHotwords([...sample.map(([text, ...aliases]) => ({ text, aliases })),
      ...Array.from({length:122}, (_,i) => ({ text:'测试词条'+i, aliases:i<15?[]:['测试误写'+i] }))]);
    await until(() => evaluate(settings, 'document.querySelectorAll(".hotword-list tbody tr").length===128'));
    await shot(settings, '09-library.png');
    const fixed = 'Array.from(document.querySelectorAll(".hotword-tools, .hotword-list th, .hotword-status"), el=>el.getBoundingClientRect().top)';
    const before = await evaluate(settings, fixed);
    await evaluate(settings, 'document.querySelector(".hotword-list").scrollTop=4000');
    pass('only rows scroll in a long library', await evaluate(settings, 'document.querySelector(".hotword-list").scrollTop>0') &&
      JSON.stringify(before) === JSON.stringify(await evaluate(settings, fixed)));
    for (const [query, expected] of [['高保珍','高保真'],['welink','WeLink']]) {
      await fill(settings, '.hotword-tools input', query);
      pass('search finds '+query, await evaluate(settings, 'document.querySelector(".hotword-list td")?.textContent') === expected);
    }
    await fill(settings, '.hotword-tools input', '');
    pass('only library and pending approval filters remain', await evaluate(settings, 'document.querySelectorAll(".hotword-tools button").length===2'));
    settings.setContentSize(760, 520);
    global.__tested.saveHotwords(Array.from({length:1000}, (_,i) => ({ text:'长词条测试'.repeat(5)+i, aliases:['常见误写'.repeat(6)+i] })));
    await click(settings, '.hotword-tools button:first-child');
    await until(() => evaluate(settings, 'document.querySelectorAll(".hotword-list tbody tr").length===1000'));
    pass('a thousand long entries fit the narrow window without horizontal scroll', await evaluate(settings,
      '[...document.querySelectorAll(".settings-content,.hotword-library,.hotword-list")].every(e=>e.scrollWidth<=e.clientWidth && e.clientWidth>0)'));
    await fill(settings, '.hotword-tools input', '误写999');
    await until(() => evaluate(settings, 'document.querySelectorAll(".hotword-list tbody tr").length===1'));
    pass('the final alias can be found', await evaluate(settings, 'document.querySelector(".hotword-list td").textContent.endsWith("999")'));
    let meetingStarts = 0;
    global.__tested.meeting.start = () => { meetingStarts++; };
    global.__tested.toggle('meeting');
    pass('starting a meeting through its shortcut also clears the old learning source', meetingStarts === 1 && (await learning(settings)).source === null);
    pass('word learning adds no network requests', JSON.stringify(network) === JSON.stringify(initialNetwork));
    pass('no renderer errors and every verification window stayed hidden', errors.length === 0 && windows.every(window => !window.isVisible()));
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ checks, errors, blockedBaselineNetwork: initialNetwork, learningNetworkRequests: network.slice(initialNetwork.length), writes, profile, productionMain: true, nativeTyping: false, realNativeObservation: false, recording: false }, null, 2));
    console.log('RESULT ' + checks.length + ' production flow checks passed');
  } catch (error) { failed = true; console.error(error); console.error({network,errors}); fs.writeFileSync(path.join(output, 'failure.txt'), String(error)); for (let index=0;index<windows.length;index++) await shot(windows[index], 'failure-' + index + '.png').catch(()=>{}); }
  finally { global.__tested?.wordLearning.stop(false); electron.app.once('will-quit', event => { event.preventDefault(); electron.app.exit(failed ? 1 : 0); }); electron.app.quit(); }
})().catch(error => { console.error(error); electron.app.exit(1); });
