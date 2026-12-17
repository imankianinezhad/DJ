const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const extractor = require('./extractor');

const AUDIO_EXT = ['mp3','wav','ogg','oga','m4a','aac','flac','opus','webm','wma','mp4','m4v','mka','mkv','mov','ac3','eac3','mp2'];
const isAudio = p => AUDIO_EXT.includes(path.extname(p).slice(1).toLowerCase());

function createWindow() {
  const win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 680,
    backgroundColor: '#140506', title: 'DJ IMAN',
    icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
}

ipcMain.handle('open-files', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, {
    title: 'DJ IMAN', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXT }]
  });
  if (r.canceled) return [];
  const out = [];
  for (const p of r.filePaths) {
    try { const st = await fs.stat(p); out.push({ path: p, name: path.basename(p), size: st.size }); } catch (_) {}
  }
  return out;
});

ipcMain.handle('read-file', async (_e, p) => {
  if (typeof p !== 'string' || !isAudio(p)) throw new Error('not an audio file');
  return await fs.readFile(p);
});

app.whenReady().then(() => { extractor.register(); createWindow(); });
app.on('window-all-closed', () => app.quit());
