import { app, BrowserWindow, dialog, session } from 'electron';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startLocal } from './runtime.mjs';
import { serverOrigin } from '@hayate-agent/sdk/http';

let local, closing = false, starting;
const windows = new Set();
function open(origin, key) {
  const isolated = session.fromPartition(randomUUID());
  isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  if (key) isolated.webRequest.onBeforeSendHeaders((details, done) => {
    const url = new URL(details.url);
    if (url.protocol === 'ws:') url.protocol = 'http:';
    if (url.origin === origin) details.requestHeaders['X-Hayate-Desktop'] = key;
    done({ requestHeaders: details.requestHeaders });
  });
  const win = new BrowserWindow({ width: 1200, height: 840, show: false, webPreferences: {
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  windows.add(win);
  win.on('closed', () => windows.delete(win));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  win.webContents.on('will-redirect', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  return win.loadURL(origin).then(() => { if (!closing) win.show(); });
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (closing) return;
  event.preventDefault(); closing = true;
  void Promise.resolve(starting).catch(() => {}).then(() => local?.stop()).finally(() => app.quit());
});
app.whenReady().then(async () => {
  const remote = process.argv.filter(a => a.startsWith('--server=')).map(a => serverOrigin(a.slice(9)));
  if (!remote.length || process.argv.includes('--local')) {
    const node = app.isPackaged ? join(process.resourcesPath, 'node') : 'node';
    starting = startLocal({ home: join(app.getPath('userData'), 'agent'), node, onExit: () => app.quit() });
    local = await starting;
    if (!closing) await open(local.origin, local.key);
  }
  for (const origin of remote) if (!closing) await open(origin);
}).catch(error => {
  console.error(error.message);
  if (!closing) dialog.showErrorBox('Hayate startup failed', error.message);
  app.quit();
});
