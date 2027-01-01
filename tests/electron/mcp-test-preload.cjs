const { contextBridge, ipcRenderer } = require('electron');

const tokenArgument = process.argv.find((argument) => argument.startsWith('--lae-test-token='));
const bridgeArgument = process.argv.find((argument) => argument.startsWith('--lae-test-bridge-port='));
const token = tokenArgument?.slice('--lae-test-token='.length) ?? '';
const bridgePort = bridgeArgument?.slice('--lae-test-bridge-port='.length) ?? '';
window.localStorage.setItem('lae.mcp.token', token);
window.localStorage.setItem('lae.mcp.enabled', 'true');
window.localStorage.setItem('lae.mcp.mode', 'read-write');
window.localStorage.setItem('lae.startupScreen.enabled', 'false');
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const inputUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  if (typeof inputUrl !== 'string' || !inputUrl.startsWith('http://127.0.0.1:18765')) {
    return nativeFetch(input, init);
  }
  const updatedUrl = inputUrl.replace('http://127.0.0.1:18765', `http://127.0.0.1:${bridgePort}`);
  return nativeFetch(input instanceof Request ? new Request(updatedUrl, input) : updatedUrl, init);
};

contextBridge.exposeInMainWorld('lae', {
  getSystemLanguages: () => ipcRenderer.invoke('app:system-languages'),
  getPerformanceInfo: () => ipcRenderer.invoke('app:performance-info'),
  setLanguagePreference: (preference) => ipcRenderer.invoke('app:set-language-preference', preference),
  onMenuAction: (listener) => {
    const handler = (_event, action) => listener(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  },
  onMenuLanguage: (listener) => {
    const handler = (_event, preference) => listener(preference);
    ipcRenderer.on('menu:language', handler);
    return () => ipcRenderer.removeListener('menu:language', handler);
  },
  openProject: () => ipcRenderer.invoke('project:open'),
  openAnimatedClip: () => ipcRenderer.invoke('clip:open'),
  saveAnimatedClipAs: (json, suggestedFileName) =>
    ipcRenderer.invoke('clip:save-as', json, suggestedFileName),
  saveProject: (destinationId, json) => ipcRenderer.invoke('project:save', destinationId, json),
  saveProjectAs: (json, suggestedFileName) => ipcRenderer.invoke('project:save-as', json, suggestedFileName),
  exportPng: (frames, fps) => ipcRenderer.invoke('export:png', frames, fps),
  checkFfmpeg: () => ipcRenderer.invoke('ffmpeg:check'),
  startVideoExport: (options) => ipcRenderer.invoke('video-export:start', options),
  writeVideoFrame: (frame) => ipcRenderer.invoke('video-export:frame', frame),
  finishVideoExport: () => ipcRenderer.invoke('video-export:finish'),
  cancelVideoExport: () => ipcRenderer.invoke('video-export:cancel'),
  openExportFolder: (filePath) => ipcRenderer.invoke('video-export:open-folder', filePath),
  onVideoExportProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('video-export:progress', handler);
    return () => ipcRenderer.removeListener('video-export:progress', handler);
  },
});
