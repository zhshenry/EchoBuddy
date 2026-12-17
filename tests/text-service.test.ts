import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ANTHROPIC_API_VERSION, modelEndpoint, modelHeaders, modelPayload, normalizeTextService, TextService, validateTidy } from '../electron/text-service';

const envelope = (text: string, reason = 'stop') => JSON.stringify({ choices: [{ finish_reason: reason, message: { content: text } }] });
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'echobuddy-ai-service-'));
  const key = randomBytes(32), iv = randomBytes(16);
  const crypto = {
    async encrypt(text: string) { const cipher = createCipheriv('aes-256-cbc', key, iv); return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); },
    async decrypt(data: Buffer) { const decipher = createDecipheriv('aes-256-cbc', key, iv); return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'); },
  };
  const requests: { url: string; auth: string | undefined; headers: Record<string, string | string[] | undefined>; body: any }[] = [];
  let status = 200, body = envelope('整理完成。'), delay = false;
  const server = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    requests.push({ url: request.url!, auth: request.headers.authorization, headers: request.headers, body: JSON.parse(data) });
    if (!delay) { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(body); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const path = join(directory, 'text-service.json');
  const service = new TextService(path, crypto);
  await service.load();
  return { service, path, baseUrl, requests, crypto, respond: (nextStatus: number, nextBody: string) => { status = nextStatus; body = nextBody; }, hang: () => { delay = true; } };
}

test('configuration stays local and encrypted; only text is sent through the configured compatible endpoint', async t => {
  const f = await fixture(t);
  assert.equal(f.service.state().configured, false);
  assert.equal(f.service.prepare('original', 'en'), undefined);
  assert.equal(f.service.prepare('edit', 'en'), undefined);
  await f.service.save({ baseUrl: f.baseUrl + '/', model: 'local-text', apiKey: 'secret-test-key' });
  assert.equal(f.requests.length, 0);
  const stored = await readFile(f.path, 'utf8');
  assert.ok(!stored.includes('secret-test-key'));
  assert.ok(!JSON.stringify(f.service.state()).includes('secret-test-key'));
  assert.ok(!('encryptedKey' in f.service.state()));
  const reloaded = new TextService(f.path, f.crypto); await reloaded.load();
  assert.equal(await reloaded.prepare('tidy', 'en')!.run('嗯，整理完成。', new AbortController().signal), '整理完成。');
  assert.equal(f.requests[0].url, '/v1/chat/completions');
  assert.equal(f.requests[0].auth, 'Bearer secret-test-key');
  assert.deepEqual(Object.keys(f.requests[0].body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
  assert.match(f.requests[0].body.messages[0].content, /跨句.*停顿.*问句/);
  assert.equal(f.requests[0].body.messages[1].content, '嗯，整理完成。');
});

test('one session keeps its model and key snapshot; connection testing does not save a draft', async t => {
  const f = await fixture(t);
  await f.service.save({ baseUrl: f.baseUrl, model: 'first', apiKey: 'first-key' });
  const frozen = f.service.prepare('translate', 'en')!;
  await f.service.save({ baseUrl: f.baseUrl, model: 'second', apiKey: 'second-key' });
  await frozen.run('测试', new AbortController().signal);
  assert.equal(f.requests[0].body.model, 'first'); assert.equal(f.requests[0].auth, 'Bearer first-key');
  assert.match(f.requests[0].body.messages[0].content, /英语/);
  assert.equal((await f.service.test({ baseUrl: f.baseUrl, model: 'temporary', clearKey: true })).ok, true);
  assert.equal(f.requests[1].auth, undefined); assert.equal(f.requests[1].body.model, 'temporary');
  assert.equal(f.service.state().model, 'second');
  await f.service.save({ baseUrl: f.baseUrl, model: 'second', apiKey: '' });
  assert.equal(f.service.state().hasKey, true);
  await f.service.save({ baseUrl: f.baseUrl, model: 'second', clearKey: true });
  assert.equal(f.service.state().hasKey, false);
  await f.service.save({ baseUrl: '', model: '', clearKey: true });
  assert.equal(f.service.state().configured, false);
});

test('protocol, authentication, empty and truncated failures are safe and cannot expose provider response bodies', async t => {
  const f = await fixture(t);
  await f.service.save({ baseUrl: f.baseUrl, model: 'text' });
  for (const [status, response, code] of [[401, 'provider-secret', 'AI_HTTP_401'], [429, 'provider-secret', 'AI_HTTP_429'],
    [200, envelope(''), 'AI_EMPTY'], [200, envelope('half', 'length'), 'AI_TRUNCATED'], [200, 'provider-secret', 'AI_CONNECTION']] as const) {
    f.respond(status, response);
    await assert.rejects(f.service.snapshot().request([{ role: 'user', content: 'test' }], new AbortController().signal), (error: any) => error.code === code && !error.message.includes('provider-secret'));
  }
});

test('real transport abort and deadline finish without waiting for a silent server', async t => {
  const f = await fixture(t); f.hang();
  await f.service.save({ baseUrl: f.baseUrl, model: 'text' });
  await assert.rejects(f.service.snapshot().request([], new AbortController().signal, 35), (error: any) => error.code === 'AI_TIMEOUT');
  const abort = new AbortController();
  const waiting = f.service.snapshot().request([], abort.signal);
  abort.abort();
  await assert.rejects(waiting, (error: any) => error.name === 'AbortError');
});

test('invalid service formats are rejected and fidelity checks protect numbers and strong negation', () => {
  for (const baseUrl of ['file:///test', 'https://user:pass@example.test', 'https://example.test?key=secret']) {
    assert.throws(() => normalizeTextService({ baseUrl, model: 'model' }));
  }
  for (const result of ['合同 A-140，预算 12.5 万，不要上线。', '合同 A-104，预算 125 万，不要上线。', '合同 A-104，预算 12.5 万，上线。']) {
    assert.throws(() => validateTidy('合同 A-104，预算 12.5 万，先不要上线。', result));
  }
  assert.doesNotThrow(() => validateTidy('嗯，先不要上线。', '先不要上线。'));
  assert.doesNotThrow(() => validateTidy('周五，不对，改成下周一。', '下周一。'));
  assert.throws(() => validateTidy('明天由小王处理。', '后天由小李处理。', ['小王']));
  assert.throws(() => validateTidy('WeLink 还没有通过测试。', 'WeChat 通过测试。', ['WeLink']));
});

test('a saved config with no protocol field is used as OpenAI Chat Completions without being re-entered', async t => {
  const f = await fixture(t);
  const encrypted = (await f.crypto.encrypt('legacy-secret')).toString('base64');
  await writeFile(f.path, JSON.stringify({ baseUrl: f.baseUrl, model: 'legacy-model', encryptedKey: encrypted }));
  const service = new TextService(f.path, f.crypto);
  await service.load();
  assert.equal(service.state().protocol, 'openai-chat');
  assert.equal(service.state().model, 'legacy-model');
  assert.equal(service.state().hasKey, true);
  assert.equal(service.state().configured, true);
  assert.equal(JSON.stringify(service.state()).includes('legacy-secret'), false);
  await service.snapshot().request([{ role: 'user', content: '保持原文。' }], new AbortController().signal);
  assert.equal(f.requests.at(-1)?.url, '/v1/chat/completions');
  assert.equal(f.requests.at(-1)?.auth, 'Bearer legacy-secret');
  assert.deepEqual(Object.keys(f.requests.at(-1)?.body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
  assert.equal(f.requests.at(-1)?.body.messages.at(-1).content, '保持原文。');
});

test('each protocol builds its own path and payload, and does not append a path that is already present', () => {
  const base = 'https://models.example/v1';
  assert.equal(modelEndpoint(base, 'openai-chat'), base + '/chat/completions');
  assert.equal(modelEndpoint(base + '/chat/completions', 'openai-chat'), base + '/chat/completions');
  assert.equal(modelEndpoint(base + '/', 'openai-chat'), base + '/chat/completions');
  assert.equal(modelEndpoint(base, 'openai-completions'), base + '/completions');
  assert.equal(modelEndpoint(base + '/completions', 'openai-completions'), base + '/completions');
  assert.equal(modelEndpoint(base + '/chat/completions', 'openai-completions'), base + '/chat/completions/completions');
  assert.equal(modelEndpoint(base, 'anthropic-messages'), base + '/messages');
  assert.equal(modelEndpoint(base + '/messages', 'anthropic-messages'), base + '/messages');
  assert.equal(modelEndpoint('https://api.anthropic.com/v1/messages', 'anthropic-messages'), 'https://api.anthropic.com/v1/messages');

  const messages = [{ role: 'system' as const, content: '整理' }, { role: 'user' as const, content: '原文' }];
  assert.deepEqual(Object.keys(modelPayload('openai-chat', 'm', messages)).sort(), ['max_tokens', 'messages', 'model', 'stream']);
  assert.equal(modelPayload('openai-completions', 'm', messages).prompt, '整理\n\n原文');
  assert.equal('messages' in modelPayload('openai-completions', 'm', messages), false);
  const anthropic = modelPayload('anthropic-messages', 'm', messages);
  assert.equal(anthropic.system, '整理');
  assert.deepEqual(anthropic.messages, [{ role: 'user', content: '原文' }]);
  assert.equal('stream' in anthropic, false);
  assert.equal(modelHeaders('openai-chat', 'secret').Authorization, 'Bearer secret');
  assert.equal(modelHeaders('anthropic-messages', 'secret')['x-api-key'], 'secret');
  assert.equal(modelHeaders('anthropic-messages', 'secret').Authorization, undefined);
  assert.equal(modelHeaders('anthropic-messages', 'secret')['anthropic-version'], ANTHROPIC_API_VERSION);
  assert.equal(normalizeTextService({ baseUrl: base, model: 'm' }).protocol, 'openai-chat');
  assert.throws(() => normalizeTextService({ baseUrl: base, model: 'm', protocol: 'other' }));
});

test('Anthropic provider roots include v1 without duplicating an explicit version or replacing a complete endpoint', () => {
  for (const base of ['https://api.anthropic.com', 'https://open.bigmodel.cn/api/anthropic', 'https://api.z.ai/api/anthropic', 'https://api.deepseek.com/anthropic']) {
    const endpoint = base + '/v1/messages';
    assert.equal(modelEndpoint(base, 'anthropic-messages'), endpoint);
    assert.equal(modelEndpoint(base + '/', 'anthropic-messages'), endpoint);
    assert.equal(modelEndpoint(base + '/v1', 'anthropic-messages'), endpoint);
    assert.equal(modelEndpoint(endpoint, 'anthropic-messages'), endpoint);
    assert.equal(modelEndpoint(base + '/messages', 'anthropic-messages'), base + '/messages');
  }
  assert.equal(modelEndpoint('https://proxy.example/custom', 'anthropic-messages'), 'https://proxy.example/custom/messages');
});

test('testing an Anthropic root reaches the versioned message route', async t => {
  const f = await fixture(t);
  f.respond(200, JSON.stringify({ type: 'message', content: [{ type: 'thinking', thinking: 'fixture' }, { type: 'text', text: 'OK' }], stop_reason: 'end_turn' }));
  const baseUrl = new URL('/api/anthropic', f.baseUrl).href;
  assert.equal((await f.service.test({ baseUrl, model: 'GLM-5.3-Flash', protocol: 'anthropic-messages', apiKey: 'fixture-key' })).ok, true);
  assert.equal(f.requests[0].url, '/api/anthropic/v1/messages');
  assert.equal(f.requests[0].body.model, 'GLM-5.3-Flash');
  assert.equal(f.service.state().configured, false);
});

test('HTTP 200 provider errors are not misreported as empty model text and cannot expose provider bodies', async t => {
  const f = await fixture(t);
  for (const body of [{ code: 500, msg: 'provider-secret' }, { code: '500', msg: 'provider-secret' }, { type: 'error', error: { code: 1211, message: 'provider-secret' } }]) {
    f.respond(200, JSON.stringify(body));
    const result = await f.service.test({ baseUrl: f.baseUrl, model: 'fixture', protocol: 'anthropic-messages' });
    assert.equal(result.ok, false);
    assert.match(result.message, /服务返回错误/);
    assert.match(result.message, /500|1211/);
    assert.equal(result.message.includes('provider-secret'), false);
    assert.equal(result.message.includes('没有返回有效文字'), false);
  }
  f.respond(200, JSON.stringify({ type: 'error', error: { code: 'provider-secret', message: 'provider-secret' } }));
  const result = await f.service.test({ baseUrl: f.baseUrl, model: 'fixture', protocol: 'anthropic-messages' });
  assert.equal(result.ok, false);
  assert.equal(result.message.includes('provider-secret'), false);
  for (const code of [0, 200, '200']) {
    f.respond(200, JSON.stringify({ code, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }));
    assert.equal((await f.service.test({ baseUrl: f.baseUrl, model: 'fixture', protocol: 'anthropic-messages' })).ok, true);
  }
});

test('test connection sends one minimal request for the selected protocol and does not save it', async t => {
  const f = await fixture(t);
  const cases = [
    ['openai-chat', '/v1/chat/completions', envelope('OK'), 'authorization', 'Bearer k', (body: any) => body.messages[0].content],
    ['openai-completions', '/v1/completions', JSON.stringify({ choices: [{ text: ' OK ', finish_reason: 'stop' }] }), 'authorization', 'Bearer k', (body: any) => body.prompt],
    ['anthropic-messages', '/v1/messages', JSON.stringify({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }), 'x-api-key', 'k', (body: any) => body.messages[0].content],
  ] as const;
  for (const [protocol, url, response, header, value, read] of cases) {
    f.respond(200, response);
    const result = await f.service.test({ baseUrl: f.baseUrl, model: 'temporary', protocol, apiKey: 'k' });
    assert.equal(result.ok, true, result.message);
    const sent = f.requests.at(-1)!;
    assert.equal(sent.url, url);
    assert.equal(sent.headers[header], value);
    assert.equal(read(sent.body), 'Reply only OK.');
    if (protocol === 'anthropic-messages') assert.equal(sent.auth, undefined);
  }
  assert.equal(f.requests.length, 3);
  assert.equal(f.service.state().configured, false);
  assert.equal(f.service.state().model, '');

  f.respond(200, envelope('OK'));
  await f.service.test({ baseUrl: f.baseUrl + '/chat/completions', model: 'temporary', protocol: 'openai-chat' });
  await f.service.test({ baseUrl: f.baseUrl + '/completions', model: 'temporary', protocol: 'openai-completions' });
  await f.service.test({ baseUrl: f.baseUrl + '/messages', model: 'temporary', protocol: 'anthropic-messages' });
  assert.deepEqual(f.requests.slice(-3).map(item => item.url), ['/v1/chat/completions', '/v1/completions', '/v1/messages']);
});

test('completions and anthropic failures stay safe and do not expose provider bodies', async t => {
  const f = await fixture(t);
  await f.service.save({ baseUrl: f.baseUrl, model: 'text', protocol: 'openai-completions' });
  f.respond(200, JSON.stringify({ choices: [{ text: 'half', finish_reason: 'length' }] }));
  await assert.rejects(f.service.snapshot().request([{ role: 'user', content: 'test' }], new AbortController().signal),
    (error: any) => error.code === 'AI_TRUNCATED' && !error.message.includes('half'));
  await f.service.save({ baseUrl: f.baseUrl, model: 'text', protocol: 'anthropic-messages', apiKey: 'secret' });
  f.respond(200, JSON.stringify({ content: [{ type: 'text', text: 'provider-secret' }], stop_reason: 'max_tokens' }));
  await assert.rejects(f.service.snapshot().request([{ role: 'user', content: 'test' }], new AbortController().signal),
    (error: any) => error.code === 'AI_TRUNCATED' && !error.message.includes('provider-secret'));
  assert.equal(f.requests.at(-1)?.headers['x-api-key'], 'secret');
  assert.equal(f.requests.at(-1)?.auth, undefined);
});
