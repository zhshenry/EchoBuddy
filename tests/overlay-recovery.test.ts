import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { buildSync } from 'esbuild';

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL('../electron/overlay.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false,
}).outputFiles[0].text;

function fixture(t: TestContext, docked = false) {
  const display = { id: 7, workArea: { x: 0, y: 0, width: 1440, height: 852 } };
  const powerMonitor = new EventEmitter();
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => display, getDisplayNearestPoint: () => display,
    getDisplayMatching: () => display, getAllDisplays: () => [display],
    getCursorScreenPoint: () => ({ x: -100, y: -100 }),
  });
  class Window extends EventEmitter {
    visible = true;
    minimized = false;
    destroyed = false;
    alwaysOnTop = false;
    inFront = false;
    inputVisible = false;
    resizes = 0;
    bounds = { x: 200, y: 100, width: 368, height: 88 };
    webContents = Object.assign(new EventEmitter(), { send() {}, getZoomFactor: () => 1 });
    isVisible() { return this.visible && !this.minimized; }
    isMinimized() { return this.minimized; }
    isDestroyed() { return this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    getContentBounds() { return this.getBounds(); }
    setMinimumSize() {}
    setShape() {}
    setBounds(bounds: typeof this.bounds) { this.bounds = { ...bounds }; this.inputVisible = true; this.resizes++; }
    setAlwaysOnTop(value: boolean) {
      // A cached true flag need not match the native stacking order.
      if (value !== this.alwaysOnTop) this.inFront = value;
      this.alwaysOnTop = value;
    }
    moveTop() { this.inFront = true; }
    showInactive() { this.visible = true; this.emit('show'); }
    restore() { this.minimized = false; this.visible = true; this.emit('restore'); }
    focus() { assert.fail('Recovering the overlay must not take focus'); }
    show() { assert.fail('Recovering the overlay must use showInactive'); }
    close() { this.destroyed = true; this.emit('closed'); }
  }
  const module = { exports: {} };
  new Function('require', 'module', 'exports', bundle)(() => ({
    BrowserWindow: Window, powerMonitor, screen,
    systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) },
  }), module, module.exports);
  const { createOverlay } = module.exports as typeof import('../electron/overlay');
  const overlay = createOverlay('', '', {
    dockOnEdge: true, ...(docked ? { dock: { side: 'top' as const, displayId: 7, offset: .5 } } : {}),
  }, () => {});
  const window = overlay.window as unknown as Window;
  window.inFront = false;
  window.inputVisible = false;
  window.resizes = 0;
  t.after(() => window.close());
  return { overlay, window, powerMonitor };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('explicit expansion recovers a visible, nominally topmost window behind other apps', async t => {
  const { overlay, window } = fixture(t);
  const bounds = window.getBounds();
  assert.equal(window.isVisible(), true);
  assert.equal(window.alwaysOnTop, true);
  overlay.expand();
  await settle();
  assert.equal(window.inFront, true);
  assert.equal(window.inputVisible, true);
  assert.deepEqual(window.getBounds(), bounds);
});

test('unlock and wake restore the stacking order as well as mouse input', async t => {
  const { window, powerMonitor } = fixture(t);
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('unlock-screen');
  await settle();
  assert.equal(window.inFront, true);
  assert.equal(window.inputVisible, true);
  window.inFront = false;
  powerMonitor.emit('suspend');
  powerMonitor.emit('resume');
  await settle();
  assert.equal(window.inFront, true);
});

test('restoring a minimized overlay repairs its native stacking order', async t => {
  const { window } = fixture(t);
  window.minimized = true;
  window.emit('minimize');
  window.restore();
  await settle();
  assert.equal(window.inFront, true);
  assert.equal(window.inputVisible, true);
});

test('session recovery leaves an intentionally hidden window hidden', async t => {
  const { window, powerMonitor } = fixture(t);
  window.visible = false;
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('unlock-screen');
  await settle();
  assert.equal(window.visible, false);
  assert.equal(window.inFront, false);
  assert.equal(window.resizes, 0);
});

test('a shortcut reveal keeps a docked overlay compact and preserves its position', async t => {
  const { overlay, window } = fixture(t, true);
  const bounds = window.getBounds();
  overlay.show();
  overlay.show();
  await settle();
  assert.equal(window.inFront, true);
  assert.equal(overlay.snapshot()?.compact, true);
  assert.deepEqual(window.getBounds(), bounds);
});

test('an explicit reveal brings back a hidden or minimized overlay', async t => {
  const { overlay, window } = fixture(t);
  window.visible = false;
  overlay.show();
  await settle();
  assert.equal(window.isVisible(), true);
  assert.equal(window.inFront, true);
  window.inFront = false;
  window.minimized = true;
  window.emit('minimize');
  overlay.show();
  await settle();
  assert.equal(window.isMinimized(), false);
  assert.equal(window.isVisible(), true);
  assert.equal(window.inFront, true);
});
