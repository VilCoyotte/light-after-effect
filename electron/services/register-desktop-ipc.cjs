const { app, ipcMain, dialog } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { VideoExportService } = require('./video-export.cjs');

function registerDesktopIpc(window, languageApi) {
  ipcMain.handle('app:system-languages', () => languageApi.getSystemLanguages());
  ipcMain.handle('app:set-language-preference', (_event, preference) => {
    if (!['auto', 'en', 'fr', 'es'].includes(preference)) return false;
    languageApi.setLanguagePreference(preference);
    return true;
  });
  ipcMain.handle('app:performance-info', async () => {
    try {
      const [featureStatus, basicInfo] = await Promise.all([
        app.getGPUFeatureStatus(),
        app.getGPUInfo('basic'),
      ]);
      const safeInfo = basicInfo && typeof basicInfo === 'object' ? basicInfo : {};
      const devices = Array.isArray(safeInfo.gpuDevice)
        ? safeInfo.gpuDevice.map((device) => ({
            vendorId: typeof device.vendorId === 'number' ? device.vendorId : undefined,
            deviceId: typeof device.deviceId === 'number' ? device.deviceId : undefined,
            vendorString: typeof device.vendorString === 'string' ? device.vendorString : undefined,
            deviceString: typeof device.deviceString === 'string' ? device.deviceString : undefined,
            driverVersion: typeof device.driverVersion === 'string' ? device.driverVersion : undefined,
          }))
        : [];
      return { electronVersion: process.versions.electron, featureStatus, devices };
    } catch {
      return { electronVersion: process.versions.electron, unavailable: true };
    }
  });
  const videoExport = new VideoExportService();
  ipcMain.handle('project:open', async () => {
    const result = await dialog.showOpenDialog(window, {
      filters: [{ name: languageApi.translate('project.fileType'), extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return fs.readFile(result.filePaths[0], 'utf8');
  });

  ipcMain.handle('project:save', async (_event, json, name) => {
    if (typeof json !== 'string' || json.length > 100_000_000)
      throw new Error(languageApi.translate('errors.invalidProjectData'));
    const result = await dialog.showSaveDialog(window, {
      defaultPath: `${String(name || 'projet').replace(/[\\/:*?"<>|]/g, '_')}.lae.json`,
      filters: [{ name: languageApi.translate('project.fileType'), extensions: ['json'] }],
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
      throw new Error(languageApi.translate('export.sequenceInvalid'));
    }
    const result = await dialog.showOpenDialog(window, {
      title: languageApi.translate('export.choosePngFolder'),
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

  const videoExportError = (error) => {
    console.error('Desktop video export failed.', error);
    throw new Error(languageApi.translate('errors.exportFailed'));
  };
  ipcMain.handle('video-export:start', async (_event, options) => {
    try {
      return await videoExport.start(window, options, languageApi.translate);
    } catch (error) {
      videoExportError(error);
    }
  });
  ipcMain.handle('video-export:frame', async (_event, frame) => {
    try {
      return await videoExport.writeFrame(frame);
    } catch (error) {
      videoExportError(error);
    }
  });
  ipcMain.handle('video-export:finish', async () => {
    try {
      return await videoExport.finish();
    } catch (error) {
      videoExportError(error);
    }
  });
  ipcMain.handle('video-export:cancel', () => videoExport.cancel());
  ipcMain.handle('video-export:open-folder', (_event, filePath) => {
    try {
      return videoExport.openFolder(filePath);
    } catch (error) {
      videoExportError(error);
    }
  });
  window.on('closed', () => void videoExport.cancel());
}

module.exports = { registerDesktopIpc };
