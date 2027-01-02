const { contextBridge, ipcRenderer } = require('electron');

let closeRequestPending = false;
const closeRequestListeners = new Set();
ipcRenderer.on('app:close-requested', () => {
  closeRequestPending = true;
  for (const listener of closeRequestListeners) listener();
});

contextBridge.exposeInMainWorld('lae', {
  getSystemLanguages: () => ipcRenderer.invoke('app:system-languages'),
  onCloseRequest: (listener) => {
    closeRequestListeners.add(listener);
    if (closeRequestPending) {
      closeRequestPending = false;
      listener();
    }
    return () => closeRequestListeners.delete(listener);
  },
  resolveCloseRequest: (allow) => ipcRenderer.invoke('app:close-response', allow),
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
  clipLibraryList: () => ipcRenderer.invoke('clip-library:list'),
  clipLibraryReadClip: (id) => ipcRenderer.invoke('clip-library:read', id),
  clipLibraryWriteClip: (write) => ipcRenderer.invoke('clip-library:write', write),
  clipLibraryMoveClip: (id, folderId) => ipcRenderer.invoke('clip-library:move-clip', id, folderId),
  clipLibraryDeleteClip: (id) => ipcRenderer.invoke('clip-library:delete-clip', id),
  clipLibraryCreateFolder: (folder) => ipcRenderer.invoke('clip-library:create-folder', folder),
  clipLibraryRenameFolder: (id, name) => ipcRenderer.invoke('clip-library:rename-folder', id, name),
  clipLibraryMoveFolder: (id, parentId) => ipcRenderer.invoke('clip-library:move-folder', id, parentId),
  clipLibraryDeleteFolder: (id) => ipcRenderer.invoke('clip-library:delete-folder', id),
  clipLibraryReadThumbnail: (id) => ipcRenderer.invoke('clip-library:read-thumbnail', id),
  clipLibraryWriteThumbnail: (id, dataUrl) => ipcRenderer.invoke('clip-library:write-thumbnail', id, dataUrl),
  clipLibraryChooseRoot: () => ipcRenderer.invoke('clip-library:choose-root'),
  clipLibraryOpenRoot: () => ipcRenderer.invoke('clip-library:open-root'),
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
