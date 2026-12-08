export const overlaySessionSignals = [
  'lock-screen',
  'unlock-screen',
  'suspend',
  'resume',
  'display-metrics-changed',
] as const;

export type OverlaySessionSignal = typeof overlaySessionSignals[number];
export type OverlayInputSignal = OverlaySessionSignal | 'minimize' | 'show' | 'restore' | 'reveal' | 'input-hidden';

export type OverlaySessionEvents = {
  on(signal: OverlaySessionSignal, listener: () => void): void;
  off(signal: OverlaySessionSignal, listener: () => void): void;
};

/**
 * Windows leaves Chromium's mouse-input child hidden after a frameless
 * transparent window returns to the interactive desktop. Minimize already
 * arms one bounds refresh for the next show or restore. Win+L does not
 * minimize a skipTaskbar float, so lock-screen and suspend arm that same
 * refresh. Unlock runs it, including when the lock signal was missed. Resume
 * runs it after suspend. Neither runs while the screen is still locked or the
 * system is still suspended. A display change does not arm a refresh; it only
 * runs one that is already waiting, so an ordinary resolution change does not
 * move the window. An explicit reveal always arms recovery, even if the window
 * still reports visible. Bounds and stacking recovery stay with the caller
 * and are coalesced. A native check can request at most three delayed retries.
 */
export function createOverlayInputRefresh(
  refresh: () => void,
  schedule: (run: () => void, delay: number) => void = (run, delay) => {
    if (delay) setTimeout(run, delay).unref();
    else setImmediate(run);
  },
  canRefresh: () => boolean = () => true,
  verify?: () => Promise<boolean | undefined>,
): { signal(name: OverlayInputSignal): void; stop(): void } {
  let armed = false;
  let scheduled = false;
  let locked = false;
  let suspended = false;
  let stopped = false;
  let revision = 0;
  let attempt = 0;
  const retryDelays = [100, 300, 1000];
  const arm = () => { armed = true; attempt = 0; revision++; };

  const run = () => {
    if (!armed || scheduled || locked || suspended || stopped) return;
    scheduled = true;
    schedule(() => {
      if (!armed || locked || suspended || stopped || !canRefresh()) { scheduled = false; return; }
      const current = revision;
      refresh();
      const finish = (ready?: boolean) => {
        scheduled = false;
        if (stopped) return;
        if (current !== revision) { run(); return; }
        if (ready === false && attempt < retryDelays.length) { attempt++; run(); }
        else armed = false;
      };
      if (verify) void verify().then(finish, () => finish());
      else finish();
    }, attempt ? retryDelays[attempt - 1] : 0);
  };

  return {
    stop() { stopped = true; armed = false; revision++; },
    signal(name) {
      if (stopped) return;
      switch (name) {
        case 'minimize':
          arm();
          return;
        case 'reveal':
        case 'input-hidden':
          arm();
          run();
          return;
        case 'lock-screen':
          locked = true;
          arm();
          return;
        case 'suspend':
          suspended = true;
          arm();
          return;
        case 'unlock-screen':
          locked = false;
          arm();
          run();
          return;
        case 'resume': {
          const wasSuspended = suspended;
          suspended = false;
          if (wasSuspended) arm();
          run();
          return;
        }
        case 'show':
        case 'restore':
        case 'display-metrics-changed':
          run();
          return;
        default: {
          const exhaustive: never = name;
          return exhaustive;
        }
      }
    },
  };
}

/** Subscribe the refresh to each session signal and return an unsubscribe. */
export function bindOverlaySessionRefresh(
  events: OverlaySessionEvents,
  signal: (name: OverlaySessionSignal) => void,
): () => void {
  const listeners = overlaySessionSignals.map(name => {
    const listener = () => signal(name);
    events.on(name, listener);
    return { name, listener };
  });
  return () => {
    for (const { name, listener } of listeners) events.off(name, listener);
  };
}
