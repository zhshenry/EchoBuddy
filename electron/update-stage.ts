import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer, type Socket } from 'node:net';

// A recording can keep an SDK-verified download in the writable cache for hours.
export async function checkInstaller(file: string, expected: string, signal: AbortSignal) {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  if (hash.digest('base64') !== expected) throw new Error('Installer checksum mismatch');
}

// The installer sends R only after extraction, and A only when it can wait for this
// process to exit. Closing the pipe before C (including ordinary quit) discards the stage.
export function prepareWindowsUpdate(
  signal: AbortSignal, disconnected: () => void,
  launch: (token: string, failed: () => void) => void, quit: () => void,
): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const token = '{' + randomUUID() + '}';
    const server = createServer();
    let socket: Socket | undefined;
    let phase: 'preparing' | 'ready' | 'committing' | 'closed' = 'preparing';
    let timer = setTimeout(close, 10 * 60_000);
    let committed: { resolve: () => void; reject: () => void } | undefined;
    function close() {
      if (phase === 'closed') return;
      const previous = phase;
      phase = 'closed';
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      server.close();
      socket?.destroy();
      if (previous === 'preparing') reject(new Error('Update preparation stopped'));
      if (previous === 'ready' && !signal.aborted) disconnected();
      committed?.reject();
    }
    server.on('error', close);
    server.on('connection', client => {
      if (socket || signal.aborted) { client.destroy(); return; }
      socket = client;
      server.close();
      client.on('error', close).on('close', close);
      client.on('data', data => {
        if (phase === 'preparing' && data.toString() === 'R') {
          clearTimeout(timer);
          phase = 'ready';
          resolve(() => new Promise<void>((ok, fail) => {
            if (phase !== 'ready' || client.destroyed) { fail(); return; }
            phase = 'committing';
            committed = { resolve: ok, reject: fail };
            timer = setTimeout(close, 10_000);
            client.write('C');
          }));
        } else if (phase === 'committing' && data.toString() === 'A') {
          committed!.resolve();
          committed = undefined;
          close();
          quit();
        } else close();
      });
    });
    signal.addEventListener('abort', close, { once: true });
    server.listen('\\\\.\\pipe\\EchoBuddy-stage-' + token, () => {
      if (signal.aborted) { close(); return; }
      try { launch(token, close); } catch { close(); }
    });
  });
}
