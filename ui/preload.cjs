const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hayate', {
  call: (action, data) => ipcRenderer.invoke('hayate', action, data),
  onLogin: fn => ipcRenderer.on('login', (_, data) => fn(data)),
});
