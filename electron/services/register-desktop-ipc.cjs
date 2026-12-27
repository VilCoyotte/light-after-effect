const { ipcMain, dialog } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { VideoExportService } = require('./video-export.cjs');

function registerDesktopIpc(window) {
  const videoExport = new VideoExportService();
  ipcMain.handle('project:open', async () => {
    const result = await dialog.showOpenDialog(window, {
      filters: [{ name: 'Projet Light After Effect', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return fs.readFile(result.filePaths[0], 'utf8');
  });

  ipcMain.handle('project:save', async (_event, json, name) => {
    if (typeof json !== 'string' || json.length > 100_000_000)
      throw new Error('Données de projet invalides.');
    const result = await dialog.showSaveDialog(window, {
      defaultPath: `${String(name || 'projet').replace(/[\\/:*?"<>|]/g, '_')}.lae.json`,
      filters: [{ name: 'Projet Light After Effect', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return false;
    await fs.writeFile(result.filePath, json, 'utf8');
    return true;
  });

  ipcMain.handle('export:png', async (_event, frames, fps) => {
    if (
      !Array.isArray(frames) ||
      !frames.every((frame) => typeof frame === 'string' && frame.startsWith('data:image/png;base64,'))
    ) {
      throw new Error('Séquence PNG invalide.');
    }
    const result = await dialog.showOpenDialog(window, {
      title: 'Choisir le dossier parent pour la séquence PNG',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return false;
    const directory = path.join(result.filePaths[0], `light-after-effect-${Date.now()}`);
    await fs.mkdir(directory, { recursive: true });
    for (let index = 0; index < frames.length; index += 1) {
      const imageData = frames[index].slice('data:image/png;base64,'.length);
      await fs.writeFile(
        path.join(directory, `frame-${String(index).padStart(6, '0')}.png`),
        Buffer.from(imageData, 'base64'),
      );
    }
    return { directory, fps, frames: frames.length };
  });

  ipcMain.handle('ffmpeg:check', () => videoExport.checkTools());

  ipcMain.handle('video-export:start', (_event, options) => videoExport.start(window, options));
  ipcMain.handle('video-export:frame', (_event, frame) => videoExport.writeFrame(frame));
  ipcMain.handle('video-export:finish', () => videoExport.finish());
  ipcMain.handle('video-export:cancel', () => videoExport.cancel());
  ipcMain.handle('video-export:open-folder', (_event, filePath) => videoExport.openFolder(filePath));
  window.on('closed', () => void videoExport.cancel());
}

module.exports = { registerDesktopIpc };
