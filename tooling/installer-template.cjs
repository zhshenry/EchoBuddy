// Keep the upstream installer and uninstaller, with the scope migration performed in the
// signed-in user's normal process. Never execute a per-user uninstaller under UAC.
const { cpSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil.js');
const dir = join(__dirname, '..', 'release', 'nsis-template');
mkdirSync(dir, { recursive: true });
cpSync(nsis.nsisTemplatesDir, dir, { recursive: true });
const section = join(dir, 'installSection.nsh');
const source = readFileSync(section, 'utf8');
const userUninstall = /^\$\{if\} \$installMode == "all"\r?\n  !insertmacro uninstallOldVersion HKEY_CURRENT_USER\r?\n  !insertmacro handleUninstallResult HKEY_CURRENT_USER\r?\n\$\{endIf\}/m;
if (!userUninstall.test(source)) throw new Error('Check the per-user migration against the new NSIS template.');
writeFileSync(section, source.replace(userUninstall, ''));
nsis.nsisTemplatesDir = dir;
