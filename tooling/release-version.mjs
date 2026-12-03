const number = '(?:0|[1-9][0-9]*)';
const versionPattern = new RegExp(`^(${number}\\.${number}\\.${number})(?:-rc\\.([1-9][0-9]*))?$`);

export function releaseVersion(value) {
  const match = typeof value === 'string' ? versionPattern.exec(value) : null;
  if (!match || match[0] !== value) throw new Error('版本必须是 X.Y.Z-rc.N（N 从 1 开始）或明确转正式的 X.Y.Z。');
  return { version: value, base: match[1], rc: match[2] ?? null, prerelease: !!match[2], channel: match[2] ? 'rc' : 'latest' };
}

export function publicationVersion(value, stable = false) {
  const result = releaseVersion(value);
  if (result.prerelease === stable) throw new Error('默认只发布 RC；正式版必须通过转正式工具准备并显式传入 --stable。');
  return result;
}

export function compareVersions(left, right) {
  const a = releaseVersion(left), b = releaseVersion(right);
  const aa = a.base.split('.').map(BigInt), bb = b.base.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i] ? 1 : -1;
  if (a.rc === b.rc) return 0;
  if (!a.rc || !b.rc) return a.rc ? -1 : 1;
  return BigInt(a.rc) > BigInt(b.rc) ? 1 : -1;
}
