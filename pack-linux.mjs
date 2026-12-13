// Build from source snapshots, never from an existing agent profile or stale dist.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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
  const web = await snapshot('webui', [...base, 'dashboard', 'scripts']);
  npm(web, 'ci', '--allow-remote=root', '--ignore-scripts', '--no-audit', '--no-fund');
  npm(web, 'run', 'build');
  const keep = ['mermaid.html', 'chat-renderer.js', 'chat-renderer.js.LEGAL.txt', 'dashboard.js', 'components.css', 'chat-output.css', 'app-sandbox', 'app-sandbox.html'];
  for (const name of await readdir(join(web, 'dist/public'))) if (!keep.includes(name)) await rm(join(web, 'dist/public', name), { recursive: true });
  await Promise.all(['scripts','node_modules','dashboard'].map(name => rm(join(web, name), { recursive: true })));
  await snapshot('webui', ['dashboard/public/icon-512.png']);
  await snapshot('desktop', ['main.mjs', 'runtime.mjs', 'providers.mjs', 'login.mjs', 'speech.mjs', 'ui', 'LICENSE']);
  await cp(join(here, 'node_modules/@hayate-agent/sdk'), join(app, 'node_modules/@hayate-agent/sdk'), { recursive: true });
  npm(core, 'ci', '--ignore-scripts', '--no-audit', '--no-fund');
  npm(core, 'run', 'build');
  npm(core, 'prune', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund');
  await rm(join(core, 'scripts'), { recursive: true });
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
  // Desktop and WebUI are published independently. An older WebUI can build
  // successfully without exporting the renderer that the desktop imports.
  const required = [...keep.filter(name => name !== 'app-sandbox' && !name.endsWith('.LEGAL.txt')),
    ...['frame.js', 'tailwind.js', 'mermaid.min.js', 'mermaid-frame.js'].map(name => `app-sandbox/${name}`)];
  for (const name of required) {
    const asset = await stat(join(web, 'dist/public', name)).catch(() => null);
    if (!asset?.isFile() || !asset.size) throw Error(`Missing desktop asset ${name}. Build with a compatible WebUI checkout.`);
  }
  const archive = join(output, 'hayate-linux-x64.tar.gz');
  run(build, 'tar', '-czf', archive + '.tmp', 'Hayate');
  await rename(archive + '.tmp', archive);
  console.log(archive);
} finally { await rm(build, { recursive: true, force: true }); }
