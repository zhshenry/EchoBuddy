import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isBotAvatar } from '../shared/bot-avatar';
import { AVAILABLE_RECORDING_MODES, DEFAULT_SHORTCUTS, DOCK_SIDES, SHORTCUT_ACTIONS, type DockPlacement, type Preferences } from '../shared/desktop';
import { isForbiddenShortcut, normalizeShortcut } from '../shared/shortcuts';
import { normalizeHotword, type Hotword } from '../shared/hotwords';
import { meetingSources } from '../shared/meeting-contracts';
import { RECOGNITION_LANGUAGES } from '../shared/speech-contracts';
import { TEXT_MODES } from '../shared/text-processing';

export type SavedPreferences = Omit<Preferences, 'shortcutActive'> & { allowPrerelease: boolean; autoUpdate: boolean; hotwords: Hotword[]; position?: { x: number; y: number }; dock?: DockPlacement };
export { normalizeShortcut };

function allowedShortcut(value: unknown): string | undefined {
  const shortcut = normalizeShortcut(value);
  return shortcut && !isForbiddenShortcut(shortcut) ? shortcut : undefined;
}

export function loadPreferences(path: string): SavedPreferences {
  const defaults: SavedPreferences = {
    avatar: 'drop:coral', shortcuts: { ...DEFAULT_SHORTCUTS }, recordingMode: 'dictation', writeTiming: 'sentence', languages: [...RECOGNITION_LANGUAGES],
    dockOnEdge: true, meetingSources: ['microphone'], hotwords: [], allowPrerelease: false, autoUpdate: true,
    textMode: 'original', translationLanguage: 'en',
  };
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    const position = saved.position;
    const dock = saved.dock;
    const dockOnEdge = typeof saved.dockOnEdge === 'boolean' ? saved.dockOnEdge : defaults.dockOnEdge;
    const languages = Array.isArray(saved.languages)
      ? RECOGNITION_LANGUAGES.filter(language => saved.languages.includes(language)) : [];
    const originalShortcut = allowedShortcut(saved.shortcuts?.original) ?? allowedShortcut(saved.shortcuts?.dictation)
      ?? allowedShortcut(saved.shortcut) ?? DEFAULT_SHORTCUTS.original;
    const meetingShortcut = allowedShortcut(saved.shortcuts?.meeting);
    const defaultMeeting = originalShortcut === DEFAULT_SHORTCUTS.meeting ? 'Ctrl+Alt+Shift+M' : DEFAULT_SHORTCUTS.meeting;
    const shortcuts = { ...DEFAULT_SHORTCUTS, original: originalShortcut,
      meeting: meetingShortcut && meetingShortcut !== originalShortcut ? meetingShortcut : defaultMeeting };
    for (const action of SHORTCUT_ACTIONS) {
      if (action === 'original' || action === 'meeting') continue;
      const shortcut = allowedShortcut(saved.shortcuts?.[action]);
      if (shortcut && !Object.values(shortcuts).includes(shortcut)) shortcuts[action] = shortcut;
    }
    return {
      avatar: isBotAvatar(saved.avatar) ? saved.avatar : defaults.avatar,
      shortcuts,
      recordingMode: AVAILABLE_RECORDING_MODES.includes(saved.recordingMode) ? saved.recordingMode : defaults.recordingMode,
      writeTiming: saved.writeTiming === 'streaming' ? saved.writeTiming : defaults.writeTiming,
      textMode: saved.writeTiming !== 'streaming' && TEXT_MODES.includes(saved.textMode) ? saved.textMode : defaults.textMode,
      translationLanguage: saved.translationLanguage === 'zh' ? 'zh' : 'en',
      meetingSources: meetingSources(saved.meetingSources),
      dockOnEdge,
      allowPrerelease: saved.allowPrerelease === true,
      autoUpdate: saved.autoUpdate !== false,
      languages: languages.length ? languages : defaults.languages,
      hotwords: Array.isArray(saved.hotwords) ? (saved.hotwords as unknown[]).map(normalizeHotword).filter(word => word !== null) : [],
      position: position && Number.isInteger(position.x) && Number.isInteger(position.y) ? position : undefined,
      ...(dockOnEdge && dock && DOCK_SIDES.includes(dock.side) && Number.isInteger(dock.displayId) &&
        Number.isFinite(dock.offset) && dock.offset >= 0 && dock.offset <= 1
        ? { dock: { side: dock.side, displayId: dock.displayId, offset: dock.offset } } : {}),
    };
  } catch { return defaults; }
}

export function savePreferences(path: string, preferences: SavedPreferences): void {
  const temporary = path + '.tmp';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, JSON.stringify(preferences, null, 2), 'utf8');
  renameSync(temporary, path);
}
