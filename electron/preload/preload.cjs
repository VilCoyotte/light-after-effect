const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lae', {
  openProject: () => ipcRenderer.invoke('project:open'),
  saveProject: (json, name) => ipcRenderer.invoke('project:save', json, name),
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
