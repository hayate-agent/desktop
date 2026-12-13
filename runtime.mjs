import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { createDashboard } from '../webui/server/server.mjs';
import { createClient } from '@hayate-agent/sdk';

async function freePort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  return port;
}

export async function startLocal({ home, root = resolve(import.meta.dirname, '..'), node = 'node', cwd = join(home, 'projects'), onExit = () => {} }) {
  const plugin = name => join(root, 'plugins', name, 'index.mjs');
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  async function seed(name, data) {
    try { await writeFile(join(home, name), JSON.stringify(data), { flag: 'wx', mode: 0o600 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  await seed('hayate-agent.yaml', { cwd, plugins: ['credentials', 'workspace'].map(plugin) });
  await seed('settings.local.yaml', { gatewayPlugins: { webui: { module: plugin('dashboard-api') } } });
  const child = fork(join(root, 'core/dist/cli.js'), ['run', '--home', home], {
    cwd, execPath: node, execArgv: [], env: { ...process.env, HAYATE_AGENT_HOME: home, HAYATE_DESKTOP_PRIVATE: '1', HAYATE_WEBUI_PORT: '0' },
  });
  let gateway, stopping, running = false;
  const exited = new Promise(done => child.once('close', done));
  const stop = () => stopping ??= (async () => {
    running = false;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await Promise.all([gateway?.stop(), exited]);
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
    const origin = `http://127.0.0.1:${await freePort()}`, key = randomUUID();
    gateway = await createDashboard({ origin, upstream: backend.origin, desktop: { front: key, back: backend.key } });
    const client = createClient(async path => {
      const response = await fetch(origin + path, { headers: { 'X-Hayate-Desktop': key }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw Error(`Local workspace unavailable (${response.status})`);
      return response.json();
    });
    const workspace = await client.workspace();
    if (workspace.capabilities.workspaces !== 1) throw Error('Workspace plugin missing');
    await workspace.state();
    running = true;
    exited.then(() => { if (running) { void stop(); onExit(); } });
    return { origin, key, stop };
  } catch (e) { await stop(); throw e; }
  finally { clearTimeout(timer); }
}
