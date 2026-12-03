import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const stage = process.argv[2], output = process.argv[3], errors = [];
async function until(action) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { const result = await action(); if (result) return result; } catch {}
    await delay(200);
  }
  throw new Error('Installed UI did not reach the expected state');
}
const targets = () => fetch('http://127.0.0.1:20320/json/list').then(response => response.json());
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
  let next = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id); waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    }
  });
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next; waiting.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
  });
  await call('Runtime.enable');
  return { call, close: () => socket.close(), evaluate: async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  } };
}
if (stage === 'quit') {
  const target = await until(async () => (await fetch('http://127.0.0.1:20321/json/list').then(response => response.json()))[0]);
  const main = await connect(target);
  assert.equal(await main.evaluate('typeof process.mainModule.require'), 'function');
  await main.evaluate('setTimeout(() => process.mainModule.require("electron").app.quit(), 200); true');
  main.close();
  process.exit(0);
}
const overlayTarget = await until(async () => (await targets()).find(target => target.type === 'page' && target.url.startsWith('echobuddy://app/index.html') && !target.url.includes('view=')));
const overlay = await connect(overlayTarget);
await until(() => overlay.evaluate('typeof window.echoBuddy === "object"'));
await overlay.evaluate('window.echoBuddy.openSettings("updates")');
const settingsTarget = await until(async () => (await targets()).find(target => target.url.includes('view=settings')));
const settings = await connect(settingsTarget);
try {
  const snapshot = await until(() => settings.evaluate('window.echoBuddy?.snapshot()'));
  assert.equal(snapshot.update.current, '0.3.2');
  assert.equal(snapshot.update.enabled, true);
  await until(() => settings.evaluate('!!document.querySelector(".update-brand small") && !!document.querySelector(".update-channel input")'));
  const initial = await settings.evaluate('document.querySelector(".update-channel input").checked');
  assert.equal(initial, stage === 'second');
  assert.equal(await settings.evaluate('document.querySelector(".beta-tag").textContent'), 'BETA');
  await settings.evaluate('document.querySelector(".update-channel input").click()');
  const expected = stage !== 'second';
  await until(async () => (await settings.evaluate('window.echoBuddy.snapshot().then(value => value.update.allowPrerelease)')) === expected);
  await until(async () => (await settings.evaluate('document.querySelector(".update-channel input").checked')) === expected);
  await delay(300);
  const screenshot = await settings.call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, stage + '-ui-proof.png'), Buffer.from(screenshot.data, 'base64'));
  assert.deepEqual(errors, []);
  writeFileSync(join(output, stage + '-ui-proof.json'), JSON.stringify({ stage, version: snapshot.update.current, enabled: true, initial, saved: expected, beta: true, errors }, null, 2));
} finally { settings.close(); overlay.close(); }
