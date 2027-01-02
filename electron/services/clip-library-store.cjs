const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const idPattern = /^[a-f0-9-]{36}$/i;
const safeId = (id) => {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Invalid library identifier.');
  return id;
};

class ClipLibraryStore {
  constructor(app, dialog, shell, window) {
    this.app = app;
    this.dialog = dialog;
    this.shell = shell;
    this.window = window;
    this.root = path.join(app.getPath('userData'), 'clip-library');
    this.configPath = path.join(app.getPath('userData'), 'clip-library-location.json');
    this.manifestPath = () => path.join(this.root, 'library.json');
  }

  async initialize() {
    try {
      const config = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      if (typeof config.root === 'string' && path.isAbsolute(config.root)) this.root = config.root;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await fs.mkdir(this.root, { recursive: true });
  }

  async manifest() {
    await this.initialize();
    try {
      const value = JSON.parse(await fs.readFile(this.manifestPath(), 'utf8'));
      if (!Array.isArray(value.folders) || !Array.isArray(value.clips))
        throw new Error('Invalid library manifest.');
      return value;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      return { folders: [], clips: [] };
    }
  }

  async save(value) {
    const file = this.manifestPath();
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async list() {
    return { ...(await this.manifest()), storageLabel: this.root };
  }
  contentPath(id) {
    return path.join(this.root, 'clips', `${safeId(id)}.laeclip`);
  }
  thumbnailPath(id) {
    return path.join(this.root, 'thumbnails', `${safeId(id)}.png`);
  }

  async readClip(id) {
    const manifest = await this.manifest();
    if (!manifest.clips.some((clip) => clip.id === safeId(id))) throw new Error('Clip missing.');
    return fs.readFile(this.contentPath(id), 'utf8');
  }

  async writeClip(write) {
    safeId(write?.id);
    if (
      typeof write.name !== 'string' ||
      !write.name.trim() ||
      write.name.length > 200 ||
      [...write.name].some((character) => character.charCodeAt(0) < 32) ||
      typeof write.duration !== 'number' ||
      !Number.isFinite(write.duration) ||
      write.duration <= 0 ||
      typeof write.json !== 'string' ||
      write.json.length > 50_000_000 ||
      (write.expectedUpdatedAt !== undefined && (!Number.isFinite(write.expectedUpdatedAt) || write.expectedUpdatedAt < 0)) ||
      (write.invalidateThumbnail !== undefined && typeof write.invalidateThumbnail !== 'boolean')
    )
      throw new Error('Invalid clip.');
    const parsed = JSON.parse(write.json);
    if (
      parsed?.format !== 'laeclip' ||
      parsed?.version !== 1 ||
      !parsed.clip ||
      parsed.clip.duration !== write.duration ||
      !Array.isArray(parsed.clip.objects) ||
      !Array.isArray(parsed.clip.actions)
    )
      throw new Error('Invalid clip format.');
    const manifest = await this.manifest();
    const existing = manifest.clips.find((clip) => clip.id === write.id);
    if (write.expectedUpdatedAt !== undefined) {
      if (!existing) throw new Error('clip.missing');
      if (existing.updatedAt !== write.expectedUpdatedAt) throw new Error('clip.conflict');
    }
    if (write.folderId && !manifest.folders.some((folder) => folder.id === safeId(write.folderId)))
      throw new Error('Folder missing.');
    const entry = {
      id: write.id,
      name: write.name,
      folderId: write.folderId,
      duration: write.duration,
      updatedAt: Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1),
    };
    await fs.mkdir(path.dirname(this.contentPath(write.id)), { recursive: true });
    const target = this.contentPath(write.id);
    const temporary = `${target}.${randomUUID()}.tmp`;
    const backup = `${target}.${randomUUID()}.bak`;
    let backedUp = false;
    let installed = false;
    let committed = false;
    await fs.writeFile(temporary, write.json, { flag: 'wx', mode: 0o600 });
    try {
      try {
        await fs.rename(target, backup);
        backedUp = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      try {
        await fs.rename(temporary, target);
        installed = true;
        manifest.clips = [...manifest.clips.filter((clip) => clip.id !== write.id), entry];
        await this.save(manifest);
        committed = true;
      } catch (error) {
        if (installed) await fs.rm(target, { force: true });
        if (backedUp) {
          await fs.rename(backup, target);
          backedUp = false;
        }
        throw error;
      }
      if (write.invalidateThumbnail) await fs.rm(this.thumbnailPath(write.id), { force: true }).catch(() => undefined);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      if (backedUp && committed) await fs.rm(backup, { force: true }).catch(() => undefined);
    }
    return entry;
  }

  async createFolder(folder) {
    safeId(folder?.id);
    if (typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 200)
      throw new Error('Invalid folder.');
    const manifest = await this.manifest();
    if (folder.parentId && !manifest.folders.some((item) => item.id === safeId(folder.parentId)))
      throw new Error('Folder missing.');
    manifest.folders.push(folder);
    await this.save(manifest);
  }

  async updateFolder(id, changes) {
    const manifest = await this.manifest();
    const index = manifest.folders.findIndex((folder) => folder.id === safeId(id));
    if (index < 0) throw new Error('Folder missing.');
    manifest.folders[index] = { ...manifest.folders[index], ...changes, updatedAt: Date.now() };
    await this.save(manifest);
  }

  async renameFolder(id, name) {
    return this.updateFolder(id, { name });
  }

  async moveFolder(id, parentId) {
    const manifest = await this.manifest();
    const folder = manifest.folders.find((item) => item.id === safeId(id));
    if (!folder) throw new Error('Folder missing.');
    if (parentId && !manifest.folders.some((item) => item.id === safeId(parentId)))
      throw new Error('Folder missing.');
    if (parentId === id) throw new Error('Folder cycle.');
    const ancestors = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const child of manifest.folders)
        if (ancestors.has(child.parentId) && !ancestors.has(child.id)) {
          ancestors.add(child.id);
          changed = true;
        }
    }
    if (ancestors.has(parentId)) throw new Error('Folder cycle.');
    folder.parentId = parentId;
    await this.save(manifest);
  }

  async deleteFolder(id) {
    const manifest = await this.manifest();
    const removed = new Set([safeId(id)]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of manifest.folders)
        if (removed.has(folder.parentId) && !removed.has(folder.id)) {
          removed.add(folder.id);
          changed = true;
        }
    }
    const clips = manifest.clips.filter((clip) => removed.has(clip.folderId));
    manifest.folders = manifest.folders.filter((folder) => !removed.has(folder.id));
    manifest.clips = manifest.clips.filter((clip) => !removed.has(clip.folderId));
    await this.save(manifest);
    await Promise.all(
      clips.flatMap((clip) => [
        fs.rm(this.contentPath(clip.id), { force: true }),
        fs.rm(this.thumbnailPath(clip.id), { force: true }),
      ]),
    );
  }

  async moveClip(id, folderId) {
    const manifest = await this.manifest();
    const clip = manifest.clips.find((item) => item.id === safeId(id));
    if (!clip) throw new Error('Clip missing.');
    if (folderId && !manifest.folders.some((folder) => folder.id === safeId(folderId)))
      throw new Error('Folder missing.');
    clip.folderId = folderId;
    clip.updatedAt = Math.max(Date.now(), clip.updatedAt + 1);
    await this.save(manifest);
  }

  async deleteClip(id) {
    const manifest = await this.manifest();
    manifest.clips = manifest.clips.filter((clip) => clip.id !== safeId(id));
    await this.save(manifest);
    await Promise.all([
      fs.rm(this.contentPath(id), { force: true }),
      fs.rm(this.thumbnailPath(id), { force: true }),
    ]);
  }

  async readThumbnail(id) {
    try {
      return `data:image/png;base64,${(await fs.readFile(this.thumbnailPath(id))).toString('base64')}`;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeThumbnail(id, dataUrl) {
    safeId(id);
    if (
      typeof dataUrl !== 'string' ||
      !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl) ||
      dataUrl.length > 1_000_000
    )
      throw new Error('Invalid thumbnail.');
    await fs.mkdir(path.dirname(this.thumbnailPath(id)), { recursive: true });
    const file = this.thumbnailPath(id);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, Buffer.from(dataUrl.slice(22), 'base64'), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async chooseRoot() {
    const result = await this.dialog.showOpenDialog(this.window, {
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    this.root = path.resolve(result.filePaths[0]);
    await fs.writeFile(this.configPath, JSON.stringify({ root: this.root }), { mode: 0o600 });
    await fs.mkdir(this.root, { recursive: true });
    return this.root;
  }

  async openRoot() {
    await this.initialize();
    await this.shell.openPath(this.root);
  }
}

module.exports = { ClipLibraryStore };
