// After build: node node_modules/electron/cli.js tests/voice-edit.runtime.cjs
// Real main/preload/UI/model HTTP/storage; selected source, microphone, native replacement
// and clipboard are fixtures. No tray/global shortcuts/foreground activity or real user data.
const electron=require('electron'); electron.app.disableHardwareAcceleration();
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module');
const {EventEmitter}=require('node:events'),{createServer}=require('node:http'),{randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const root=process.cwd(),output=process.env.ECHOBUDDY_EDIT_PROOF||path.join(os.tmpdir(),'echobuddy-voice-edit-proof');
fs.mkdirSync(output,{recursive:true});
const log=value=>fs.appendFileSync(path.join(output,'runtime.log'),(value instanceof Error?value.stack:String(value))+'\n');
for(const stream of [process.stdout,process.stderr])stream.on('error',error=>{if(error.code==='EPIPE')log('Output pipe closed (EPIPE); runtime.log remains available.');else throw error;});
const profile=path.join(output,'profile-'+randomUUID()),roaming=path.join(profile,'Roaming'),user=path.join(roaming,'echobuddy');
process.env.LOCALAPPDATA=path.join(profile,'Local');
for(const dir of [user,path.join(profile,'Chromium')])fs.mkdirSync(dir,{recursive:true});
electron.app.setPath('appData',roaming);electron.app.setPath('userData',user);electron.app.setPath('sessionData',path.join(profile,'Chromium'));
fs.writeFileSync(path.join(user,'settings.json'),JSON.stringify({languages:['zh','en'],dockOnEdge:false}));
const original='周五先做测试，如果没通过就不要上线。',firstDraft='周五测试通过后再上线。',secondDraft='计划于周五完成测试，测试通过后安排上线。';
const windows=[],checks=[],errors=[],copies=[],requests=[],attempts=[],writes=[],outsideNetwork=[];
let kind='native',documentText=original,readCount=0,utterance='改得简短一点',responseMode='normal',capturedText='',previewResult='';
const server=createServer(async(req,res)=>{
  let text='';for await(const part of req)text+=part;
  const body=JSON.parse(text);requests.push(body);
  await new Promise(done=>setTimeout(done,responseMode==='slow'?1400:500));
  if(res.destroyed)return;
  if(responseMode==='failed'){res.writeHead(503);res.end('unavailable');return;}
  const task=JSON.parse(body.messages[1].content);
  const content=previewResult||(task.instruction.includes('正式')?secondDraft:firstDraft);
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content}}]}));
});
const listening=new Promise(done=>server.listen(0,'127.0.0.1',done));
global.__editInput={capture:async()=> 'captured',clear(){},close(){},observe:async()=>({status:'stopped'}),stopObservation:async()=>{},clearSelection(){},
  insert:async()=>{throw Error('Dictation paste must never run during editing');},
  readSelection:async()=>{readCount++;capturedText=documentText;return kind==='empty'?{status:'unavailable'}:{status:'selected',text:documentText,replaceable:kind==='native'};},
  replaceSelection:async text=>{attempts.push(text);if(kind!=='native'||capturedText!==documentText)return 'moved';documentText=text;writes.push(text);return 'written';}};
global.__editSpeech={begin:id=>setTimeout(()=>global.__editTest?.voiceEdit.recording(id),20),end(){},transcribe:async()=>utterance};
const finished=new Set();
global.__editState=value=>{const id=value.capture.sessionId;if(id&&value.capture.phase==='finishing'&&!finished.has(id)){finished.add(id);setTimeout(()=>void global.__editTest.voiceEdit.complete(id,utterance),20);}};
class SilentTray extends EventEmitter{setToolTip(){}setContextMenu(){}isDestroyed(){return !!this.gone;}destroy(){this.gone=true;}}
for(const name of ['show','showInactive','focus','moveTop'])electron.BrowserWindow.prototype[name]=function(){};
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const appFacade=new Proxy(electron.app,{get(target,key){if(key==='getAppPath')return()=>root;if(key==='getVersion')return()=>pkg.version;if(key==='focus')return()=>{};const v=Reflect.get(target,key);return typeof v==='function'?v.bind(target):v;}});
const WindowFacade=new Proxy(electron.BrowserWindow,{construct(_target,args){const w=new electron.BrowserWindow({...args[0],show:false,webPreferences:{...args[0].webPreferences,offscreen:true,backgroundThrottling:false}});windows.push(w);w.webContents.on('console-message',(_event,level,message)=>{if(level>=2&&!message.includes('Electron Security Warning'))errors.push(message);});return w;}});
const shortcuts=new Set();
const facade={...electron,app:appFacade,BrowserWindow:WindowFacade,Tray:SilentTray,
  clipboard:{...electron.clipboard,writeText:text=>copies.push(text)},
  net:{...electron.net,fetch:(input,init)=>{const url=String(input);if(url.startsWith('file:')||url.startsWith('http://127.0.0.1:'))return electron.net.fetch(input,init);outsideNetwork.push(url);return Promise.reject(Error('Blocked unrelated request'));}},
  globalShortcut:{register:key=>{shortcuts.add(key);return true;},unregister:key=>shortcuts.delete(key),unregisterAll:()=>shortcuts.clear(),isRegistered:key=>shortcuts.has(key)}};
const originalLoad=Module._load;Module._load=function(name,...args){return name==='electron'?facade:originalLoad.call(this,name,...args);};
const mainPath=path.join(root,'dist-electron/main.cjs');let source=fs.readFileSync(mainPath,'utf8');
function substitute(from,to){assert.equal(source.split(from).length,2,from);source=source.replace(from,to);}
substitute('const input = new WindowsInput(inputPath);','const input = global.__editInput;');
substitute('new Dictation(speech, input,','new Dictation(global.__editSpeech, input,');
substitute('new VoiceEdit(speech, input,','new VoiceEdit(global.__editSpeech, input,');
substitute('say("edit:state", value);','global.__editState(value); say("edit:state", {...value,capture:{...value.capture,sessionId:null}});');
substitute('say("dictation:state", value);','say("dictation:state", {...value,sessionId:null});');
substitute('let editing = null;','global.__editTest={voiceEdit,dictation,toggle}; let editing = null;');
const production=new Module(mainPath,module);production.filename=mainPath;production.paths=Module._nodeModulePaths(path.dirname(mainPath));production._compile(source,mainPath);
const pause=ms=>new Promise(done=>setTimeout(done,ms)),evaluate=(w,code)=>w.webContents.executeJavaScript(code);
async function until(action){for(let i=0;i<180;i++){const value=await action();if(value)return value;await pause(50);}throw Error('UI wait timed out');}
function pass(label,condition){assert.ok(condition,label);checks.push(label);log('PASS '+label);}
async function click(w,selector,text){await pause(180);const point=await evaluate(w,`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>${text===undefined?'true':`e.textContent.trim()===${JSON.stringify(text)}`});if(!e||e.disabled||e.closest('[inert]'))throw Error('Unavailable '+${JSON.stringify(text||selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);for(const type of ['mousePressed','mouseReleased'])await w.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point});await pause(90);}
async function shot(w,file){await pause(300);fs.writeFileSync(path.join(output,file),(await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
const state=w=>evaluate(w,'window.echoBuddy.edit.snapshot()');
async function speak(w,text='改得简短一点'){utterance=text;await click(w,'button.power');await until(async()=>(await state(w)).capture.phase==='recording');await click(w,'button.power');await until(async()=>(await state(w)).status==='ready');}
void(async()=>{let failed=false;try{
  await electron.app.whenReady();await listening;
  const overlay=await until(()=>windows.find(w=>w.webContents.getURL()==='echobuddy://app/index.html'));
  await until(()=>evaluate(overlay,'typeof window.echoBuddy==="object"'));
  await evaluate(overlay,'window.echoBuddy.openSettings("voice")');
  const settings=await until(()=>windows.find(w=>w.webContents.getURL().includes('view=settings')));
  await until(()=>evaluate(settings,'!!document.querySelector(".text-processing-options")'));
  for(const w of [overlay,settings]){w.webContents.debugger.attach('1.3');await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});}
  pass('normal original dictation is still the default and no source is read on startup',(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.textMode==='original'&&readCount===0);
  await click(overlay,'[aria-label="设置"]');await shot(overlay,'01-edit-mode-entry.png');
  pass('the three dictation outputs share one unclipped row',await evaluate(overlay,'(()=>{const buttons=[...document.querySelectorAll(".text-mode-options button")];return buttons.length===3&&buttons.every(e=>Math.abs(e.getBoundingClientRect().top-buttons[0].getBoundingClientRect().top)<1&&e.scrollWidth<=e.clientWidth)})()'));
  await click(overlay,'.recording-mode-options label:has(input[value="edit"])');
  await until(async()=>(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.textMode==='edit');
  pass('edit mode uses the existing dictation shortcut and an explicit preview-confirm policy',await evaluate(overlay,'document.querySelector(".edit-task-hint")?.textContent.includes("预览确认后替换选区")')&&(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.recordingMode==='dictation');
  await click(overlay,'button.power');await until(async()=>(await state(overlay)).status==='error');
  pass('unconfigured model prevents reading selected text and sending any model request',readCount===0&&requests.length===0);
  const baseUrl=`http://127.0.0.1:${server.address().port}/v1`;
  await evaluate(settings,`window.echoBuddy.text.saveService(${JSON.stringify({baseUrl,model:'edit-local-fixture',apiKey:'fixture-secret'})})`);
  await speak(overlay);
  pass('the first spoken edit only previews and leaves the source unchanged',documentText===original&&attempts.length===0&&(await state(overlay)).result===firstDraft);
  pass('only selected text and the spoken instruction reach the configured model',JSON.parse(requests[0].messages[1].content).source===original&&JSON.parse(requests[0].messages[1].content).instruction==='改得简短一点');
  await shot(overlay,'02-edit-preview.png');
  pass('the result is primary and original details start collapsed',await evaluate(overlay,'document.querySelector(".edit-heading strong").textContent==="改稿结果"&&document.querySelector(".edit-status").textContent==="待替换"&&document.querySelector(".edit-detail-content").hidden&&!document.querySelector(".voice-edit [role=tablist], .edit-message")'));
  utterance='语气正式一点';await click(overlay,'.edit-actions button','继续修改');
  await until(async()=>(await state(overlay)).capture.phase==='recording');await click(overlay,'button.power');
  await until(async()=>(await state(overlay)).rounds===2);
  const follow=JSON.parse(requests[1].messages[1].content);
  pass('spoken follow-up reuses the original source and previous draft without recapturing',readCount===1&&follow.draft===firstDraft&&follow.requirements[0]==='改得简短一点');
  await shot(overlay,'03-follow-up-preview.png');
  await click(overlay,'.edit-details-toggle');
  pass('expanding details shows the captured original and latest instruction without changing the result',await evaluate(overlay,`document.querySelector('.edit-details-toggle').getAttribute('aria-expanded')==='true'&&!document.querySelector('.edit-detail-content').hidden&&document.querySelector('.edit-detail-content dd').textContent===${JSON.stringify(original)}&&document.querySelector('.edit-detail-content dd:last-child').textContent==='语气正式一点'&&document.querySelector('.edit-text').textContent===${JSON.stringify(secondDraft)}`));
  await shot(overlay,'03a-follow-up-expanded.png');
  await click(overlay,'.edit-details-toggle');await click(overlay,'.edit-copy');
  pass('the copy icon selects the final draft without replacing anything',copies[0]===secondDraft&&attempts.length===0);
  await click(overlay,'.edit-actions button','替换原文');
  await until(async()=>(await state(overlay)).status==='applied');await evaluate(overlay,'window.echoBuddy.edit.apply()');
  pass('explicit confirmation replaces once and leaves a copyable result with a success status',documentText===secondDraft&&writes.length===1&&await evaluate(overlay,'!document.querySelector(".edit-actions")&&document.querySelector(".edit-status").textContent==="已替换"&&!!document.querySelector(".edit-copy")'));
  await shot(overlay,'04-replacement-confirmed.png');
  await evaluate(overlay,'window.echoBuddy.edit.end()');kind='copy';documentText=original;await speak(overlay);
  pass('readable copy-only editors get preview and follow-up without a replacement action',!(await state(overlay)).canReplace&&(await state(overlay)).canContinue&&await evaluate(overlay,'!document.querySelector(".edit-actions").textContent.includes("替换原文")&&document.querySelector(".edit-status").textContent==="仅可复制"&&!!document.querySelector(".edit-message")'));
  pass('a copy-only follow-up keeps its secondary button styling',await evaluate(overlay,'getComputedStyle(document.querySelector(".edit-actions .edit-secondary")).backgroundColor==="rgb(244, 245, 246)"'));
  await shot(overlay,'05-copy-only-preview.png');
  await evaluate(overlay,'window.echoBuddy.edit.end()');kind='native';documentText=original;await speak(overlay);
  documentText='用户自己已经修改的内容';const before=writes.length;
  await click(overlay,'.edit-actions button','替换原文');
  pass('a changed original is not overwritten and the preview remains available',writes.length===before&&documentText==='用户自己已经修改的内容'&&!!(await state(overlay)).result&&!(await state(overlay)).canReplace);
  await shot(overlay,'06-changed-source-preserved.png');
  await evaluate(overlay,'window.echoBuddy.edit.end()');kind='empty';const requestCount=requests.length;await click(overlay,'button.power');
  await until(async()=>(await state(overlay)).status==='error');pass('no selection produces a visible error without recording or model requests',requests.length===requestCount&&!(await state(overlay)).capture.sessionId);
  await evaluate(overlay,'window.echoBuddy.edit.end()');kind='native';documentText=original;responseMode='failed';
  await click(overlay,'button.power');await until(async()=>(await state(overlay)).capture.phase==='recording');await click(overlay,'button.power');
  await until(async()=>(await state(overlay)).canRetry);const failedReads=readCount;
  pass('a failed model keeps source text and exposes retry',(await state(overlay)).original===original&&await evaluate(overlay,'document.querySelector(".edit-retry").textContent.includes("重试本次改稿")'));
  responseMode='normal';await click(overlay,'.edit-retry button','重试本次改稿');await until(async()=>(await state(overlay)).status==='ready');
  pass('retry uses the saved instruction without reading a different selection',readCount===failedReads);
  await evaluate(overlay,'window.echoBuddy.edit.end()');responseMode='slow';documentText=original;
  await click(overlay,'button.power');await until(async()=>(await state(overlay)).capture.phase==='recording');await click(overlay,'button.power');
  await until(async()=>(await state(overlay)).status==='generating');await shot(overlay,'07-generating.png');
  await click(overlay,'.edit-generating button','取消生成');await pause(1550);
  pass('cancelled generation never replaces text or installs a late result',(await state(overlay)).result===''&&(await state(overlay)).message.includes('已取消')&&documentText===original);
  responseMode='normal';await click(overlay,'[aria-label="结束本次改稿"]');
  pass('ending clears original text, draft and conversation state',(await state(overlay)).original===''&&(await state(overlay)).rounds===0);
  const denied=await evaluate(settings,'window.echoBuddy.edit.apply().then(()=>false,()=>true)');pass('the settings window cannot invoke the overlay-only replacement handler',denied);
  await overlay.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:330,height:660,deviceScaleFactor:1,mobile:false});
  documentText=original;await speak(overlay);
  pass('330px preview and action buttons remain within the viewport',await evaluate(overlay,'innerWidth===330&&document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll(".edit-actions button")].every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})'));
  await shot(overlay,'08-narrow-preview.png');
  await evaluate(overlay,'window.echoBuddy.edit.end();window.echoBuddy.setTextMode("original")');
  await until(async()=>(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.textMode==='original');
  pass('returning to original mode ends editing and leaves regular dictation available',!(await state(overlay)).original);
  await overlay.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
  await evaluate(overlay,'window.echoBuddy.setTextMode("edit")');
  await evaluate(overlay,'window.echoBuddy.setRecordingMode("dictation")');
  await until(async()=>(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.textMode==='original');
  pass('returning directly from edit to dictation clears the old edit task atomically',(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.recordingMode==='dictation');
  if(!await evaluate(overlay,'document.querySelector("button[aria-label=设置]").getAttribute("aria-expanded")==="true"'))await click(overlay,'button[aria-label="设置"]');
  await evaluate(overlay,'window.echoBuddy.setWriteTiming("streaming")');
  await until(()=>evaluate(overlay,'document.querySelector(".write-options button[aria-pressed=true]")?.textContent==="流式输入"'));
  await shot(overlay,'09-mode-original.png');
  for(const [mode,file,hint] of [['tidy','10-mode-tidy.png','停录后AI润色并写入，保留原意'],['translate','11-mode-translate.png','停录后翻译为目标语言并写入']]){
    await evaluate(overlay,`window.echoBuddy.setTextMode(${JSON.stringify(mode)})`);await evaluate(overlay,'window.echoBuddy.clearMessage()');
    await until(()=>evaluate(overlay,`document.querySelector('.text-mode-options button[aria-pressed=true]')?.textContent===${JSON.stringify(mode==='tidy'?'润色':'翻译')}`));
    pass(mode+' only exposes its applicable output controls',await evaluate(overlay,`!document.querySelector('#settings-panel .write-options')&&document.querySelector('#settings-panel').textContent.includes(${JSON.stringify(hint)})`));
    await shot(overlay,file);
  }
  await evaluate(overlay,'window.echoBuddy.setRecordingMode("meeting")');
  await until(()=>evaluate(overlay,'document.querySelector(".recording-mode-options input[value=meeting]").checked'));
  await evaluate(overlay,'window.echoBuddy.toggleMeetingSource("system")');
  pass('meeting only exposes audio sources',await evaluate(overlay,'!!document.querySelector(".meeting-source-options")&&!document.querySelector("#settings-panel .text-mode-options, #settings-panel .write-options")'));
  await shot(overlay,'12-mode-meeting.png');
  await evaluate(overlay,'window.echoBuddy.setTextMode("edit")');
  await until(()=>evaluate(overlay,'document.querySelector(".recording-mode-options input[value=edit]").checked'));
  pass('edit is a top-level task without dictation output controls',await evaluate(overlay,'!!document.querySelector(".edit-task-hint")&&!document.querySelector("#settings-panel .text-mode-options, #settings-panel .write-options, #settings-panel .meeting-source-options")'));
  await shot(overlay,'13-mode-edit.png');
  await evaluate(overlay,'window.echoBuddy.setRecordingMode("meeting")');
  await evaluate(overlay,'window.echoBuddy.setRecordingMode("dictation")');
  await until(async()=>(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.textMode==='original');
  pass('returning to dictation after leaving an edit task for a meeting uses original output',(await evaluate(overlay,'window.echoBuddy.snapshot()')).preferences.recordingMode==='dictation');
  documentText='这个我也想动手改一改，稍作调整优化一下。';
  previewResult='我也想亲自动手调整这部分内容，在保留原有思路的基础上，进一步优化表达和细节，让整体更加完整、清晰。';
  await evaluate(overlay,'window.echoBuddy.setTextMode("edit")');
  await speak(overlay,'帮我再优化一下，写得丰富一点。');
  await shot(overlay,'14-design-collapsed.png');
  await click(overlay,'.edit-details-toggle');
  await shot(overlay,'15-design-expanded.png');
  pass('expanded details keep the primary actions visible with no horizontal overflow',await evaluate(overlay,'(()=>{const body=document.querySelector(".edit-body").getBoundingClientRect(),panel=document.querySelector(".transcript").getBoundingClientRect();return document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll(".edit-actions button")].every(e=>{const r=e.getBoundingClientRect();return r.top>=body.bottom&&r.bottom<=panel.bottom&&r.left>=0&&r.right<=innerWidth})})()'));
  pass('the primary actions have equal widths across the result panel',await evaluate(overlay,'(()=>{const buttons=[...document.querySelectorAll(".edit-actions button")].map(e=>e.getBoundingClientRect());return buttons.length===2&&Math.abs(buttons[0].width-buttons[1].width)<1&&buttons[0].width>120})()'));
  overlay.webContents.focus();
  await overlay.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await evaluate(overlay,'document.querySelector(".edit-details-toggle").focus()');
  pass('the disclosure accepts keyboard focus',await evaluate(overlay,'document.activeElement===document.querySelector(".edit-details-toggle")'));
  for(const type of ['keyDown','keyUp'])await overlay.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r',unmodifiedText:'\r'}:{})});
  await until(()=>evaluate(overlay,'document.querySelector(".edit-detail-content").hidden'));
  pass('the disclosure can be collapsed and reopened with the keyboard',await evaluate(overlay,'document.querySelector(".edit-detail-content").hidden'));
  for(const type of ['keyDown','keyUp'])await overlay.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r',unmodifiedText:'\r'}:{})});
  await until(()=>evaluate(overlay,'!document.querySelector(".edit-detail-content").hidden'));
  pass('keyboard expansion restores the details',await evaluate(overlay,'!document.querySelector(".edit-detail-content").hidden'));
  await overlay.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:330,height:660,deviceScaleFactor:1,mobile:false});
  await shot(overlay,'16-design-narrow-expanded.png');
  pass('330px expanded details have a scrollable body and visible primary actions',await evaluate(overlay,'(()=>{const body=document.querySelector(".edit-body"),panel=document.querySelector(".transcript").getBoundingClientRect();return innerWidth===330&&document.documentElement.scrollWidth<=innerWidth&&getComputedStyle(body).overflowY==="auto"&&[...document.querySelectorAll(".edit-actions button")].every(e=>{const r=e.getBoundingClientRect();return r.bottom<=panel.bottom&&r.left>=0&&r.right<=innerWidth})})()'));
  await evaluate(overlay,'window.echoBuddy.edit.end()');documentText='很长的原文。'.repeat(120);previewResult='完整保留的长篇改稿结果。'.repeat(120);
  await speak(overlay,'保留所有内容');await click(overlay,'.edit-details-toggle');
  pass('long results and details scroll without hiding the result actions',await evaluate(overlay,'(()=>{const body=document.querySelector(".edit-body"),panel=document.querySelector(".transcript").getBoundingClientRect();body.scrollTop=body.scrollHeight;return body.scrollHeight>body.clientHeight&&[...document.querySelectorAll(".edit-actions button")].every(e=>{const r=e.getBoundingClientRect();return r.top>=body.getBoundingClientRect().bottom&&r.bottom<=panel.bottom&&r.right<=innerWidth})})()'));
  await shot(overlay,'17-long-expanded.png');
  pass('no renderer errors and no window became visible',errors.length===0&&windows.every(w=>!w.isVisible()));
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({checks,errors,profile,requests:requests.length,readCount,nativeAttempts:attempts.length,simulatedReplacements:writes.length,
    environment:{url:'echobuddy://app/index.html',viewports:['default overlay','330x660 overlay','960x580 settings'],browser:'isolated Electron/Chromium with CDP input and capturePage'},
    systemClipboardUsed:false,realRecording:false,realSystemInput:false,realProvider:false,realApplicationSelection:false},null,2));
  log('RESULT '+checks.length+' voice-edit runtime checks passed');
}catch(error){failed=true;log(error);fs.writeFileSync(path.join(output,'failure.txt'),String(error));for(let i=0;i<windows.length;i++)await shot(windows[i],'failure-'+i+'.png').catch(()=>{});}
finally{global.__editTest?.voiceEdit.end(false);server.closeAllConnections();server.close();electron.app.once('will-quit',event=>{event.preventDefault();electron.app.exit(failed?1:0);});electron.app.quit();}
})().catch(error=>{log(error);electron.app.exit(1);});
