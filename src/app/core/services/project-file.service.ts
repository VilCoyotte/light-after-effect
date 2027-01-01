import { Injectable, inject } from '@angular/core';
import type { Project } from '../models/project.model';
import { parseProjectData } from '../models/project-migration';
import { I18nService } from './i18n.service';
import type { DesktopProjectSaveResult } from './desktop-bridge';

export type ProjectFileDestination =
  | { kind: 'desktop'; id: string; fileName: string }
  | { kind: 'browser'; handle: BrowserProjectFileHandle; fileName: string; fingerprint: string | null };

export type ProjectFileSaveResult =
  | { status: 'saved'; destination: ProjectFileDestination }
  | { status: 'download-requested'; fileName: string }
  | { status: 'destination-required' }
  | { status: 'cancelled' }
  | { status: 'error'; reason: 'permission' | 'destination-lost' | 'external-change' | 'write-failed' };

export interface OpenedProjectFile {
  project: Project;
  destination: ProjectFileDestination | null;
  suggestedFileName: string;
}

interface BrowserProjectWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface BrowserProjectFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<BrowserProjectWritable>;
}

interface BrowserSaveOptions {
  suggestedName: string;
  types: Array<{
    description: string;
    accept: Record<string, string[]>;
  }>;
}

interface BrowserOpenOptions {
  types: BrowserSaveOptions['types'];
  multiple: false;
}

type BrowserFilePickerWindow = Window & {
  showOpenFilePicker?: (options: BrowserOpenOptions) => Promise<BrowserProjectFileHandle[]>;
  showSaveFilePicker?: (options: BrowserSaveOptions) => Promise<BrowserProjectFileHandle>;
};

@Injectable({ providedIn: 'root' })
export class ProjectFileService {
  private readonly i18n = inject(I18nService);

  async openProject(): Promise<OpenedProjectFile | null> {
    if (window.lae) {
      const result = await window.lae.openProject();
      if (result.status === 'cancelled') return null;
      if (result.status === 'error') throw new Error(`project.open.${result.reason}`);
      const project = parseProjectData(JSON.parse(result.json) as unknown);
      return {
        project,
        destination: { kind: 'desktop', id: result.destinationId, fileName: result.fileName },
        suggestedFileName: result.fileName,
      };
    }

    const opened = await this.openFromBrowser();
    if (!opened) return null;
    const project = parseProjectData(JSON.parse(opened.json) as unknown);
    return {
      project,
      destination: opened.handle
        ? {
            kind: 'browser',
            handle: opened.handle,
            fileName: opened.fileName,
            fingerprint: opened.fingerprint ?? null,
          }
        : null,
      suggestedFileName: opened.fileName,
    };
  }

  async openAnimatedClipFile(): Promise<{ json: string; fileName: string } | null> {
    if (window.lae) {
      const result = await window.lae.openAnimatedClip();
      if (result.status === 'cancelled') return null;
      if (result.status === 'error') throw new Error(`clip.open.${result.reason}`);
      return { json: result.json, fileName: result.fileName };
    }
    const picker = window as BrowserFilePickerWindow;
    if (picker.showOpenFilePicker) {
      try {
        const [handle] = await picker.showOpenFilePicker({
          types: [
            { description: 'Light After Effect animated clip', accept: { 'application/json': ['.laeclip'] } },
          ],
          multiple: false,
        });
        if (!handle) return null;
        return { json: await (await handle.getFile()).text(), fileName: handle.name };
      } catch (error) {
        if (this.isPickerCancellation(error)) return null;
        throw error;
      }
    }
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.laeclip,application/json';
      input.hidden = true;
      document.body.appendChild(input);
      input.onchange = async () => {
        const file = input.files?.[0];
        input.remove();
        resolve(file ? { json: await file.text(), fileName: file.name } : null);
      };
      input.oncancel = () => {
        input.remove();
        resolve(null);
      };
      input.click();
    });
  }

  async saveAnimatedClipFile(
    json: string,
    suggestedFileName: string,
  ): Promise<{ status: 'saved' | 'download-requested' | 'cancelled'; fileName?: string }> {
    if (window.lae) {
      const result = await window.lae.saveAnimatedClipAs(json, suggestedFileName);
      if (result.status === 'error') throw new Error(`clip.save.${result.reason}`);
      return result;
    }
    const picker = window as BrowserFilePickerWindow;
    if (!picker.showSaveFilePicker) {
      const fileName = this.ensureClipExtension(suggestedFileName);
      this.download(new Blob([json], { type: 'application/json' }), fileName);
      return { status: 'download-requested', fileName };
    }
    try {
      const handle = await picker.showSaveFilePicker({
        suggestedName: this.ensureClipExtension(suggestedFileName),
        types: [
          { description: 'Light After Effect animated clip', accept: { 'application/json': ['.laeclip'] } },
        ],
      });
      const writable = await handle.createWritable();
      try {
        await writable.write(new Blob([json], { type: 'application/json' }));
        await writable.close();
      } catch (error) {
        await writable.abort?.().catch(() => undefined);
        throw error;
      }
      return { status: 'saved', fileName: handle.name };
    } catch (error) {
      if (this.isPickerCancellation(error)) return { status: 'cancelled' };
      throw error;
    }
  }

  async saveProject(
    project: Project,
    destination: ProjectFileDestination | null,
  ): Promise<ProjectFileSaveResult> {
    if (!destination) return { status: 'destination-required' };
    const json = JSON.stringify(project, null, 2);
    if (destination.kind === 'desktop') {
      if (!window.lae) return { status: 'error', reason: 'destination-lost' };
      const result = await window.lae.saveProject(destination.id, json);
      return this.toSaveResult(result);
    }
    if (window.lae) return { status: 'error', reason: 'destination-lost' };
    return this.writeBrowserFile(destination, json);
  }

  async saveProjectAs(project: Project, suggestedFileName: string): Promise<ProjectFileSaveResult> {
    const json = JSON.stringify(project, null, 2);
    if (window.lae) {
      const result = await window.lae.saveProjectAs(json, suggestedFileName);
      return this.toSaveResult(result);
    }

    const picker = window as BrowserFilePickerWindow;
    if (!picker.showSaveFilePicker) return this.requestBrowserDownload(json, suggestedFileName);
    try {
      const handle = await picker.showSaveFilePicker({
        suggestedName: this.ensureJsonExtension(suggestedFileName),
        types: [{ description: 'Light After Effect project', accept: { 'application/json': ['.json'] } }],
      });
      let fingerprint: string | null = null;
      try {
        fingerprint = await this.hashBytes(await (await handle.getFile()).arrayBuffer());
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotFoundError')
          return { status: 'error', reason: this.isPermissionError(error) ? 'permission' : 'write-failed' };
      }
      return this.writeBrowserFile({ kind: 'browser', handle, fileName: handle.name, fingerprint }, json);
    } catch (error) {
      if (this.isPickerCancellation(error)) return { status: 'cancelled' };
      return { status: 'error', reason: this.isPermissionError(error) ? 'permission' : 'write-failed' };
    }
  }

  async exportPngSequence(frames: string[], fps: number): Promise<void> {
    if (window.lae) {
      await window.lae.exportPng(frames, fps);
      return;
    }
    if (frames[0]) {
      const response = await fetch(frames[0]);
      this.download(await response.blob(), 'frame-000000.png');
    }
    alert(this.i18n.translate('errors.partialPng', { count: frames.length }));
  }

  private async openFromBrowser(): Promise<{
    json: string;
    fileName: string;
    handle: BrowserProjectFileHandle | null;
    fingerprint?: string;
  } | null> {
    const picker = window as BrowserFilePickerWindow;
    if (picker.showOpenFilePicker) {
      try {
        const [handle] = await picker.showOpenFilePicker({
          types: [{ description: 'Light After Effect project', accept: { 'application/json': ['.json'] } }],
          multiple: false,
        });
        if (!handle) return null;
        const file = await handle.getFile();
        return {
          json: await file.text(),
          fileName: handle.name,
          handle,
          fingerprint: await this.hashBytes(await file.arrayBuffer()),
        };
      } catch (error) {
        if (this.isPickerCancellation(error)) return null;
        throw error;
      }
    }

    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.hidden = true;
      document.body.appendChild(input);
      input.onchange = async () => {
        const file = input.files?.[0];
        input.remove();
        resolve(file ? { json: await file.text(), fileName: file.name, handle: null } : null);
      };
      input.oncancel = () => {
        input.remove();
        resolve(null);
      };
      input.click();
    });
  }

  private async writeBrowserFile(
    destination: Extract<ProjectFileDestination, { kind: 'browser' }>,
    json: string,
  ): Promise<ProjectFileSaveResult> {
    try {
      let currentFingerprint: string | null = null;
      try {
        currentFingerprint = await this.hashBytes(await (await destination.handle.getFile()).arrayBuffer());
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotFoundError')
          return {
            status: 'error',
            reason: this.isPermissionError(error) ? 'permission' : 'destination-lost',
          };
      }
      if (currentFingerprint !== destination.fingerprint) {
        return {
          status: 'error',
          reason: currentFingerprint === null ? 'destination-lost' : 'external-change',
        };
      }
      const writable = await destination.handle.createWritable();
      try {
        await writable.write(new Blob([json], { type: 'application/json' }));
        await writable.close();
        const encoded = new TextEncoder().encode(json);
        destination.fingerprint = await this.hashBytes(encoded.buffer);
      } catch (error) {
        await writable.abort?.().catch(() => undefined);
        return { status: 'error', reason: this.isPermissionError(error) ? 'permission' : 'write-failed' };
      }
      return { status: 'saved', destination };
    } catch (error) {
      return { status: 'error', reason: this.isPermissionError(error) ? 'permission' : 'destination-lost' };
    }
  }

  private async requestBrowserDownload(
    json: string,
    suggestedFileName: string,
  ): Promise<ProjectFileSaveResult> {
    const fileName = this.ensureJsonExtension(suggestedFileName);
    this.download(new Blob([json], { type: 'application/json' }), fileName);
    return { status: 'download-requested', fileName };
  }

  private toSaveResult(result: DesktopProjectSaveResult): ProjectFileSaveResult {
    if (result.status === 'saved')
      return {
        status: 'saved',
        destination: { kind: 'desktop', id: result.destinationId, fileName: result.fileName },
      };
    if (result.status === 'cancelled') return { status: 'cancelled' };
    if (result.status === 'error') return { status: 'error', reason: result.reason };
    return { status: 'destination-required' };
  }

  private ensureJsonExtension(fileName: string): string {
    const safeName = fileName.trim() || 'project';
    return safeName.toLocaleLowerCase().endsWith('.json') ? safeName : `${safeName}.json`;
  }

  private ensureClipExtension(fileName: string): string {
    const safeName = fileName.trim() || 'animated-clip';
    return safeName.toLocaleLowerCase().endsWith('.laeclip') ? safeName : `${safeName}.laeclip`;
  }

  private isPickerCancellation(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError';
  }

  private isPermissionError(error: unknown): boolean {
    if (!(error instanceof DOMException)) return false;
    return ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(error.name);
  }

  private async hashBytes(bytes: ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
  }

  private download(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    requestAnimationFrame(() => URL.revokeObjectURL(url));
  }
}
