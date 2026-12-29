import { Injectable, inject } from '@angular/core';
import type { Project } from '../models/project.model';
import { parseProjectData } from '../models/project-migration';
import { I18nService } from './i18n.service';

@Injectable({ providedIn: 'root' })
export class ProjectFileService {
  private readonly i18n = inject(I18nService);
  async openProject(): Promise<Project | null> {
    const json = window.lae ? await window.lae.openProject() : await this.openFromBrowser();
    if (!json) return null;
    return parseProjectData(JSON.parse(json) as unknown);
  }

  async saveProject(project: Project): Promise<boolean> {
    const json = JSON.stringify(project, null, 2);
    if (window.lae) return window.lae.saveProject(json, project.name);
    this.download(new Blob([json], { type: 'application/json' }), `${project.name}.json`);
    return true;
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

  private openFromBrowser(): Promise<string | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.hidden = true;
      document.body.appendChild(input);
      input.onchange = async () => {
        const content = input.files?.[0] ? await input.files[0].text() : null;
        input.remove();
        resolve(content);
      };
      input.oncancel = () => {
        input.remove();
        resolve(null);
      };
      input.click();
    });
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
