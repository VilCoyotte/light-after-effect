const { app, BrowserWindow } = require('electron');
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
    },
  });
  currentLanguage = normalizeSystemLanguage(app.getPreferredSystemLanguages());
  window.setMenu(null);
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
