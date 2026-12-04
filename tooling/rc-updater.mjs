import { readFileSync } from 'node:fs';

// electron-updater 6.8.9 otherwise traps an opted-in RC client on the rc channel.
export function patchRcUpdater(source) {
  const condition = 'if (isNextPreRelease) {';
  if (source.split(condition).length !== 2) throw new Error('RC updater compatibility must be reviewed after an SDK change.');
  return source.replace(condition, 'if (isNextPreRelease || (currentChannel === "rc" && hrefChannel === null)) {');
}

export const rcUpdaterPlugin = {
  name: 'rc-updater',
  setup(build) {
    build.onLoad({ filter: /[\\/]electron-updater[\\/]out[\\/]providers[\\/]GitHubProvider\.js$/ }, ({ path }) => ({
      contents: patchRcUpdater(readFileSync(path, 'utf8')), loader: 'js',
    }));
  },
};
