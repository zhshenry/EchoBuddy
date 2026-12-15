// Adapted from AI HUB-Huawei's welink.js (MIT); see assets/licenses/ai-hub-huawei.txt.
import { stripVTControlCharacters } from 'node:util';
import type { FeedbackLoginState } from '../shared/feedback';

function qrImage(text: string): string | undefined {
  let box: { width: number; rows: string[] } | undefined, last: string[] | undefined;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const border = /^\s*\+(-+)\+\s*$/.exec(line);
    if (border) {
      if (box?.rows.length && box.width === border[1].length) { last = box.rows; box = undefined; }
      else box = { width: border[1].length, rows: [] };
    } else if (box) {
      const row = /^\s*\|([ █▀▄]*)\|\s*$/.exec(line);
      if (!row || row[1].length > 256 || box.rows.length >= 128) box = undefined;
      else box.rows.push(row[1]);
    }
  }
  if (!last) return;
  const width = Math.max(...last.map(row => row.length)), matrix: boolean[][] = [];
  for (const line of last) {
    const cells = [...line.padEnd(width, ' ')];
    matrix.push(cells.map(cell => cell === '█' || cell === '▀'), cells.map(cell => cell === '█' || cell === '▄'));
  }
  const top = matrix.findIndex(row => row.some(Boolean));
  if (top < 0) return;
  let bottom = matrix.length - 1, left = width, right = -1;
  while (!matrix[bottom].some(Boolean)) bottom--;
  for (const row of matrix.slice(top, bottom + 1)) row.forEach((black, x) => { if (black) { left = Math.min(left, x); right = Math.max(right, x); } });
  const size = bottom - top + 1;
  if (size < 21 || size > 177 || (size - 21) % 4 !== 0 || right - left + 1 !== size) return;
  let path = '';
  matrix.slice(top, bottom + 1).forEach((row, y) => row.slice(left, right + 1).forEach((black, x) => {
    if (black) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  }));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size + 8} ${size + 8}" width="${(size + 8) * 7}" height="${(size + 8) * 7}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="${path}"/></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

export function welinkLoginOutput(raw: string): FeedbackLoginState {
  const text = stripVTControlCharacters(raw).split(/\r\n|\n|\r/)
    .filter(line => !/^.*\[(?:WARN|WARNING|ERROR|INFO|DEBUG)\]\s*Telemetry\b/i.test(line)).join('\n');
  const errors: [RegExp, string][] = [
    [/Cannot connect to WeLink PC|WeLink PC (?:not running|verification timeout)|WebSocket Connect Timeout/i, '请先打开并登录本机 WeLink 桌面端，再重新生成二维码。'],
    [/QR\s+code[^\r\n]*(?:timed?\s*out|expired)|二维码[^\r\n]*(?:超时|过期)/i, '二维码已过期，请重新生成后扫码。'],
    [/QR\s+code\s+request\s+failed|Failed to (?:parse|resolve)[^\r\n]*(?:QR|host)|Polling error|Could not connect to server|Failed to connect to[^\r\n]*proxy/i, '无法完成二维码请求，请检查公司网络或 VPN 后重试。'],
    [/sign\/nonce\/timestamp|invalid sign data|auth_sign_ws_failed/i, '未能取得 WeLink 客户端签名，请确认本机客户端已登录本人账号后重试。'],
    [/credentials corrupted|Failed to parse credentials JSON|Credential decryption failed/i, '命令行登录信息损坏，请按命令行提示修复后重新扫码。'],
  ];
  for (const [pattern, message] of errors) if (pattern.test(text)) return { phase: 'error', message };
  const candidate = text.match(/open\s+this\s+URL[^\r\n]*[\r\n]+\s*(https:\/\/[^\s"<>]+)/i)?.[1]
    ?? text.match(/https:\/\/[^\s"<>]+/g)?.at(-1);
  let url: string | undefined;
  try {
    const parsed = new URL(candidate ?? '');
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.href.length <= 4096) url = parsed.href;
  } catch { /* A login URL is optional. */ }
  if (/Scan successful/i.test(text)) return { phase: 'scanned', message: '已扫码，请在手机上确认，正在等待登录完成。' };
  const qr = qrImage(text);
  if (qr) return { phase: 'waiting', message: '请用手机 WeLink 扫码，并在手机上确认登录。', qr, url };
  if (url) return { phase: 'waiting', message: '可在浏览器中打开登录页扫码，或使用命令行窗口登录。', url };
  if (/Waiting for scan|\uFFFD/i.test(text)) return { phase: 'waiting', message: '二维码未能显示，可改用浏览器或命令行窗口登录。' };
  return { phase: 'requesting', message: '正在获取 WeLink 登录二维码…' };
}
