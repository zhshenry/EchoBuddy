export const SHORTCUT_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Win'] as const;

export type ShortcutRisk =
  | { level: 'ok' }
  | { level: 'forbidden'; reason: string }
  | { level: 'warning'; shortReason: string; confirmReason: string };

const FORBIDDEN_SPECIAL: Readonly<Record<string, string>> = {
  'Ctrl+Shift+Esc': 'Ctrl+Shift+Esc 为系统任务管理器快捷键，不可设为全局热键。',
};

const FORBIDDEN_SHORTCUTS: Readonly<Record<string, string>> = {
  'Ctrl+C': 'Ctrl+C 为系统复制快捷键，且会影响 EchoBuddy 读写文字，不可设为全局热键。',
  'Ctrl+V': 'Ctrl+V 为系统粘贴快捷键，且会影响 EchoBuddy 写入文字，不可设为全局热键。',
  'Ctrl+X': 'Ctrl+X 为系统剪切快捷键，不可设为全局热键。',
  'Ctrl+A': 'Ctrl+A 为系统全选快捷键，不可设为全局热键。',
  'Ctrl+Z': 'Ctrl+Z 为系统撤销快捷键，不可设为全局热键。',
  'Alt+F4': 'Alt+F4 为系统关闭窗口快捷键，不可设为全局热键。',
  'Ctrl+Space': 'Ctrl+Space 常用于输入法切换，不可设为全局热键。',
  'Shift+Space': 'Shift+Space 常用于输入法全半角切换，不可设为全局热键。',
  'Win+L': 'Win+L 为系统锁屏快捷键，不可设为全局热键。',
};

const WARNING_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'Ctrl+D': '常用于浏览器收藏、字体设置或编辑器多选',
  'Ctrl+R': '常用于浏览器刷新页面和编辑器操作',
  'Ctrl+Q': '常用于退出应用或快捷操作',
  'Ctrl+Y': '常用于撤销后的重做',
  'Ctrl+S': '常用于保存文件',
  'Ctrl+F': '常用于页面或文档查找',
  'Ctrl+W': '常用于关闭当前标签页或窗口',
  'Ctrl+T': '常用于新建标签页',
  'Ctrl+N': '常用于新建窗口或文档',
  'Ctrl+P': '常用于打印或命令面板',
  'Ctrl+H': '常用于查找替换或历史记录',
  'Ctrl+L': '常用于聚焦地址栏',
  'Ctrl+O': '常用于打开文件',
  'Ctrl+K': '常用于插入链接或快捷命令',
  F1: '常用于打开帮助文档',
  F2: '常用于文件重命名和 Excel 单元格编辑',
  F5: '常用于刷新页面或启动调试',
  F11: '常用于切换全屏模式',
  F12: '常用于打开浏览器开发者工具',
};

export function normalizeShortcut(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const parts = value.split('+'), key = parts.pop() ?? '';
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key)) return;
  if (!parts.length) return /^F\d+$/.test(key) ? key : undefined;
  if (new Set(parts).size !== parts.length || parts.some(part => !(SHORTCUT_MODIFIERS as readonly string[]).includes(part))) return;
  return [...SHORTCUT_MODIFIERS.filter(modifier => parts.includes(modifier)), key].join('+');
}

export function classifyShortcut(value: unknown): ShortcutRisk | undefined {
  if (typeof value === 'string' && Object.hasOwn(FORBIDDEN_SPECIAL, value)) {
    return { level: 'forbidden', reason: FORBIDDEN_SPECIAL[value] };
  }
  const combo = normalizeShortcut(value);
  if (!combo) return undefined;

  if (Object.hasOwn(FORBIDDEN_SHORTCUTS, combo)) {
    return { level: 'forbidden', reason: FORBIDDEN_SHORTCUTS[combo] };
  }

  const parts = combo.split('+');
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);

  if (modifiers.length === 1 && modifiers[0] === 'Shift' && /^(?:[A-Z0-9]|Space)$/.test(key)) {
    return { level: 'forbidden', reason: `${combo} 会影响正常输入大小写或符号，不可设为全局热键。` };
  }

  if (Object.hasOwn(WARNING_DESCRIPTIONS, combo)) {
    const desc = WARNING_DESCRIPTIONS[combo];
    return {
      level: 'warning',
      shortReason: `${combo} ${desc}，设为全局热键后在其他软件中会失效。`,
      confirmReason: `${desc}，设为全局热键后在其他软件中将无法使用。`,
    };
  }

  if (modifiers.length === 1 && modifiers[0] === 'Ctrl' && /^[A-Z0-9]$/.test(key)) {
    return {
      level: 'warning',
      shortReason: `${combo} 属于单 Ctrl 常用组合，设为全局热键后在部分软件中会失效。`,
      confirmReason: '单 Ctrl 组合常用于软件内快捷操作，设为全局热键后在多数应用中会失效。',
    };
  }

  if (modifiers.length === 1 && modifiers[0] === 'Win') {
    return {
      level: 'warning',
      shortReason: `${combo} 为系统 Win 组合键，可能与 Windows 系统快捷键冲突。`,
      confirmReason: 'Win 组合键通常保留给 Windows 系统功能，可能影响系统操作。',
    };
  }

  return { level: 'ok' };
}

export function isForbiddenShortcut(value: unknown): boolean {
  return classifyShortcut(value)?.level === 'forbidden';
}

export function withKeptPrevious(reason: string): string {
  return reason.replace(/。$/, '') + '，原设置已保留。';
}
