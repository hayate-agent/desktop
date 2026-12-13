// Build from source snapshots, never from an existing agent profile or stale dist.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
const here = import.meta.dirname, source = resolve(here, '..');
const output = join(here, 'dist');
await mkdir(output, { recursive: true });
const build = await mkdtemp(join(tmpdir(), 'hayate-pack-'));
const root = join(build, 'Hayate'), resources = join(root, 'resources'), app = join(resources, 'app');
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: 'inherit' });
const npm = (cwd, ...args) => run(cwd, 'npm', ...args);
async function snapshot(repo, files) {
  const dir = join(app, repo);
  for (const name of files) await cp(join(source, repo, name), join(dir, name), { recursive: true });
  return dir;
}
try {
  const electron = createRequire(import.meta.url)('electron');
  await cp(resolve(electron, '..'), root, { recursive: true });
  await rename(join(root, 'electron'), join(root, 'hayate'));
  await rm(join(resources, 'default_app.asar'), { force: true });
  await cp(join(here, 'node_modules/node-linux-x64/bin/node'), join(resources, 'node'));
  await cp(join(here, 'node_modules/node-linux-x64/LICENSE'), join(resources, 'NODE-LICENSE'));
  const base = ['package.json', 'package-lock.json', 'LICENSE'];
  const core = await snapshot('core', [...base, 'src', 'scripts', 'third_party', 'plugins.lock.json', 'plugin-assets.lock.json', 'tsconfig.json']);
  const web = await snapshot('webui', [...base, 'dashboard', 'scripts', 'server']);
  await snapshot('desktop', ['main.mjs', 'runtime.mjs', 'LICENSE']);
  await cp(join(here, 'node_modules/@hayate-agent/sdk'), join(app, 'node_modules/@hayate-agent/sdk'), { recursive: true });
  for (const dir of [core, web]) {
    npm(dir, 'ci', '--allow-remote=root', '--ignore-scripts', '--no-audit', '--no-fund');
    npm(dir, 'run', 'build');
    npm(dir, 'prune', '--allow-remote=root', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund');
    await rm(join(dir, 'scripts'), { recursive: true });
  }
  await rm(join(core, 'src'), { recursive: true });
  await rm(join(core, 'third_party'), { recursive: true });
  const plugins = await snapshot('plugins', ['LICENSE']);
  for (const name of ['credentials', 'workspace', 'dashboard-api', 'shared', 'agent-link']) {
    const files = execFileSync('git', ['ls-files', '-z', '--', `${name}/*.mjs`, `${name}/package*.json`], { cwd: join(source, 'plugins'), encoding: 'utf8' });
    await snapshot('plugins', files.split('\0').filter(file => file && !file.includes('/test/')));
  }
  npm(join(plugins, 'workspace'), 'ci', '--ignore-scripts', '--omit=dev', '--no-fund', '--no-audit');
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'hayate-desktop', version: '0.1.0', main: 'desktop/main.mjs' }));
  await writeFile(join(root, 'hayate-agent'), `#!/bin/sh\nbase=$(dirname "$(readlink -f "$0")")/resources\nexport PATH="$base:$PATH"\nexec "$base/node" "$base/app/core/dist/launcher.js" "$@"\n`, { mode: 0o755 });
  const archive = join(output, 'hayate-linux-x64.tar.gz');
  run(build, 'tar', '-czf', archive + '.tmp', 'Hayate');
  await rename(archive + '.tmp', archive);
  console.log(archive);
} finally { await rm(build, { recursive: true, force: true }); }
