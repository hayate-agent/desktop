// Build from source snapshots, never from an existing agent profile or stale dist.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile, readFile, open, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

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
  await snapshot('desktop', ['main.mjs', 'runtime.mjs', 'providers.mjs', 'login.mjs', 'speech.mjs', 'updates.mjs', 'ui', 'LICENSE']);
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
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'hayate-desktop', version: JSON.parse(await readFile(join(here,'package.json'))).version, main: 'desktop/main.mjs' }));
  await writeFile(join(root, 'hayate-agent'), `#!/bin/sh\nbase=$(dirname "$(readlink -f "$0")")/resources\nexport PATH="$base:$PATH"\nexec "$base/node" "$base/app/core/dist/launcher.js" "$@"\n`, { mode: 0o755 });
  // Desktop and WebUI are published independently. An older WebUI can build
  // successfully without exporting the renderer that the desktop imports.
  const required = [...keep.filter(name => name !== 'app-sandbox' && !name.endsWith('.LEGAL.txt')),
    ...['frame.js', 'tailwind.js', 'mermaid.min.js', 'mermaid-frame.js'].map(name => `app-sandbox/${name}`)];
  for (const name of required) {
    const asset = await stat(join(web, 'dist/public', name)).catch(() => null);
    if (!asset?.isFile() || !asset.size) throw Error(`Missing desktop asset ${name}. Build with a compatible WebUI checkout.`);
  }
  await writeFile(join(root,'AppRun'), '#!/bin/sh\nexec "$APPDIR/hayate" "$@"\n', {mode:0o755});
  await writeFile(join(root,'hayate.desktop'), '[Desktop Entry]\nName=Hayate Desktop\nType=Application\nExec=hayate\nIcon=hayate\nCategories=Development;\n');
  await cp(join(web,'dashboard/public/icon-512.png'),join(root,'hayate.png'));
  await symlink('hayate.png',join(root,'.DirIcon'));
  const runtime = join(build,'runtime');
  run(build,'curl','-fsSL','--retry','3','-H','Accept: application/octet-stream','https://api.github.com/repos/AppImage/type2-runtime/releases/assets/657374641','-o',runtime);
  const bytes = await readFile(runtime);
  if (createHash('sha256').update(bytes).digest('hex') !== '617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46') throw Error('AppImage runtime checksum mismatch');
  const image = join(output,'Hayate-x86_64.AppImage');
  const temp = join(build,'Hayate.AppImage');
  run(build,'mksquashfs',root,temp,'-offset',String(bytes.length),'-comp','zstd','-noappend','-all-root','-no-progress','-processors','2');
  const fd = await open(temp,'r+');
  try { await fd.writeFile(bytes); await fd.chmod(0o755); } finally { await fd.close(); }
  run(build,temp,'--appimage-version');
  await cp(temp,image+'.tmp'); await rename(image+'.tmp',image);
  console.log(image);
} finally { await rm(build, { recursive: true, force: true }); }
