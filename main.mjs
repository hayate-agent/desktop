import { app, BrowserWindow, dialog, ipcMain, session, shell, safeStorage } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { startLocal } from './runtime.mjs';
import { discover, profiles, inspect } from './providers.mjs';
import { connect, serverOrigin } from '@hayate-agent/sdk/http';

if (process.platform === 'linux' && process.env.XDG_CURRENT_DESKTOP === 'Hyprland' && !app.commandLine.hasSwitch('password-store')) app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
const node = app.isPackaged ? join(process.resourcesPath, 'node') : 'node';
const file = join(import.meta.dirname, 'ui/index.html');
const dir = app.getPath('userData'), pi = join(dir, 'providers');
let win, store, local, starting, closing, loginChild, changing;
const connections = new Map();
const boot = async () => {
  const env = await store.environment();
  local = await startLocal({ home: join(dir, 'agent'), node, env, onExit: () => app.quit() });
  connections.set('local', local);
};
async function reload() {
  if (!local) return;
  if ((await local.workspace.state()).streams.some(s => s.activity)) throw Error('Verbindung gespeichert. Nach Abschluss der Aufgaben neu starten.');
  await local.stop(); connections.delete('local');
  starting = boot(); await starting;
}
function login(id) {
  if (loginChild) throw Error('Anmeldung läuft bereits.');
  return new Promise((resolve, reject) => {
    const child = loginChild = fork(join(import.meta.dirname, 'login.mjs'), id ? [id] : [], {
      execPath: node, execArgv: [], env: { ...process.env, PI_CODING_AGENT_DIR: pi }, silent: true,
    });
    child.stdout.resume(); child.stderr.resume();
    const timer = setTimeout(() => child.kill(), 300000);
    let result;
    child.on('message', msg => {
      if (msg.choices || msg.done) { result = msg.choices ?? true; return; }
      if (msg.prompt) win.webContents.send('login', { prompt: msg.prompt });
      if (msg.event) {
        const e = msg.event, url = e.type === 'auth_url' ? e.url : e.verificationUri;
        if (url && url.startsWith('https://')) shell.openExternal(url).catch(() => child.kill());
        win.webContents.send('login', { info: e.userCode ? `Gerätecode: ${e.userCode}` : e.instructions || e.message || 'Anmeldung im Browser abschließen.' });
      }
    });
    child.once('error', () => reject(Error('Anmeldedienst nicht verfügbar.')));
    child.once('close', () => { clearTimeout(timer); loginChild = null; result ? resolve(result) : reject(Error('Anmeldung nicht abgeschlossen.')); });
  });
}
async function remote(url, credentials) {
  const origin = serverOrigin(url);
  let profile = connections.get(origin);
  if (!profile?.client) {
    const jar = session.fromPartition(randomUUID());
    const client = connect(origin, (target, options) => jar.fetch(target, { ...options, useSessionCookies: true, signal: AbortSignal.timeout(60000) }));
    profile = { client, jar };
  }
  if (credentials?.code) await profile.client.redeem(credentials.code);
  else if (credentials?.username) await profile.client.login(credentials.username, credentials.password);
  if (!(await profile.client.auth()).authenticated) throw Error('Bitte mit Code oder Passwort anmelden.');
  profile.workspace = await profile.client.workspace(); connections.set(origin, profile);
  return origin;
}
async function handle(action, value) {
  if (action === 'answer') { if (loginChild?.connected) loginChild.send(value); return; }
  if (action === 'cancel') { loginChild?.kill(); return; }
  if (action === 'sources') return { local: !!local, servers: [...connections.keys()], profiles: store.list() };
  if (action === 'discover') return discover();
  if (action === 'remote') return remote(value.url, value);
  if (action === 'logout' && value !== 'local') {
    const p = connections.get(value);
    try { await p.client.logout(); } finally { connections.delete(value); await p.jar.clearStorageData(); } return;
  }
  if (action === 'oauth') return login();
  if (action === 'save' || action === 'login') {
    if (!local || changing) throw Error('Lokaler Agent nicht bereit.');
    changing = true;
    try {
      let id;
      if (action === 'login') { id = value; if (!id) throw Error('Anbieter fehlt'); await login(id); }
      else {
        const spec = value.local ? (await discover()).find(p => p.baseUrl === value.url) : await inspect(value);
        if (!spec) throw Error('Lokaler Server nicht erreichbar');
        if (!value.local && value.name?.trim()) spec.name = value.name.trim().slice(0, 60);
        id = await store.add(spec, value.local ? '' : value.key);
      }
      await reload(); return id;
    } finally { changing = false; }
  }
  const ws = connections.get(value.source)?.workspace;
  if (!ws || changing) throw Error('Verbindung nicht bereit');
  if (action === 'agents') {
    const list = await ws.agents();
    if (ws.capabilities['local-agent-protocol-v1'] && ws.capabilities['local-agent'] !== false && !list.some(a => a.id === 'local')) list.unshift({ id: 'local', name: value.source === 'local' ? 'Dieser Computer' : 'Server-Agent' });
    return list;
  }
  if (action === 'request' && ['streams', 'projects', 'messages'].includes(value.capability) && ['list','read','new-chat-models','models','create','send','stop','model'].includes(value.input?.action)) return ws.peerRequest(value.agent, value.capability, value.input);
  throw Error('Unbekannter Befehl');
}
ipcMain.handle('hayate', (event, action, value) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(file).href) throw Error('Invalid sender');
  return handle(action, value);
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (closing) return;
  event.preventDefault(); closing = true; loginChild?.kill();
  void Promise.resolve(starting).catch(() => {}).then(() => local?.stop()).finally(() => app.quit());
});
app.whenReady().then(async () => {
  store = await profiles(pi, safeStorage);
  const urls = process.argv.filter(a => a.startsWith('--server=')).map(a => serverOrigin(a.slice(9)));
  if (!urls.length || process.argv.includes('--local')) { starting = boot(); await starting; }
  for (const origin of urls) connections.set(origin, {});
  win = new BrowserWindow({ width: 1130, height: 800, minWidth: 670, minHeight: 540, autoHideMenuBar: true, backgroundColor: '#faf9f6', webPreferences: {
    preload: join(import.meta.dirname, 'ui/preload.cjs'), partition: randomUUID(), sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w, _p, done) => done(false));
  await win.loadFile(file);
}).catch(error => { if (!closing) dialog.showErrorBox('Hayate', error.message); app.quit(); });
