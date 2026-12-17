const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('djNative', {
  isElectron: true,
  openFiles: () => ipcRenderer.invoke('open-files'),
  readFile: async (p) => new Uint8Array(await ipcRenderer.invoke('read-file', p)),
  ex: {
    url: (o) => ipcRenderer.invoke('ex-url', o),
    file: (o) => ipcRenderer.invoke('ex-file', o),
    cancel: (id) => ipcRenderer.invoke('ex-cancel', id),
    getDir: () => ipcRenderer.invoke('ex-get-dir'),
    setDir: () => ipcRenderer.invoke('ex-set-dir'),
    openDir: () => ipcRenderer.invoke('ex-open-dir'),
    show: (p) => ipcRenderer.invoke('ex-show', p),
    onEvent: (cb) => ipcRenderer.on('ex-event', (_e, ev) => cb(ev))
  },
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } }
});
