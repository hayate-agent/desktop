// Build from source snapshots, never from an existing agent profile or stale dist.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile, readFile, open, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const mac = process.argv.includes('--mac');
if (mac ? process.platform !== 'darwin' || process.arch !== 'arm64' : process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires native macOS arm64 (--mac) or Linux x64');
const here = import.meta.dirname, source = resolve(here, '..');
const output = join(here, 'dist');
await mkdir(output, { recursive: true });
const build = await mkdtemp(join(tmpdir(), 'hayate-pack-'));
const root = join(build, mac ? 'Hayate.app' : 'Hayate'), resources = join(root, mac ? 'Contents/Resources' : 'resources'), app = join(resources, 'app');
const {version} = JSON.parse(await readFile(join(here,'package.json')));
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: 'inherit' });
const npm = (cwd, ...args) => run(cwd, 'npm', ...args);
async function snapshot(repo, files) {
  const dir = join(app, repo);
  const from = repo === 'desktop' ? here : join(source, repo);
  for (const name of files) await cp(join(from, name), join(dir, name), { recursive: true });
  return dir;
}
try {
  const electron = createRequire(import.meta.url)('electron');
  if (mac) {
    run(build,'ditto',resolve(electron,'../../..'),root);
    const archive = 'node-v22.22.3-darwin-arm64.tar.gz';
    run(build,'curl','-fsSL','--retry','3','https://nodejs.org/dist/v22.22.3/'+archive,'-o',archive);
    if (createHash('sha256').update(await readFile(join(build,archive))).digest('hex') !== '0da7ff74ef8611328c8212f17943368713a2ad953fb7d89a8c8a0eae87c23207') throw Error('Node checksum mismatch');
    run(build,'tar','xzf',archive,'node-v22.22.3-darwin-arm64/bin/node','node-v22.22.3-darwin-arm64/LICENSE');
    await cp(join(build,'node-v22.22.3-darwin-arm64/bin/node'),join(resources,'node'));
    await cp(join(build,'node-v22.22.3-darwin-arm64/LICENSE'),join(resources,'NODE-LICENSE'));
  } else {
    await cp(resolve(electron, '..'), root, { recursive: true });
    await rename(join(root, 'electron'), join(root, 'hayate'));
    await cp(join(here, 'node_modules/node-linux-x64/bin/node'), join(resources, 'node'));
    await cp(join(here, 'node_modules/node-linux-x64/LICENSE'), join(resources, 'NODE-LICENSE'));
  }
  await rm(join(resources, 'default_app.asar'), { force: true });
  const base = ['package.json', 'package-lock.json', 'LICENSE'];
  const core = await snapshot('core', [...base, 'src', 'scripts', 'third_party', 'plugins.lock.json', 'plugin-assets.lock.json', 'tsconfig.json']);
  const web = await snapshot('webui', [...base, 'dashboard', 'scripts']);
  // Older pinned WebUI snapshots predate the dashboard's pricing import.
  const pricing = 'pi-adapter/project-pricing.mjs';
  const available = await stat(join(source, 'webui', pricing)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (available) await snapshot('webui', [pricing]);
  npm(web, 'ci', '--allow-remote=root', '--ignore-scripts', '--no-audit', '--no-fund');
  npm(web, 'run', 'build');
  const keep = ['mermaid.html', 'chat-renderer.js', 'chat-renderer.js.LEGAL.txt', 'dashboard.js', 'components.css', 'chat-output.css', 'app-sandbox', 'app-sandbox.html'];
  for (const name of await readdir(join(web, 'dist/public'))) if (!keep.includes(name)) await rm(join(web, 'dist/public', name), { recursive: true });
  await Promise.all(['scripts','node_modules','dashboard'].map(name => rm(join(web, name), { recursive: true })));
  await rm(join(web, 'pi-adapter'), { recursive: true, force: true });
  await snapshot('webui', ['dashboard/public/icon-512.png']);
  await snapshot('desktop', ['main.mjs', 'runtime.mjs', 'providers.mjs', 'login.mjs', 'speech.mjs', 'updates.mjs', 'mac-update.mjs', 'ui', 'LICENSE']);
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
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'hayate-desktop', version, main: 'desktop/main.mjs' }));
  if (!mac) await writeFile(join(root, 'hayate-agent'), `#!/bin/sh\nbase=$(dirname "$(readlink -f "$0")")/resources\nexport PATH="$base:$PATH"\nexec "$base/node" "$base/app/core/dist/launcher.js" "$@"\n`, { mode: 0o755 });
  // Desktop and WebUI are published independently. An older WebUI can build
  // successfully without exporting the renderer that the desktop imports.
  const required = [...keep.filter(name => name !== 'app-sandbox' && !name.endsWith('.LEGAL.txt')),
    ...['frame.js', 'tailwind.js', 'mermaid.min.js', 'mermaid-frame.js'].map(name => `app-sandbox/${name}`)];
  for (const name of required) {
    const asset = await stat(join(web, 'dist/public', name)).catch(() => null);
    if (!asset?.isFile() || !asset.size) throw Error(`Missing desktop asset ${name}. Build with a compatible WebUI checkout.`);
  }
  if (mac) {
    const plist=join(root,'Contents/Info.plist');
    for (const [k,v] of Object.entries({CFBundleDisplayName:'Hayate',CFBundleName:'Hayate',CFBundleIdentifier:'net.hayate.desktop',CFBundleShortVersionString:version,CFBundleVersion:version,CFBundleIconFile:'hayate.icns'})) run(build,'plutil','-replace',k,'-string',v,plist);
    try {
      execFileSync('plutil',['-insert','NSMicrophoneUsageDescription','-string','Dictate messages in Hayate.',plist],{cwd:build,stdio:'pipe'});
    } catch {
      run(build,'plutil','-replace','NSMicrophoneUsageDescription','-string','Dictate messages in Hayate.',plist);
    }
    const icons=join(build,'hayate.iconset');await mkdir(icons);
    for (const size of [16,32,128,256,512]) for (const scale of [1,2]) run(build,'sips','-z',String(size*scale),String(size*scale),join(web,'dashboard/public/icon-512.png'),'--out',join(icons,`icon_${size}x${size}${scale===2?'@2x':''}.png`));
    run(build,'iconutil','-c','icns',icons,'-o',join(resources,'hayate.icns'));
    run(build,'codesign','--force','--sign','-',root);
    run(build,'codesign','--verify','--strict',root);
    const stage = join(build,'image'); await mkdir(stage); await rename(root,join(stage,'Hayate.app')); await symlink('/Applications',join(stage,'Applications'));
    const dmg=join(build,`Hayate-${version}-arm64-test.dmg`);
    run(build,'hdiutil','create','-quiet','-volname','Hayate Test','-srcfolder',stage,'-format','UDZO','-fs','HFS+',dmg);
    run(build,'hdiutil','verify',dmg);
    await cp(dmg,join(output,`Hayate-${version}-arm64-test.dmg`));
  } else {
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
  }
} finally { await rm(build, { recursive: true, force: true }); }
