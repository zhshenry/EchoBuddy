import assert from 'node:assert/strict';
import test from 'node:test';
import { WindowsInput } from '../electron/windows-input';

test('native input checks preserve the HWND buffer and distinguish hidden input from an unavailable helper', async () => {
  const input = new WindowsInput('unused');
  const handle = Buffer.from('d206980200000000', 'hex'), original = Buffer.from(handle);
  const commands: string[] = [];
  const responses = ['hidden', 'ready', 'unavailable', 'unexpected'];
  (input as unknown as { ask(command: string): Promise<string> }).ask = async command => {
    commands.push(command); return responses.shift()!;
  };
  assert.equal(await input.overlayInputReady(handle), false);
  assert.equal(await input.overlayInputReady(handle), true);
  assert.equal(await input.overlayInputReady(handle), undefined);
  assert.equal(await input.overlayInputReady(handle), undefined);
  assert.deepEqual(handle, original);
  assert.ok(commands.every(command => command === 'overlay-input 00000000029806d2'));
});
