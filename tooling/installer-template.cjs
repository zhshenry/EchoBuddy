// Keep the upstream installer and uninstaller, with the scope migration performed in the
// signed-in user's normal process. Never execute a per-user uninstaller under UAC.
const { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
require('app-builder-lib');
const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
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

// Hash the final packaged files, after Electron resources and executable metadata are written.
const buildArchive = NsisTarget.prototype.buildAppPackage;
NsisTarget.prototype.buildAppPackage = async function (appOutDir, arch) {
  const archive = await buildArchive.call(this, appOutDir, arch);
  const checks = [];
  function visit(relative) {
    for (const item of readdirSync(join(appOutDir, relative), { withFileTypes: true })) {
      const name = join(relative, item.name);
      if (item.isDirectory()) { visit(name); continue; }
      if (!item.isFile() || /["$\r\n]/.test(name)) throw new Error('Invalid staged update path: ' + name);
      const sha = createHash('sha256').update(readFileSync(join(appOutDir, name))).digest('hex');
      checks.push(`!insertmacro VerifyEchoFile "${name}" "${sha}"`);
    }
  }
  visit('');
  writeFileSync(join(dir, 'stage-checks.nsh'), checks.join('\n') + '\n');
  return archive;
};
const installer = join(dir, 'installer.nsi');
writeFileSync(installer, readFileSync(installer, 'utf8') + '\n!ifndef BUILD_UNINSTALLER\n!include "${PROJECT_DIR}\\tooling\\update-stage.nsh"\n!endif\n');
