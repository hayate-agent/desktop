import { app, BrowserWindow, dialog, ipcMain, session, shell, safeStorage, protocol, Menu } from 'electron';
import { join } from 'node:path';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { available, transcribe } from './speech.mjs';
import { updater } from './updates.mjs';
import { startLocal } from './runtime.mjs';
import { discover, profiles, inspect } from './providers.mjs';
import { connect, serverOrigin } from '@hayate-agent/sdk/http';

if (process.platform === 'linux' && process.env.XDG_CURRENT_DESKTOP === 'Hyprland' && !app.commandLine.hasSwitch('password-store')) app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
const node = app.isPackaged ? join(process.resourcesPath, 'node') : 'node';
protocol.registerSchemesAsPrivileged([{ scheme: 'hayate-ui', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const file = 'hayate-ui://desktop/index.html';
const assets = new Set(['index.html', 'style.css', 'output.css', 'chat.js', 'inspector.js', 'speech.js', 'i18n.js', 'layout.css']);
const shared = new Set(['mermaid.html','app-sandbox/mermaid.min.js','app-sandbox/mermaid-frame.js','chat-renderer.js', 'dashboard.js', 'components.css', 'chat-output.css', 'app-sandbox.html', 'app-sandbox/frame.js', 'app-sandbox/tailwind.js']);
async function serve(request) {
  const url = new URL(request.url), name = url.pathname.slice(1);
  if (request.method !== 'GET' || url.host !== 'desktop' || (!assets.has(name) && !shared.has(name))) return new Response(null, { status: 404 });
  const folder = assets.has(name) ? 'ui' : '../webui/dist/public';
  const headers = { 'Content-Type': name.endsWith('.html') ? 'text/html' : name.endsWith('.js') ? 'text/javascript' : 'text/css', 'X-Content-Type-Options': 'nosniff' };
  // Only public renderer scripts may be loaded by the sandbox's opaque origin.
  if (name === 'app-sandbox/mermaid.min.js' || name === 'app-sandbox/mermaid-frame.js') headers['Access-Control-Allow-Origin'] = 'null';
  if (name === 'mermaid.html') headers['Content-Security-Policy'] = "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
  if (name === 'app-sandbox.html') headers['Content-Security-Policy'] = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'self' blob: 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; connect-src https: wss:; base-uri 'none'; form-action 'none'";
  return new Response(await readFile(join(import.meta.dirname, folder, name)), { headers });
}
const dir = app.getPath('userData'), pi = join(dir, 'providers');
let win, store, local, starting, closing, loginChild, changing, updates, prompting;
async function offerRestart(next) {
  if (closing || prompting || !next || !win || win.isDestroyed()) return;
  prompting = true;
  try {
    const de = (await handle('sidebar',{appearance:true})).language;
    const german = de === 'de' || (!de || de === 'system') && app.getLocale().startsWith('de');
    const { response } = await dialog.showMessageBox(win,{type:'info', title:'Hayate Desktop',
      message:german ? `Version ${next} wurde geladen. Jetzt neu starten?` : `Version ${next} was downloaded. Restart now?`,
      detail:german ? 'Aktive lokale Aufgaben werden beim Neustart unterbrochen.' : 'Restarting will interrupt active local tasks.',
      buttons:german ? ['Neu starten','Später'] : ['Restart','Later'],defaultId:1,cancelId:1});
    if (response !== 0 || closing || updates.status().next !== next) return;
    const image = await updates.install();
    app.relaunch({execPath:image,args:process.argv.slice(1)}); app.quit();
  } catch(e) { dialog.showErrorBox('Hayate Update',e.message); } finally { prompting=false; }
}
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
    const request = async (path, body) => {
      const response = await jar.fetch(origin + path, { method: 'POST', credentials: 'include', redirect: 'error', useSessionCookies: true,
        headers: { Origin: origin, 'X-Hayate-WebUI': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw Error(`MCP: HTTP ${response.status}`);
      return response.json();
    };
    profile = { client, jar, request, origin };
  }
  if (credentials?.code) await profile.client.redeem(credentials.code);
  else if (credentials?.username) await profile.client.login(credentials.username, credentials.password);
  if (!(await profile.client.auth()).authenticated) throw Error('Bitte mit Code oder Passwort anmelden.');
  profile.workspace = await profile.client.workspace(); connections.set(origin, profile);
  return origin;
}
async function handle(action, value) {
  if (action === 'update-status') return updates.status();
  if (action === 'update-source') return updates.configure(value);
  if (action === 'update-check') return updates.check();
  if (action === 'update-restart') return offerRestart(updates.status().next);
  if (action === 'quit') { setImmediate(() => app.quit()); return; }
  if (action === 'speech-ready') return available();
  if (action === 'transcribe') return transcribe(value, connections.get(value.source));
  if (action === 'skill-folder' && local) {
    const path = join(pi, 'skills'); await mkdir(path, { recursive: true, mode: 0o700 });
    const error = await shell.openPath(path); if (error) throw Error(error); return;
  }
  if (action === 'sidebar') {
    const path = join(dir, value.appearance ? 'appearance.json' : 'sidebar.json');
    const all = await readFile(path, 'utf8').then(JSON.parse).catch(e => { if (e.code !== 'ENOENT') throw e; return {}; });
    const id = value.appearance ? 'appearance' : JSON.stringify([value.source, value.agent]);
    if (!value.prefs) return all[id] || {};
    all[id] = value.prefs;
    await writeFile(path + '.next', JSON.stringify(all), { mode: 0o600 });
    await rename(path + '.next', path); return;
  }
  if (action === 'external') {
    const url = new URL(value);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password || url.href.length > 4000) throw Error('Link nicht unterstützt');
    return shell.openExternal(url.href);
  }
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
  if (action === 'request' && value.capability === 'messages' && value.input?.action === 'mcp-oauth') {
    if (!['list','start','status','submit','cancel','account-setup'].includes(value.input.operation)) throw Error('Invalid operation');
    // Account links and OAuth redirects must never enter the WS replay ledger.
    if (!value.agent || ['.', '..'].includes(value.agent)) throw Error('Invalid agent');
    return connections.get(value.source).request(`/api/workspace/agents/${encodeURIComponent(value.agent)}/request`, { capability: 'messages', input: value.input });
  }
  if (action === 'request' && value.capability === 'streams' && ['move','rename','lifecycle'].includes(value.input?.action)) {
    const { action: op, streamId, projectId, archived, title } = value.input;
    if (op === 'lifecycle' && typeof archived !== 'boolean') throw Error('Invalid archive state');
    return ws.peerRequest(value.agent, 'streams', { action: op, streamId, ...(op === 'move' ? { projectId } : op === 'rename' ? { title } : { archived }) });
  }
  if (action === 'request' && ['streams', 'projects', 'messages'].includes(value.capability) && ['list','read','slash-commands','new-chat-models','models','create','send','stop','model','image-read','dashboard-tools','work','work-step','order','schedule'].includes(value.input?.action)) return ws.peerRequest(value.agent, value.capability, value.input);
  throw Error('Unbekannter Befehl');
}
ipcMain.handle('hayate', (event, action, value) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== file) throw Error('Invalid sender');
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
    preload: join(import.meta.dirname, 'ui/preload.cjs'), partition: 'persist:hayate-desktop-ui', sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  win.webContents.session.protocol.handle('hayate-ui', serve);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('context-menu', (_, info) => {
    if (info.frame !== win.webContents.mainFrame) return;
    const items = info.isEditable ? [{role:'undo'}, {role:'redo'}, {type:'separator'}, {role:'cut'}, {role:'copy'}, {role:'paste'}, {role:'selectAll'}] : [];
    if (!info.isEditable && info.selectionText) items.push({role:'copy'});
    if (items.length) Menu.buildFromTemplate(items).popup({window:win});
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionCheckHandler((wc, permission, origin, details) => wc === win.webContents && permission === 'media' && details.mediaType === 'audio' && ['hayate-ui://desktop','hayate-ui://desktop/'].includes(origin));
  win.webContents.session.setPermissionRequestHandler((wc, permission, done, details) => done(wc === win.webContents && permission === 'media' && details.isMainFrame && details.requestingUrl === file && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'));
  const mac = app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64';
  const image = mac ? join(process.resourcesPath,'../..') : app.isPackaged && process.platform === 'linux' ? process.env.APPIMAGE : undefined;
  updates = await updater({ dir, image, mac, version:app.getVersion(), vault:safeStorage, notify:next => setImmediate(()=>offerRestart(next)) });
  await win.loadURL(file);
  if (image) {
    const check = () => { if (!closing) void updates.check().catch(() => console.warn('Automatic update check failed')); };
    setTimeout(check, 8000).unref(); setInterval(check, 6*3600000).unref();
  }
}).catch(error => { if (!closing) dialog.showErrorBox('Hayate', error.message); app.quit(); });
