const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { registerDesktopIpc } = require('../services/register-desktop-ipc.cjs');

function createWindow() {
  const window = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 1050,
    minHeight: 700,
    backgroundColor: '#111216',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  registerDesktopIpc(window);
  void window.loadFile(path.join(__dirname, '../../dist/light-after-effect/browser/index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
