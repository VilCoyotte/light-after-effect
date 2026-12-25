const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lae', {
  openProject: () => ipcRenderer.invoke('project:open'),
  saveProject: (json, name) => ipcRenderer.invoke('project:save', json, name),
  exportPng: (frames, fps) => ipcRenderer.invoke('export:png', frames, fps),
  checkFfmpeg: () => ipcRenderer.invoke('ffmpeg:check'),
});
