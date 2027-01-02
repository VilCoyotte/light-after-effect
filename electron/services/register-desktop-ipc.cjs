const { app, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { VideoExportService } = require('./video-export.cjs');
const { ClipLibraryStore } = require('./clip-library-store.cjs');

function registerDesktopIpc(window, languageApi) {
  let closePending = false;
  let closeAuthorized = false;
  const closeHandler = (event) => {
    if (closeAuthorized) return;
    event.preventDefault();
    if (!closePending) {
      closePending = true;
      window.webContents.send('app:close-requested');
    }
  };
  window.on('close', closeHandler);
  ipcMain.handle('app:close-response', (event, allow) => {
    if (event.sender.id !== window.webContents.id || typeof allow !== 'boolean') return false;
    closePending = false;
    if (allow) {
      closeAuthorized = true;
      window.close();
    }
    return true;
  });
  const projectDestinations = new Map();
  const createDestination = (ownerId, filePath, fileName, fingerprint) => {
    const destinationId = randomUUID();
    projectDestinations.set(destinationId, { ownerId, filePath, fileName, fingerprint });
    return { destinationId, fileName };
  };
  const assertProjectSender = (event) => {
    if (event.sender.id !== window.webContents.id) throw new Error('Untrusted project file request.');
  };
  const fileFingerprint = async (filePath) => {
    try {
      const contents = await fs.readFile(filePath);
      return createHash('sha256').update(contents).digest('hex');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  };
  const fileErrorReason = (error) => {
    if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') return 'permission';
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return 'destination-lost';
    return 'write-failed';
  };
  const atomicWrite = async (filePath, json) => {
    const temporaryPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${randomUUID()}.tmp`,
    );
    let handle;
    try {
      handle = await fs.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(json, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fs.rename(temporaryPath, filePath);
    } finally {
      if (handle) await handle.close().catch(() => undefined);
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  };
  const writeToDestination = async (event, destinationId, json) => {
    if (typeof destinationId !== 'string' || destinationId.length > 64)
      return { status: 'destination-required' };
    const destination = projectDestinations.get(destinationId);
    if (!destination || destination.ownerId !== event.sender.id) return { status: 'destination-required' };
    try {
      const currentFingerprint = await fileFingerprint(destination.filePath);
      if (currentFingerprint !== destination.fingerprint)
        return {
          status: 'error',
          reason: currentFingerprint === null ? 'destination-lost' : 'external-change',
        };
      await atomicWrite(destination.filePath, json);
      destination.fingerprint = createHash('sha256').update(json).digest('hex');
      return { status: 'saved', destinationId, fileName: destination.fileName };
    } catch (error) {
      return { status: 'error', reason: fileErrorReason(error) };
    }
  };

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
  const clipLibrary = new ClipLibraryStore(app, dialog, shell, window);
  const libraryHandle = (channel, action) =>
    ipcMain.handle(channel, async (event, ...args) => {
      assertProjectSender(event);
      return action(...args);
    });
  libraryHandle('clip-library:list', () => clipLibrary.list());
  libraryHandle('clip-library:read', (id) => clipLibrary.readClip(id));
  libraryHandle('clip-library:write', (write) => clipLibrary.writeClip(write));
  libraryHandle('clip-library:move-clip', (id, folderId) => clipLibrary.moveClip(id, folderId));
  libraryHandle('clip-library:delete-clip', (id) => clipLibrary.deleteClip(id));
  libraryHandle('clip-library:create-folder', (folder) => clipLibrary.createFolder(folder));
  libraryHandle('clip-library:rename-folder', (id, name) => clipLibrary.renameFolder(id, name));
  libraryHandle('clip-library:move-folder', (id, parentId) => clipLibrary.moveFolder(id, parentId));
  libraryHandle('clip-library:delete-folder', (id) => clipLibrary.deleteFolder(id));
  libraryHandle('clip-library:read-thumbnail', (id) => clipLibrary.readThumbnail(id));
  libraryHandle('clip-library:write-thumbnail', (id, dataUrl) => clipLibrary.writeThumbnail(id, dataUrl));
  libraryHandle('clip-library:choose-root', () => clipLibrary.chooseRoot());
  libraryHandle('clip-library:open-root', () => clipLibrary.openRoot());
  ipcMain.handle('project:open', async (event) => {
    assertProjectSender(event);
    let result;
    try {
      result = await dialog.showOpenDialog(window, {
        filters: [{ name: languageApi.translate('project.fileType'), extensions: ['json'] }],
        properties: ['openFile'],
      });
    } catch (error) {
      return { status: 'error', reason: fileErrorReason(error) };
    }
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' };
    const filePath = result.filePaths[0];
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > 100_000_000) return { status: 'error', reason: 'write-failed' };
      const contents = await fs.readFile(filePath, 'utf8');
      const destination = createDestination(
        event.sender.id,
        filePath,
        path.basename(filePath),
        createHash('sha256').update(contents).digest('hex'),
      );
      return { status: 'opened', json: contents, ...destination };
    } catch (error) {
      return { status: 'error', reason: fileErrorReason(error) };
    }
  });

  ipcMain.handle('project:save', async (event, destinationId, json) => {
    assertProjectSender(event);
    if (typeof json !== 'string' || json.length > 100_000_000)
      return { status: 'error', reason: 'write-failed' };
    return writeToDestination(event, destinationId, json);
  });

  ipcMain.handle('project:save-as', async (event, json, suggestedFileName) => {
    assertProjectSender(event);
    if (typeof json !== 'string' || json.length > 100_000_000)
      return { status: 'error', reason: 'write-failed' };
    const safeName = path
      .basename(typeof suggestedFileName === 'string' ? suggestedFileName : 'project.json')
      .replace(/[\\/:*?"<>|\0]/g, '_');
    let result;
    try {
      result = await dialog.showSaveDialog(window, {
        defaultPath: safeName.toLocaleLowerCase().endsWith('.json') ? safeName : `${safeName}.json`,
        filters: [{ name: languageApi.translate('project.fileType'), extensions: ['json'] }],
      });
    } catch (error) {
      return { status: 'error', reason: fileErrorReason(error) };
    }
    if (result.canceled || !result.filePath) return { status: 'cancelled' };
    try {
      const fileName = path.basename(result.filePath);
      const existingFingerprint = await fileFingerprint(result.filePath);
      const destination = createDestination(event.sender.id, result.filePath, fileName, existingFingerprint);
      const saved = await writeToDestination(event, destination.destinationId, json);
      if (saved.status !== 'saved') projectDestinations.delete(destination.destinationId);
      return saved;
    } catch (error) {
      return { status: 'error', reason: fileErrorReason(error) };
    }
  });

  ipcMain.handle('clip:open', async (event) => {
    assertProjectSender(event);
    let result;
    try {
      result = await dialog.showOpenDialog(window, {
        filters: [{ name: 'Light After Effect animated clip', extensions: ['laeclip'] }],
        properties: ['openFile'],
      });
    } catch (error) {
      return {
        status: 'error',
        reason: fileErrorReason(error) === 'permission' ? 'permission' : 'write-failed',
      };
    }
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' };
    try {
      const filePath = result.filePaths[0];
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > 50_000_000) return { status: 'error', reason: 'write-failed' };
      return {
        status: 'opened',
        json: await fs.readFile(filePath, 'utf8'),
        fileName: path.basename(filePath),
      };
    } catch (error) {
      return {
        status: 'error',
        reason: fileErrorReason(error) === 'permission' ? 'permission' : 'write-failed',
      };
    }
  });

  ipcMain.handle('clip:save-as', async (event, json, suggestedFileName) => {
    assertProjectSender(event);
    if (typeof json !== 'string' || json.length > 50_000_000)
      return { status: 'error', reason: 'write-failed' };
    const safeName = path
      .basename(typeof suggestedFileName === 'string' ? suggestedFileName : 'animated-clip.laeclip')
      .replace(/[\\/:*?"<>|\0]/g, '_');
    const defaultPath = safeName.toLocaleLowerCase().endsWith('.laeclip') ? safeName : `${safeName}.laeclip`;
    let result;
    try {
      result = await dialog.showSaveDialog(window, {
        defaultPath,
        filters: [{ name: 'Light After Effect animated clip', extensions: ['laeclip'] }],
      });
    } catch (error) {
      return {
        status: 'error',
        reason: fileErrorReason(error) === 'permission' ? 'permission' : 'write-failed',
      };
    }
    if (result.canceled || !result.filePath) return { status: 'cancelled' };
    try {
      await atomicWrite(result.filePath, json);
      return { status: 'saved', fileName: path.basename(result.filePath) };
    } catch (error) {
      return {
        status: 'error',
        reason: fileErrorReason(error) === 'permission' ? 'permission' : 'write-failed',
      };
    }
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
  window.on('closed', () => {
    window.removeListener('close', closeHandler);
    ipcMain.removeHandler('app:close-response');
    projectDestinations.clear();
    void videoExport.cancel();
  });
}

module.exports = { registerDesktopIpc };
