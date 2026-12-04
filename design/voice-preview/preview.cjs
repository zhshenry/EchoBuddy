// Run with Node next to the existing OnoSan checkout. Models stay in OnoSan.
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

const ono = path.resolve(__dirname, '../../../onosan_workbench');
const fromOno = createRequire(path.join(ono, 'package.json'));

if (!isMainThread) {
  // The original Electron worker expects a MessageEvent and process.parentPort.
  process.parentPort = {
    on: (name, listener) => parentPort.on(name, data => listener({ data })),
    postMessage: message => parentPort.postMessage(message),
  };
  process.argv[2] = path.join(ono, 'vendor/speech');
  fromOno('tsx/cjs');
  fromOno('./electron/speech-worker.ts');
} else {
  const files = name => fs.readFileSync(path.join(__dirname, name));
  const esbuild = fromOno('esbuild');
  const app = esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'ui.tsx')], bundle: true, write: false,
    platform: 'browser', jsx: 'automatic', minify: true, target: 'chrome115',
    nodePaths: [path.join(ono, 'node_modules')],
    alias: {
      'ono-avatar': path.join(ono, 'src/views/BotAvatar.tsx'),
      'ono-catalog': path.join(ono, 'shared/bot-avatar.ts'),
      'ono-audio': path.join(ono, 'shared/speech-audio.ts'),
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].contents;
  const sourceCss = fs.readFileSync(path.join(ono, 'src/views/bot.css'), 'utf8');
  const motion = sourceCss.match(/^\.bot-avatar \{[\s\S]+?^@container bot-avatar[^\n]+/m);
  if (!motion) throw new Error('Could not locate the OnoSan avatar stylesheet.');

  const assets = new Map([
    ['/', ['text/html; charset=utf-8', files('index.html')]],
    ['/ui.js', ['application/javascript', app]],
    ['/ui.css', ['text/css; charset=utf-8', motion[0] + '\n' + files('ui.css')]],
    ['/frames.js', ['application/javascript', files('frames.js')]],
    ['/sample.wav', ['audio/wav', files('sample.wav')]],
  ]);
  let engine;
  let ready;
  const jobs = new Map();
  function startEngine() {
    if (ready) return ready;
    const worker = new Worker(__filename);
    engine = worker;
    ready = new Promise((resolve, reject) => {
      const fail = error => {
        if (engine !== worker) return;
        engine = ready = undefined;
        reject(error);
        for (const job of jobs.values()) job.reject(error);
        jobs.clear();
        void worker.terminate();
      };
      worker.on('error', fail);
      worker.on('exit', () => fail(new Error('语音引擎已退出。')));
      worker.on('message', message => {
        if (message.type === 'ready') return resolve();
        if (!message.id) return fail(new Error(message.message));
        const job = jobs.get(message.id);
        if (!job) return;
        jobs.delete(message.id);
        if (message.type === 'result') job.resolve(message.result.text);
        else job.reject(new Error(message.message));
      });
    });
    return ready;
  }
  function recognize(audio) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      jobs.set(id, { resolve, reject });
      engine.postMessage({ id, audio, language: 'auto' });
    });
  }
  http.setGlobalProxyFromEnv?.();
  const releasesApi = 'https://api.github.com/repos/zhshenry/EchoBuddy/releases';
  let releaseRequest;
  async function latestRelease() {
    const options = {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EchoBuddy-Preview' },
      signal: AbortSignal.timeout(10000),
    };
    const latest = await fetch(releasesApi + '/latest', options);
    if (latest.ok) {
      const release = await latest.json();
      if (typeof release.tag_name === 'string' && release.tag_name.trim()) return { tag: release.tag_name };
    } else if (latest.status === 404) {
      // An inaccessible repository also returns 404. Confirm the public feed is readable.
      const list = await fetch(releasesApi + '?per_page=1', options);
      if (list.ok && Array.isArray(await list.json())) return { tag: null };
    }
    throw new Error('暂时无法读取 GitHub Releases，请重试。');
  }
  const port = Number(process.argv[2] || 43861);
  const address = '127.0.0.1:' + port;
  const server = http.createServer(async (req, res) => {
    const finish = (status, type, data) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    };
    if (req.headers.host !== address) return finish(403, 'text/plain', 'Local preview only');
    const route = req.url.split('?')[0];
    if (req.method === 'GET' && assets.has(route)) return finish(200, ...assets.get(route));
    if (route === '/favicon.ico') return finish(204, 'image/x-icon', '');
    if (req.method !== 'POST' || !['/speech/ready', '/speech/text', '/updates/check'].includes(route)) return finish(404, 'text/plain', '');
    if (req.headers.origin !== 'http://' + address) return finish(403, 'text/plain', 'Local preview only');
    try {
      if (route === '/updates/check') {
        releaseRequest ??= latestRelease().finally(() => { releaseRequest = undefined; });
        return finish(200, 'application/json; charset=utf-8', JSON.stringify(await releaseRequest));
      }
      if (route === '/speech/ready') {
        await startEngine();
        return finish(200, 'application/json', '{}');
      }
      if (req.headers['content-type'] !== 'audio/wav') return finish(415, 'text/plain', '');
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) return finish(413, 'text/plain', '');
        chunks.push(chunk);
      }
      await startEngine();
      const text = await recognize(new Uint8Array(Buffer.concat(chunks)));
      finish(200, 'application/json; charset=utf-8', JSON.stringify({ text }));
    } catch (error) {
      finish(503, 'application/json; charset=utf-8', JSON.stringify({ message: error.message }));
    }
  });
  server.listen(port, '127.0.0.1', () => console.log('EchoBuddy preview at http://' + address));
}
