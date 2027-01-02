import { Injectable, signal } from '@angular/core';
import type { AnimatedClipContent } from '../models/project.model';
import type {
  ClipLibraryEntry,
  ClipLibraryFolder,
  ClipLibrarySnapshot,
  ClipLibraryWrite,
} from '../models/clip-library';
import { parseAnimatedClipFile, serializeAnimatedClipFile } from '../models/animated-clip';

const DATABASE_NAME = 'light-after-effect-clip-library';
const DATABASE_VERSION = 1;

type ClipStoreRecord = ClipLibraryEntry;

@Injectable({ providedIn: 'root' })
export class ClipLibraryService {
  private readonly mutableSnapshot = signal<ClipLibrarySnapshot>({ folders: [], clips: [] });
  private readonly mutableThumbnails = signal<Record<string, string | null>>({});
  private readonly mutableThumbnailStates = signal<Record<string, 'generating' | 'ready' | 'error'>>({});
  readonly snapshot = this.mutableSnapshot.asReadonly();
  readonly thumbnails = this.mutableThumbnails.asReadonly();
  readonly thumbnailStates = this.mutableThumbnailStates.asReadonly();
  private databasePromise?: Promise<IDBDatabase>;

  async refresh(): Promise<ClipLibrarySnapshot> {
    const snapshot = window.lae ? await window.lae.clipLibraryList() : await this.readBrowserSnapshot();
    this.mutableSnapshot.set(snapshot);
    return snapshot;
  }

  async readClip(id: string): Promise<AnimatedClipContent> {
    const json = window.lae ? await window.lae.clipLibraryReadClip(id) : await this.readBrowserClip(id);
    return parseAnimatedClipFile(JSON.parse(json) as unknown).clip;
  }

  async addClip(
    content: AnimatedClipContent,
    name: string,
    folderId: string | null,
  ): Promise<ClipLibraryEntry> {
    await this.refresh();
    const cleanName = this.validateName(name);
    this.assertFolderExists(folderId);
    this.assertClipNameAvailable(cleanName, folderId);
    const namedContent = { ...structuredClone(content), name: cleanName };
    const write: ClipLibraryWrite = {
      id: crypto.randomUUID(),
      name: cleanName,
      folderId,
      duration: namedContent.duration,
      json: serializeAnimatedClipFile(namedContent),
    };
    const result = window.lae
      ? await window.lae.clipLibraryWriteClip(write)
      : await this.writeBrowserClip(write);
    await this.refresh();
    return result;
  }

  async addClipFile(json: string, name: string, folderId: string | null): Promise<ClipLibraryEntry> {
    const clip = parseAnimatedClipFile(JSON.parse(json) as unknown).clip;
    return this.addClip(clip, name || clip.name, folderId);
  }

  async renameClip(id: string, name: string): Promise<void> {
    const entry = this.requireClip(id);
    const cleanName = this.validateName(name);
    this.assertClipNameAvailable(cleanName, entry.folderId, id);
    const content = await this.readClip(id);
    const write: ClipLibraryWrite = {
      id,
      name: cleanName,
      folderId: entry.folderId,
      duration: content.duration,
      json: serializeAnimatedClipFile({ ...content, name: cleanName }),
    };
    if (window.lae) await window.lae.clipLibraryWriteClip(write);
    else await this.writeBrowserClip(write);
    await this.refresh();
  }

  async updateClipContent(
    id: string,
    content: AnimatedClipContent,
    expectedUpdatedAt: number,
  ): Promise<ClipLibraryEntry> {
    await this.refresh();
    const entry = this.requireClip(id);
    if (entry.updatedAt !== expectedUpdatedAt) throw new Error('clip.conflict');
    const namedContent = { ...structuredClone(content), name: entry.name };
    const write: ClipLibraryWrite = {
      id,
      name: entry.name,
      folderId: entry.folderId,
      duration: namedContent.duration,
      json: serializeAnimatedClipFile(namedContent),
      expectedUpdatedAt,
      invalidateThumbnail: true,
    };
    const updated = window.lae
      ? await window.lae.clipLibraryWriteClip(write)
      : await this.updateBrowserClipContent(write);
    await this.refresh();
    this.mutableThumbnails.update((items) => {
      const next = { ...items };
      delete next[id];
      return next;
    });
    this.mutableThumbnailStates.update((items) => {
      const next = { ...items };
      delete next[id];
      return next;
    });
    return updated;
  }

  suggestAvailableName(baseName: string, folderId: string | null): string {
    const names = new Set(
      this.mutableSnapshot().clips
        .filter((clip) => clip.folderId === folderId)
        .map((clip) => clip.name.toLocaleLowerCase()),
    );
    let name = baseName;
    let index = 2;
    while (names.has(name.toLocaleLowerCase())) name = `${baseName} ${index++}`;
    return name;
  }

  async moveClip(id: string, folderId: string | null): Promise<void> {
    this.requireClip(id);
    this.assertFolderExists(folderId);
    const entry = this.requireClip(id);
    this.assertClipNameAvailable(entry.name, folderId, id);
    if (window.lae) await window.lae.clipLibraryMoveClip(id, folderId);
    else await this.updateBrowserClip(id, { folderId, updatedAt: Math.max(Date.now(), entry.updatedAt + 1) });
    await this.refresh();
  }

  async duplicateClip(id: string, copySuffix: string): Promise<ClipLibraryEntry> {
    const source = this.requireClip(id);
    const content = await this.readClip(id);
    const siblings = this.mutableSnapshot().clips.filter((clip) => clip.folderId === source.folderId);
    const names = new Set(siblings.map((clip) => clip.name.toLocaleLowerCase()));
    const baseName = `${source.name} ${copySuffix}`;
    let name = baseName;
    let index = 2;
    while (names.has(name.toLocaleLowerCase())) name = `${baseName} ${index++}`;
    const duplicate = await this.addClip(content, name, source.folderId);
    const thumbnail = await this.readThumbnail(id);
    if (thumbnail) await this.writeThumbnail(duplicate.id, thumbnail);
    return duplicate;
  }

  async deleteClip(id: string): Promise<void> {
    this.requireClip(id);
    if (window.lae) await window.lae.clipLibraryDeleteClip(id);
    else await this.deleteBrowserClip(id);
    await this.refresh();
    this.mutableThumbnails.update((items) => {
      const next = { ...items };
      delete next[id];
      return next;
    });
    this.mutableThumbnailStates.update((items) => {
      const next = { ...items };
      delete next[id];
      return next;
    });
  }

  async createFolder(name: string, parentId: string | null): Promise<ClipLibraryFolder> {
    const cleanName = this.validateName(name);
    this.assertFolderExists(parentId);
    this.assertFolderNameAvailable(cleanName, parentId);
    const folder: ClipLibraryFolder = {
      id: crypto.randomUUID(),
      name: cleanName,
      parentId,
      updatedAt: Date.now(),
    };
    if (window.lae) await window.lae.clipLibraryCreateFolder(folder);
    else await this.writeBrowserFolder(folder);
    await this.refresh();
    return folder;
  }

  async renameFolder(id: string, name: string): Promise<void> {
    const folder = this.requireFolder(id);
    const cleanName = this.validateName(name);
    this.assertFolderNameAvailable(cleanName, folder.parentId, id);
    if (window.lae) await window.lae.clipLibraryRenameFolder(id, cleanName);
    else await this.updateBrowserFolder(id, { name: cleanName, updatedAt: Date.now() });
    await this.refresh();
  }

  async moveFolder(id: string, parentId: string | null): Promise<void> {
    const folder = this.requireFolder(id);
    this.assertFolderExists(parentId);
    if (id === parentId || this.isDescendant(parentId, id)) throw new Error('folder.cycle');
    this.assertFolderNameAvailable(folder.name, parentId, id);
    if (window.lae) await window.lae.clipLibraryMoveFolder(id, parentId);
    else await this.updateBrowserFolder(id, { parentId, updatedAt: Date.now() });
    await this.refresh();
  }

  async deleteFolder(id: string): Promise<{ folders: number; clips: number }> {
    this.requireFolder(id);
    const descendants = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of this.mutableSnapshot().folders) {
        if (folder.parentId && descendants.has(folder.parentId) && !descendants.has(folder.id)) {
          descendants.add(folder.id);
          changed = true;
        }
      }
    }
    const clipIds = this.mutableSnapshot().clips.filter(
      (clip) => clip.folderId && descendants.has(clip.folderId),
    );
    if (window.lae) await window.lae.clipLibraryDeleteFolder(id);
    else
      await this.deleteBrowserFolderTree(
        descendants,
        clipIds.map((clip) => clip.id),
      );
    await this.refresh();
    for (const clip of clipIds) {
      this.mutableThumbnails.update((items) => {
        const next = { ...items };
        delete next[clip.id];
        return next;
      });
      this.mutableThumbnailStates.update((items) => {
        const next = { ...items };
        delete next[clip.id];
        return next;
      });
    }
    return { folders: descendants.size, clips: clipIds.length };
  }

  async readThumbnail(id: string): Promise<string | null> {
    if (!this.mutableSnapshot().clips.some((clip) => clip.id === id)) return null;
    const cached = this.mutableThumbnails();
    if (Object.hasOwn(cached, id)) return cached[id];
    const thumbnail = window.lae
      ? await window.lae.clipLibraryReadThumbnail(id)
      : await this.readBrowserThumbnail(id);
    this.mutableThumbnails.update((items) => ({ ...items, [id]: thumbnail }));
    if (thumbnail) this.setThumbnailState(id, 'ready');
    return thumbnail;
  }

  async writeThumbnail(id: string, dataUrl: string): Promise<void> {
    if (!this.mutableSnapshot().clips.some((clip) => clip.id === id)) return;
    if (!dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 1_000_000)
      throw new Error('thumbnail.invalid');
    if (window.lae) await window.lae.clipLibraryWriteThumbnail(id, dataUrl);
    else await this.writeBrowserThumbnail(id, dataUrl);
    this.mutableThumbnails.update((items) => ({ ...items, [id]: dataUrl }));
    this.setThumbnailState(id, 'ready');
  }

  setThumbnailState(id: string, state: 'generating' | 'ready' | 'error'): void {
    this.mutableThumbnailStates.update((items) => ({ ...items, [id]: state }));
  }

  async chooseStorageFolder(): Promise<string | null> {
    if (!window.lae) return null;
    const label = await window.lae.clipLibraryChooseRoot();
    await this.refresh();
    return label;
  }

  async openStorageFolder(): Promise<void> {
    if (!window.lae) return;
    await window.lae.clipLibraryOpenRoot();
  }

  folderPath(folderId: string | null): string {
    if (!folderId) return '';
    const path: string[] = [];
    const visited = new Set<string>();
    let current = this.mutableSnapshot().folders.find((folder) => folder.id === folderId);
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      path.unshift(current.name);
      current = current.parentId
        ? this.mutableSnapshot().folders.find((folder) => folder.id === current?.parentId)
        : undefined;
    }
    return path.join(' / ');
  }

  private validateName(name: string): string {
    const cleanName = name.trim();
    if (
      !cleanName ||
      cleanName.length > 200 ||
      [...cleanName].some((character) => character.charCodeAt(0) < 32)
    )
      throw new Error('name.invalid');
    return cleanName;
  }

  private assertFolderExists(id: string | null): void {
    if (id && !this.mutableSnapshot().folders.some((folder) => folder.id === id))
      throw new Error('folder.missing');
  }

  private assertFolderNameAvailable(name: string, parentId: string | null, excludedId?: string): void {
    const folded = name.toLocaleLowerCase();
    if (
      this.mutableSnapshot().folders.some(
        (folder) =>
          folder.id !== excludedId &&
          folder.parentId === parentId &&
          folder.name.toLocaleLowerCase() === folded,
      )
    )
      throw new Error('folder.duplicate');
  }

  private assertClipNameAvailable(name: string, folderId: string | null, excludedId?: string): void {
    const folded = name.toLocaleLowerCase();
    if (
      this.mutableSnapshot().clips.some(
        (clip) =>
          clip.id !== excludedId && clip.folderId === folderId && clip.name.toLocaleLowerCase() === folded,
      )
    )
      throw new Error('clip.duplicate');
  }

  private requireFolder(id: string): ClipLibraryFolder {
    const folder = this.mutableSnapshot().folders.find((item) => item.id === id);
    if (!folder) throw new Error('folder.missing');
    return folder;
  }

  private requireClip(id: string): ClipLibraryEntry {
    const clip = this.mutableSnapshot().clips.find((item) => item.id === id);
    if (!clip) throw new Error('clip.missing');
    return clip;
  }

  private isDescendant(folderId: string | null, ancestorId: string): boolean {
    let current = folderId;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      if (current === ancestorId) return true;
      visited.add(current);
      current = this.mutableSnapshot().folders.find((folder) => folder.id === current)?.parentId ?? null;
    }
    return false;
  }

  private async database(): Promise<IDBDatabase> {
    this.databasePromise ??= new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error('storage.unavailable'));
        return;
      }
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        for (const store of ['folders', 'clips', 'contents', 'thumbnails']) {
          if (!database.objectStoreNames.contains(store))
            database.createObjectStore(store, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('storage.unavailable'));
      request.onblocked = () => reject(new Error('storage.unavailable'));
    });
    return this.databasePromise;
  }

  private async readBrowserSnapshot(): Promise<ClipLibrarySnapshot> {
    const database = await this.database();
    const transaction = database.transaction(['folders', 'clips'], 'readonly');
    const [folders, clips] = await Promise.all([
      this.readAll<ClipLibraryFolder>(transaction.objectStore('folders')),
      this.readAll<ClipStoreRecord>(transaction.objectStore('clips')),
    ]);
    return { folders, clips, storageLabel: 'Browser profile' };
  }

  private async readBrowserClip(id: string): Promise<string> {
    const database = await this.database();
    const transaction = database.transaction('contents', 'readonly');
    const record = await this.readOne<{ id: string; json: string }>(transaction.objectStore('contents'), id);
    if (!record) throw new Error('clip.missing');
    return record.json;
  }

  private async writeBrowserClip(write: ClipLibraryWrite): Promise<ClipLibraryEntry> {
    const database = await this.database();
    const transaction = database.transaction(['clips', 'contents'], 'readwrite');
    const completed = this.waitForTransaction(transaction);
    let entry: ClipLibraryEntry | undefined;
    const request = transaction.objectStore('clips').get(write.id);
    request.onsuccess = () => {
      const current = request.result as ClipLibraryEntry | undefined;
      entry = {
        id: write.id,
        name: write.name,
        folderId: write.folderId,
        duration: write.duration,
        updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1),
      };
      transaction.objectStore('clips').put(entry);
      transaction.objectStore('contents').put({ id: write.id, json: write.json });
    };
    request.onerror = () => transaction.abort();
    await completed;
    if (!entry) throw new Error('storage.write-failed');
    return entry;
  }

  private async updateBrowserClipContent(write: ClipLibraryWrite): Promise<ClipLibraryEntry> {
    const database = await this.database();
    const transaction = database.transaction(['clips', 'contents', 'thumbnails'], 'readwrite');
    const completed = this.waitForTransaction(transaction);
    let entry: ClipLibraryEntry | undefined;
    let validationError: Error | undefined;
    const request = transaction.objectStore('clips').get(write.id);
    request.onsuccess = () => {
      const current = request.result as ClipLibraryEntry | undefined;
      if (!current) {
        validationError = new Error('clip.missing');
        transaction.abort();
        return;
      }
      if (current.updatedAt !== write.expectedUpdatedAt) {
        validationError = new Error('clip.conflict');
        transaction.abort();
        return;
      }
      entry = { ...current, duration: write.duration, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
      transaction.objectStore('clips').put(entry);
      transaction.objectStore('contents').put({ id: write.id, json: write.json });
      if (write.invalidateThumbnail) transaction.objectStore('thumbnails').delete(write.id);
    };
    request.onerror = () => {
      validationError = new Error('storage.read-failed');
      transaction.abort();
    };
    try {
      await completed;
    } catch (error) {
      throw validationError ?? error;
    }
    if (!entry) throw new Error('storage.write-failed');
    return entry;
  }

  private async updateBrowserClip(id: string, changes: Partial<ClipLibraryEntry>): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction('clips', 'readwrite');
    const store = transaction.objectStore('clips');
    const entry = await this.readOne<ClipLibraryEntry>(store, id);
    if (!entry) throw new Error('clip.missing');
    store.put({ ...entry, ...changes });
    await this.waitForTransaction(transaction);
  }

  private async deleteBrowserClip(id: string): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(['clips', 'contents', 'thumbnails'], 'readwrite');
    transaction.objectStore('clips').delete(id);
    transaction.objectStore('contents').delete(id);
    transaction.objectStore('thumbnails').delete(id);
    await this.waitForTransaction(transaction);
  }

  private async writeBrowserFolder(folder: ClipLibraryFolder): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction('folders', 'readwrite');
    transaction.objectStore('folders').put(folder);
    await this.waitForTransaction(transaction);
  }

  private async updateBrowserFolder(id: string, changes: Partial<ClipLibraryFolder>): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction('folders', 'readwrite');
    const store = transaction.objectStore('folders');
    const folder = await this.readOne<ClipLibraryFolder>(store, id);
    if (!folder) throw new Error('folder.missing');
    store.put({ ...folder, ...changes });
    await this.waitForTransaction(transaction);
  }

  private async deleteBrowserFolderTree(folderIds: Set<string>, clipIds: string[]): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(['folders', 'clips', 'contents', 'thumbnails'], 'readwrite');
    const folders = transaction.objectStore('folders');
    const clips = transaction.objectStore('clips');
    const contents = transaction.objectStore('contents');
    const thumbnails = transaction.objectStore('thumbnails');
    for (const id of folderIds) folders.delete(id);
    for (const id of clipIds) {
      clips.delete(id);
      contents.delete(id);
      thumbnails.delete(id);
    }
    await this.waitForTransaction(transaction);
  }

  private async readBrowserThumbnail(id: string): Promise<string | null> {
    const database = await this.database();
    const transaction = database.transaction('thumbnails', 'readonly');
    const record = await this.readOne<{ id: string; dataUrl: string }>(
      transaction.objectStore('thumbnails'),
      id,
    );
    return record?.dataUrl ?? null;
  }

  private async writeBrowserThumbnail(id: string, dataUrl: string): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction('thumbnails', 'readwrite');
    transaction.objectStore('thumbnails').put({ id, dataUrl });
    await this.waitForTransaction(transaction);
  }

  private readAll<T>(store: IDBObjectStore): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(new Error('storage.read-failed'));
    });
  }

  private readOne<T>(store: IDBObjectStore, id: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const request = store.get(id);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(new Error('storage.read-failed'));
    });
  }

  private waitForTransaction(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(new Error('storage.write-failed'));
    });
  }
}
