import { SHORTCUT_ACTIONS, SHORTCUT_NAMES, type ShortcutAction, type ShortcutFinishResult } from '../shared/desktop';
import { classifyShortcut, normalizeShortcut, withKeptPrevious } from '../shared/shortcuts';

export interface ShortcutBindings {
  shortcuts: Record<ShortcutAction, string>;
  shortcutActive: Record<ShortcutAction, boolean>;
  register(action: ShortcutAction, shortcut: string): boolean;
  unregister(shortcut: string): void;
  persist(): boolean;
}

export function evaluateAndApplyShortcut(
  bindings: ShortcutBindings,
  action: ShortcutAction,
  value?: string,
): ShortcutFinishResult {
  if (value === undefined) return null;

  if (value === '') {
    if (action === 'original' || action === 'meeting') return '原文听写和会议录音需要保留快捷键。';
    const previous = bindings.shortcuts[action];
    bindings.shortcuts[action] = '';
    if (bindings.persist()) {
      bindings.shortcutActive[action] = false;
      return null;
    }
    bindings.shortcuts[action] = previous;
    return '无法保存快捷键，原设置已保留。';
  }

  const risk = classifyShortcut(value);
  if (risk?.level === 'forbidden') return withKeptPrevious(risk.reason);

  const shortcut = normalizeShortcut(value);
  if (!shortcut) return '请选择一个组合键或 F1～F12。';

  const duplicate = SHORTCUT_ACTIONS.find(other => other !== action && bindings.shortcuts[other] === shortcut);
  if (duplicate) return '此快捷键已用于「' + SHORTCUT_NAMES[duplicate] + '」，请选择其他组合键。';

  if (!bindings.register(action, shortcut)) {
    return `${shortcut} 已被系统或其他软件占用，原设置已保留。`;
  }

  if (risk?.level === 'warning') {
    bindings.unregister(shortcut);
    return { status: 'warning', shortcut, reason: risk.confirmReason };
  }

  const previous = bindings.shortcuts[action];
  bindings.shortcuts[action] = shortcut;
  if (bindings.persist()) {
    bindings.shortcutActive[action] = true;
    return null;
  }
  bindings.shortcuts[action] = previous;
  bindings.unregister(shortcut);
  return '无法保存快捷键，原设置已保留。';
}

export function confirmWarningShortcut(
  bindings: ShortcutBindings,
  action: ShortcutAction,
  value: string,
): string | null {
  const risk = classifyShortcut(value);
  if (risk?.level === 'forbidden') return withKeptPrevious(risk.reason);

  const shortcut = normalizeShortcut(value);
  if (!shortcut) return '请选择一个组合键或 F1～F12。';

  const duplicate = SHORTCUT_ACTIONS.find(other => other !== action && bindings.shortcuts[other] === shortcut);
  if (duplicate) return '此快捷键已用于「' + SHORTCUT_NAMES[duplicate] + '」，请选择其他组合键。';

  const previous = bindings.shortcuts[action];
  const wasActive = bindings.shortcutActive[action];
  if (shortcut === previous) {
    if (wasActive) return null;
    if (bindings.register(action, shortcut)) {
      bindings.shortcutActive[action] = true;
      return null;
    }
    return `${shortcut} 已被系统或其他软件占用，原设置已保留。`;
  }

  if (!bindings.register(action, shortcut)) {
    return `${shortcut} 已被系统或其他软件占用，原设置已保留。`;
  }

  bindings.shortcuts[action] = shortcut;
  if (bindings.persist()) {
    if (previous && wasActive) bindings.unregister(previous);
    bindings.shortcutActive[action] = true;
    return null;
  }
  bindings.shortcuts[action] = previous;
  bindings.unregister(shortcut);
  return '无法保存快捷键，原设置已保留。';
}

export function recheckInactiveShortcuts(bindings: ShortcutBindings): ShortcutAction[] {
  const recovered: ShortcutAction[] = [];
  for (const action of SHORTCUT_ACTIONS) {
    const shortcut = bindings.shortcuts[action];
    if (!shortcut || bindings.shortcutActive[action]) continue;
    if (bindings.register(action, shortcut)) {
      bindings.shortcutActive[action] = true;
      recovered.push(action);
    }
  }
  return recovered;
}
