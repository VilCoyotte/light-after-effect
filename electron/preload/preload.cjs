const { contextBridge, ipcRenderer } = require('electron');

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
