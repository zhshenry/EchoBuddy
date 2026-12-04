import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { normalizeTextService, TextService, validateTidy } from '../electron/text-service';

const envelope = (text: string, reason = 'stop') => JSON.stringify({ choices: [{ finish_reason: reason, message: { content: text } }] });
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'echobuddy-ai-service-'));
  const key = randomBytes(32), iv = randomBytes(16);
  const crypto = {
    async encrypt(text: string) { const cipher = createCipheriv('aes-256-cbc', key, iv); return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); },
    async decrypt(data: Buffer) { const decipher = createDecipheriv('aes-256-cbc', key, iv); return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'); },
  };
  const requests: { url: string; auth: string | undefined; body: any }[] = [];
  let status = 200, body = envelope('整理完成。'), delay = false;
  const server = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    requests.push({ url: request.url!, auth: request.headers.authorization, body: JSON.parse(data) });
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
