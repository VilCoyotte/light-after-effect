const { app, BrowserWindow, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { registerDesktopIpc } = require('../services/register-desktop-ipc.cjs');
let currentLanguage = 'en';
let languagePreference = 'auto';

function languageStrings(language) {
  const candidates = [
    path.join(app.getAppPath(), 'dist/light-after-effect/browser/assets/i18n', `${language}.json`),
    path.join(app.getAppPath(), 'src/assets/i18n', `${language}.json`),
    path.join(__dirname, '../../src/assets/i18n', `${language}.json`),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf8'));
    } catch {
      // Continue to the next local development or packaged asset location.
    }
  }
  return JSON.parse(fs.readFileSync(path.join(__dirname, '../../src/assets/i18n/en.json'), 'utf8'));
}

function textFor(language, key, params = {}) {
  const value = key.split('.').reduce((current, part) => current?.[part], languageStrings(language));
  if (typeof value !== 'string') return key;
  return value.replace(/{{\s*([\w.]+)\s*}}/g, (match, name) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

function updateApplicationMenu(window) {
  const menu = Menu.buildFromTemplate([
    {
      label: textFor(currentLanguage, 'menu.file'),
      submenu: [
        {
          label: textFor(currentLanguage, 'project.new'),
          accelerator: 'CmdOrCtrl+N',
          click: () => window.webContents.send('menu:action', 'new'),
        },
        {
          label: textFor(currentLanguage, 'project.open'),
          accelerator: 'CmdOrCtrl+O',
          click: () => window.webContents.send('menu:action', 'open'),
        },
        {
          label: textFor(currentLanguage, 'project.save'),
          accelerator: 'CmdOrCtrl+S',
          click: () => window.webContents.send('menu:action', 'save'),
        },
        {
          label: textFor(currentLanguage, 'project.saveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => window.webContents.send('menu:action', 'saveAs'),
        },
        { type: 'separator' },
        { label: textFor(currentLanguage, 'menu.quit'), role: 'quit' },
      ],
    },
    {
      label: textFor(currentLanguage, 'menu.edit'),
      submenu: [
        {
          label: textFor(currentLanguage, 'tools.undo'),
          accelerator: 'CmdOrCtrl+Z',
          click: () => window.webContents.send('menu:action', 'undo'),
        },
        {
          label: textFor(currentLanguage, 'tools.redo'),
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: () => window.webContents.send('menu:action', 'redo'),
        },
      ],
    },
    {
      label: textFor(currentLanguage, 'menu.view'),
      submenu: [
        {
          label: textFor(currentLanguage, 'tools.fit'),
          click: () => window.webContents.send('menu:action', 'fit'),
        },
        {
          label: textFor(currentLanguage, 'tools.show100'),
          click: () => window.webContents.send('menu:action', 'resetZoom'),
        },
      ],
    },
    {
      label: textFor(currentLanguage, 'menu.help'),
      submenu: [
        {
          label: textFor(currentLanguage, 'tutorial.menu.start'),
          click: () => window.webContents.send('menu:action', 'tutorial'),
        },
        {
          label: textFor(currentLanguage, 'tutorial.menu.demo'),
          click: () => window.webContents.send('menu:action', 'demo'),
        },
        {
          label: textFor(currentLanguage, 'performance.open'),
          click: () => window.webContents.send('menu:action', 'performanceDiagnostics'),
        },
      ],
    },
    {
      label: textFor(currentLanguage, 'menu.language'),
      submenu: [
        {
          label: textFor(currentLanguage, 'menu.auto'),
          type: 'radio',
          checked: languagePreference === 'auto',
          click: () => window.webContents.send('menu:language', 'auto'),
        },
        {
          label: 'Français',
          type: 'radio',
          checked: languagePreference === 'fr',
          click: () => window.webContents.send('menu:language', 'fr'),
        },
        {
          label: 'English',
          type: 'radio',
          checked: languagePreference === 'en',
          click: () => window.webContents.send('menu:language', 'en'),
        },
        {
          label: 'Español',
          type: 'radio',
          checked: languagePreference === 'es',
          click: () => window.webContents.send('menu:language', 'es'),
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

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
  registerDesktopIpc(window, {
    getSystemLanguages: () => app.getPreferredSystemLanguages(),
    translate: (key, params) => textFor(currentLanguage, key, params),
    getLanguagePreference: () => languagePreference,
    setLanguagePreference: (preference) => {
      languagePreference = preference;
      currentLanguage =
        preference === 'auto' ? normalizeSystemLanguage(app.getPreferredSystemLanguages()) : preference;
      updateApplicationMenu(window);
    },
  });
  currentLanguage = normalizeSystemLanguage(app.getPreferredSystemLanguages());
  updateApplicationMenu(window);
  void window.loadFile(path.join(__dirname, '../../dist/light-after-effect/browser/index.html'));
}

function normalizeSystemLanguage(languages) {
  for (const language of languages) {
    const code = String(language).replaceAll('_', '-').split('-')[0].toLowerCase();
    if (code === 'fr' || code === 'en' || code === 'es') return code;
  }
  return 'en';
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
