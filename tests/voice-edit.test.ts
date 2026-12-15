import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { VoiceEdit } from '../electron/voice-edit';
import { TextServiceError, type ModelClient, type ModelMessage } from '../electron/text-service';
import type { SelectedText } from '../shared/voice-edit';
import { EDIT_LIFETIME_MS, EDIT_RESULT_MAX, EDIT_SOURCE_MAX } from '../shared/voice-edit';
import type { WriteResult } from '../electron/windows-input';

function fixture(t: TestContext) {
  let selected: SelectedText = { status: 'selected', text: '周五先完成测试，再发布。', replaceable: true };
  let output = '周五完成测试后发布。', outcome: WriteResult = 'written', configError = false;
  const calls = { reads: 0, begins: [] as string[], writes: [] as string[], copies: [] as string[], models: [] as ModelMessage[][] };
  const model: ModelClient = { model: 'fixture', cacheKey: 'fixture', request: async messages => { calls.models.push(structuredClone(messages)); return output; } };
  const input = { readSelection: async () => { calls.reads++; return selected; }, replaceSelection: async (text: string) => { calls.writes.push(text); return outcome; }, clearSelection() {} };
  const editor = new VoiceEdit({ begin: id => { calls.begins.push(id); }, end() {}, transcribe: async () => '改得简短一点' }, input,
    () => { if (configError) throw new TextServiceError('AI_CONFIG', '尚未配置文字模型'); return model; }, () => {}, text => calls.copies.push(text));
  t.after(() => editor.end(false));
  async function start() { editor.toggle(); await setImmediate(); const id=editor.snapshot().capture.sessionId!; if(id) editor.recording(id); return id; }
  async function speak(text='简短一点') { const id=await start(); editor.toggle(); await editor.complete(id,text); }
  return { editor, input, model, calls, start, speak, selected: (value: SelectedText) => {selected=value;}, output: (text: string) => {output=text;}, outcome: (value:WriteResult) => {outcome=value;}, configError:()=>{configError=true;} };
}

test('voice editing previews without writing and continues from the same captured source and previous draft', async t => {
  const f=fixture(t); await f.speak();
  assert.equal(f.calls.reads,1); assert.deepEqual(f.calls.writes,[]); assert.equal(f.editor.snapshot().canReplace,true);
  assert.equal(f.editor.snapshot().message,'');
  f.output('周五测试通过后发布。'); await f.speak('强调测试必须通过');
  assert.equal(f.calls.reads,1); assert.equal(f.editor.snapshot().rounds,2);
  const payload=JSON.parse(f.calls.models[1][1].content);
  assert.equal(payload.source,'周五先完成测试，再发布。'); assert.equal(payload.draft,'周五完成测试后发布。');
  assert.deepEqual(payload.requirements,['简短一点']); assert.equal(payload.instruction,'强调测试必须通过');
  assert.deepEqual(f.calls.writes,[]);
  await f.editor.apply(); await f.editor.apply();
  assert.deepEqual(f.calls.writes,['周五测试通过后发布。']); assert.equal(f.editor.snapshot().status,'applied');
});

test('copy-only selection can be refined but never attempts native replacement', async t => {
  const f=fixture(t); f.selected({status:'selected',text:'原选中文字',replaceable:false}); await f.speak();
  assert.equal(f.editor.snapshot().canReplace,false); assert.equal(f.editor.snapshot().canContinue,true);
  await f.editor.apply(); assert.deepEqual(f.calls.writes,[]);
  f.editor.copy(false); assert.deepEqual(f.calls.copies,['周五完成测试后发布。']);
  await f.speak('再简短一点'); assert.equal(f.calls.reads,1);
});

test('missing, empty and oversized selections never start the microphone or the model', async t => {
  for(const value of [{status:'unavailable'}, {status:'selected',text:'   ',replaceable:true}, {status:'selected',text:'字'.repeat(EDIT_SOURCE_MAX+1),replaceable:true}] as SelectedText[]) {
    const f=fixture(t); f.selected(value); await f.start();
    assert.equal(f.editor.snapshot().status,'error'); assert.equal(f.calls.begins.length,0); assert.equal(f.calls.models.length,0);
  }
});

test('unconfigured service does not read application text or start recording', async t => {
  const f=fixture(t); f.configError(); await f.start();
  assert.equal(f.calls.reads,0); assert.equal(f.calls.begins.length,0); assert.equal(f.editor.snapshot().original,'');
});

test('moved or uncertain replacements retain the result and cannot be sent twice', async t => {
  for(const outcome of ['moved','partial','paste-unconfirmed'] as WriteResult[]) {
    const f=fixture(t); f.outcome(outcome); await f.speak(); await f.editor.apply(); await f.editor.apply();
    assert.equal(f.calls.writes.length,1); assert.equal(f.editor.snapshot().canReplace,false); assert.ok(f.editor.snapshot().result);
    assert.equal(f.editor.snapshot().status,outcome==='moved'?'ready':'uncertain');
  }
});

test('concurrent confirmation is a single native operation', async t => {
  const f=fixture(t); await f.speak();
  let finish!: (value:WriteResult)=>void;
  f.input.replaceSelection=async text=>{f.calls.writes.push(text);return new Promise(resolve=>{finish=resolve;});};
  const first=f.editor.apply(); const second=f.editor.apply();
  assert.equal(f.calls.writes.length,1); finish('written'); await Promise.all([first,second]);
});

test('model failures and invalid output preserve the previous accepted draft', async t => {
  const f=fixture(t); await f.speak(); const previous=f.editor.snapshot().result;
  f.model.request=async()=>{throw new TextServiceError('AI_NETWORK','网络失败');}; await f.speak('语气正式一点');
  assert.equal(f.editor.snapshot().result,previous); assert.equal(f.editor.snapshot().rounds,1); assert.equal(f.editor.snapshot().canRetry,true);
  f.model.request=async()=> 'x'.repeat(EDIT_RESULT_MAX+1); await f.editor.retry();
  assert.equal(f.editor.snapshot().result,previous); assert.equal(f.editor.snapshot().rounds,1); assert.deepEqual(f.calls.writes,[]);
  f.model.request=async()=> '正式版草稿'; await f.editor.retry(); assert.equal(f.editor.snapshot().rounds,2);
});

test('cancellation ignores a late model response and retains the previous draft', async t => {
  const f=fixture(t); await f.speak(); const previous=f.editor.snapshot().result;
  let finish!: (value:string)=>void;
  f.model.request=async()=>new Promise(resolve=>{finish=resolve;});
  const id=await f.start(); const pending=f.editor.complete(id,'再改一次');
  f.editor.cancel(); finish('不应出现的迟到结果'); await pending;
  assert.equal(f.editor.snapshot().result,previous); assert.equal(f.editor.snapshot().canRetry,true); assert.equal(f.editor.snapshot().rounds,1);
});

test('ending clears the conversation and invalidates a selection read still in flight', async t => {
  const f=fixture(t); let finish!: (value:SelectedText)=>void;
  f.input.readSelection=()=>new Promise(resolve=>{finish=resolve;});
  f.editor.toggle(); f.editor.end(); finish({status:'selected',text:'迟到选区',replaceable:true}); await setImmediate();
  assert.equal(f.editor.snapshot().original,''); assert.equal(f.calls.begins.length,0); assert.equal(f.editor.owns(undefined),false);
});

test('the original range expires and the follow-up budget is bounded', async t => {
  const f=fixture(t); for(let turn=0;turn<6;turn++) await f.speak('继续调整'+turn);
  assert.equal(f.editor.snapshot().rounds,6); assert.equal(f.editor.snapshot().canContinue,false);
  f.editor.toggle(); assert.equal(f.editor.snapshot().capture.sessionId,null); assert.equal(f.calls.models.length,6);
  t.mock.timers.enable({apis:['Date'],now:Date.now()+EDIT_LIFETIME_MS+1});
  await f.editor.apply(); assert.deepEqual(f.calls.writes,[]); assert.equal(f.editor.snapshot().canReplace,false);
});

test('preparing can be cancelled and stale or invalid spoken instructions cannot generate text', async t => {
  const f=fixture(t); f.editor.toggle(); await setImmediate(); f.editor.toggle();
  assert.equal(f.editor.snapshot().capture.sessionId,null); assert.equal(f.editor.snapshot().original,'');
  const id=await f.start(); await f.editor.complete('old-session','简短一点'); assert.equal(f.calls.models.length,0);
  await f.editor.complete(id,'', '麦克风不可用'); assert.equal(f.calls.models.length,0); assert.deepEqual(f.calls.writes,[]);
});

test('a model result arriving after the original selection expires stays copy-only', async t => {
  const f=fixture(t); let finish!: (text:string)=>void;
  f.model.request=()=>new Promise(resolve=>{finish=resolve;});
  const id=await f.start(); f.editor.toggle(); const pending=f.editor.complete(id,'简短一点');
  t.mock.timers.enable({apis:['Date'],now:Date.now()+EDIT_LIFETIME_MS+1});
  finish('压缩后的结果'); await pending;
  assert.equal(f.editor.snapshot().canReplace,false); assert.equal(f.editor.snapshot().canContinue,false);
  assert.match(f.editor.snapshot().message,/过期/); f.editor.copy(false);
  assert.deepEqual(f.calls.copies,['压缩后的结果']); assert.deepEqual(f.calls.writes,[]);
});
