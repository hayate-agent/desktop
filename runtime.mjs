import { fork } from 'node:child_process';
import { mkdir, writeFile, symlink, rename, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createClient } from '@hayate-agent/sdk';

export async function startLocal({ home, root = resolve(import.meta.dirname, '..'), node = 'node', env = {}, cwd = join(home, 'projects'), onExit = () => {} }) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  // AppImage mount paths change on every launch. Persist only the stable profile link.
  const link = join(home, 'desktop-plugins');
  const temporary = link + '.' + process.pid;
  await rm(temporary, { force: true });
  await symlink(join(root, 'plugins'), temporary, 'dir');
  await rename(temporary, link);
  const plugin = name => join(link, name, 'index.mjs');
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  async function seed(name, data) {
    try { await writeFile(join(home, name), JSON.stringify(data), { flag: 'wx', mode: 0o600 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  // Only rewrite values from the original desktop JSON seed. Hand-authored YAML
  // and custom plugin paths are never serialized or replaced.
  for (const name of ['hayate-agent.yaml','settings.local.yaml']) {
    const path = join(home,name);
    const text = await readFile(path,'utf8').catch(e => { if(e.code !== 'ENOENT') throw e; });
    if (!text) continue;
    let data; try { data = JSON.parse(text); } catch { continue; }
    let next = text;
    const migrate = (old,kind) => {
      if (typeof old !== 'string' || !old.endsWith(`/resources/app/plugins/${kind}/index.mjs`)) return;
      if (old.startsWith('/tmp/.mount_') || /\/\.local\/opt\/hayate-(chat|desktop)-test\//.test(old) || old.includes('/Hayate/resources/app/plugins/')) {
        next = next.replace(JSON.stringify(old), () => JSON.stringify(plugin(kind)));
      }
    };
    if (name === 'hayate-agent.yaml' && Array.isArray(data?.plugins)) for (const old of data.plugins) for (const kind of ['credentials','workspace']) migrate(old,kind);
    if (name === 'settings.local.yaml') migrate(data?.gatewayPlugins?.webui?.module,'dashboard-api');
    if (next !== text) {
      await writeFile(path+'.migrating',next,{flag:'wx',mode:0o600});
      await rename(path+'.migrating',path);
    }
  }
  await seed('hayate-agent.yaml', { cwd, plugins: ['credentials', 'workspace'].map(plugin) });
  await seed('settings.local.yaml', { gatewayPlugins: { webui: { module: plugin('dashboard-api') } } });
  const child = fork(join(root, 'core/dist/cli.js'), ['run', '--home', home], {
    cwd, execPath: node, execArgv: [], env: { ...process.env, ...env, HAYATE_AGENT_HOME: home, HAYATE_DESKTOP_PRIVATE: '1', HAYATE_WEBUI_PORT: '0' },
  });
  let stopping, running = false;
  const exited = new Promise(done => child.once('close', done));
  const stop = () => stopping ??= (async () => {
    running = false;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  })();
  let timer;
  try {
    const backend = await new Promise((ok, fail) => {
      let api, ready = false;
      timer = setTimeout(() => fail(Error('Core startup timed out')), 45000);
      child.once('error', fail);
      child.on('message', msg => {
        if (msg.type === 'hayate-desktop') api = msg;
        if (msg.type === 'hayate-runtime-ready') ready = true;
        if (ready && api) ok(api);
      });
      exited.then(() => fail(Error('Core exited during startup')));
    });
    const { origin, key } = backend;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !key) throw Error('Invalid local API');
    const request = async (path, body) => {
      const response = await fetch(origin + path, {
        headers: { 'X-Hayate-Desktop': key, ...(body ? { Origin: origin, 'X-Hayate-WebUI': '1', 'Content-Type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(body ? 90000 : 10000) });
      if (!response.ok) throw Error(`Local workspace unavailable (${response.status})`);
      return response.json();
    };
    const workspace = await createClient(request).workspace();
    if (workspace.capabilities.workspaces !== 1) throw Error('Workspace plugin missing');
    await workspace.state();
    running = true;
    exited.then(() => { if (running) { void stop(); onExit(); } });
    return { stop, workspace, request };
  } catch (e) { await stop(); throw e; }
  finally { clearTimeout(timer); }
}
