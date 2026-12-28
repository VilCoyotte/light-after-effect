import { Injectable } from '@angular/core';
import type { Project } from '../models/project.model';
import type { VideoExportProgress } from './desktop-bridge';
import type { PixiSceneRenderer } from '../../engine/rendering/pixi-scene-renderer';
import {
  calculateVideoDimensions,
  calculateVideoFrameCount,
  type VideoResolutionPreset,
} from './video-export-settings';

export type VideoFormat = 'mov' | 'mp4';
export type VideoQuality = 'standard' | 'high' | 'maximum';
export type { VideoResolutionPreset } from './video-export-settings';

export interface VideoExportSettings {
  format: VideoFormat;
  fileName: string;
  quality: VideoQuality;
  resolution: VideoResolutionPreset;
  fps: number;
  backgroundColor: string;
}

export interface VideoExportResult {
  outputPath: string;
  size: number;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  duration: number;
}

interface BrowserEncoderStatus {
  available: boolean;
  ffprobeAvailable: boolean;
  qtrleAvailable: boolean;
  libx264Available: boolean;
  version?: string;
}

interface BrowserExportSession {
  id: string;
  outputName: string;
  width: number;
  height: number;
  frameCount: number;
}

const BROWSER_EXPORT_API = '/api/video-export';

@Injectable({ providedIn: 'root' })
export class VideoExportService {
  private browserExportAbort: AbortController | null = null;
  private browserExportSessionId: string | null = null;

  calculateDimensions(projectWidth: number, projectHeight: number, preset: VideoResolutionPreset) {
    return calculateVideoDimensions(projectWidth, projectHeight, preset);
  }

  frameCount(duration: number, fps: number): number {
    return calculateVideoFrameCount(duration, fps);
  }

  async checkBrowserEncoder(): Promise<BrowserEncoderStatus> {
    const response = await fetch(`${BROWSER_EXPORT_API}/check`);
    if (!response.ok) throw new Error(await this.responseError(response));
    return (await response.json()) as BrowserEncoderStatus;
  }

  async cancelBrowserExport(): Promise<void> {
    this.browserExportAbort?.abort();
    const sessionId = this.browserExportSessionId;
    if (!sessionId) return;
    try {
      await fetch(`${BROWSER_EXPORT_API}/sessions/${sessionId}`, { method: 'DELETE' });
    } catch {
      // The export request may already have removed the temporary session.
    }
  }

  async export(
    project: Project,
    renderer: PixiSceneRenderer,
    settings: VideoExportSettings,
    onStarted: (path: string, width: number, height: number, frameCount: number) => void,
    onProgress: (progress: VideoExportProgress) => void,
  ): Promise<VideoExportResult | null> {
    const { width, height } = this.calculateDimensions(project.width, project.height, settings.resolution);
    const frameCount = this.frameCount(project.duration, settings.fps);
    const fileName = settings.fileName.trim().replace(/\.(mov|mp4)$/i, '') || 'composition';
    if (!window.lae) {
      return this.exportInBrowser(
        project,
        renderer,
        { ...settings, fileName },
        width,
        height,
        frameCount,
        onStarted,
        onProgress,
      );
    }

    const bridge = window.lae;
    await renderer.prepareImages(project);
    const destination = await bridge.startVideoExport({
      format: settings.format,
      quality: settings.quality,
      width,
      height,
      fps: settings.fps,
      frameCount,
      backgroundColor: settings.backgroundColor,
      projectName: fileName,
    });
    if (!destination) return null;

    onStarted(destination.outputPath, width, height, frameCount);
    let latestProgress: VideoExportProgress = {
      generatedFrames: 0,
      encodedFrames: 0,
      totalFrames: frameCount,
      elapsedSeconds: 0,
      remainingSeconds: null,
      percent: 0,
    };
    const unsubscribe = bridge.onVideoExportProgress((progress) => {
      latestProgress = progress;
      onProgress(progress);
    });
    let frameSession: Awaited<ReturnType<PixiSceneRenderer['createVideoFrameSession']>> | null = null;
    try {
      frameSession = await renderer.createVideoFrameSession(
        project,
        width,
        height,
        settings.format === 'mp4' ? settings.backgroundColor : null,
      );
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        const pixels = await frameSession.render(frameIndex / settings.fps);
        await bridge.writeVideoFrame(pixels);
      }
      onProgress({
        ...latestProgress,
        generatedFrames: frameCount,
        totalFrames: frameCount,
        percent: Math.min(99, latestProgress.percent),
      });
      const completed = await bridge.finishVideoExport();
      const stream = completed.probe.streams?.[0];
      const formatDuration = Number(
        completed.probe.format?.['duration'] ?? stream?.['duration'] ?? frameCount / settings.fps,
      );
      return {
        outputPath: completed.outputPath,
        size: completed.size,
        width: Number(stream?.['width'] ?? width),
        height: Number(stream?.['height'] ?? height),
        fps: settings.fps,
        frameCount: Number(stream?.['nb_frames'] ?? frameCount),
        duration: Number.isFinite(formatDuration) ? formatDuration : frameCount / settings.fps,
      };
    } catch (error) {
      await bridge.cancelVideoExport();
      throw error;
    } finally {
      unsubscribe();
      frameSession?.destroy();
    }
  }

  private async exportInBrowser(
    project: Project,
    renderer: PixiSceneRenderer,
    settings: VideoExportSettings,
    width: number,
    height: number,
    frameCount: number,
    onStarted: (path: string, width: number, height: number, frameCount: number) => void,
    onProgress: (progress: VideoExportProgress) => void,
  ): Promise<VideoExportResult> {
    if (this.browserExportAbort) throw new Error('Un export vidéo est déjà en cours.');

    const controller = new AbortController();
    this.browserExportAbort = controller;
    let session: BrowserExportSession | null = null;
    let frameSession: Awaited<ReturnType<PixiSceneRenderer['createVideoFrameSession']>> | null = null;
    const startedAt = performance.now();
    try {
      await renderer.prepareImages(project);
      const started = await fetch(`${BROWSER_EXPORT_API}/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          format: settings.format,
          quality: settings.quality,
          width,
          height,
          fps: settings.fps,
          frameCount,
          backgroundColor: settings.backgroundColor,
          fileName: settings.fileName,
          projectName: settings.fileName,
        }),
        signal: controller.signal,
      });
      if (!started.ok) throw new Error(await this.responseError(started));
      session = (await started.json()) as BrowserExportSession;
      this.browserExportSessionId = session.id;
      onStarted(session.outputName, width, height, frameCount);

      frameSession = await renderer.createVideoFrameSession(
        project,
        width,
        height,
        settings.format === 'mp4' ? settings.backgroundColor : null,
      );
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        if (controller.signal.aborted) throw new DOMException('Export annulé.', 'AbortError');
        const pixels = await frameSession.render(frameIndex / settings.fps);
        const frameBytes = Uint8Array.from(pixels);
        const frameBody = new Blob([frameBytes.buffer]);
        const response = await fetch(`${BROWSER_EXPORT_API}/sessions/${session.id}/frames`, {
          method: 'POST',
          body: frameBody,
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(await this.responseError(response));
        const generatedFrames = frameIndex + 1;
        onProgress({
          generatedFrames,
          encodedFrames: generatedFrames,
          totalFrames: frameCount,
          elapsedSeconds: (performance.now() - startedAt) / 1000,
          remainingSeconds: ((frameCount - generatedFrames) * 1000) / settings.fps / 1000,
          percent: Math.min(99, (generatedFrames / frameCount) * 99),
        });
      }

      onProgress({
        generatedFrames: frameCount,
        encodedFrames: frameCount,
        totalFrames: frameCount,
        elapsedSeconds: (performance.now() - startedAt) / 1000,
        remainingSeconds: 0,
        percent: 99,
      });
      const completed = await fetch(`${BROWSER_EXPORT_API}/sessions/${session.id}/finish`, {
        method: 'POST',
        signal: controller.signal,
      });
      if (!completed.ok) throw new Error(await this.responseError(completed));
      const blob = await completed.blob();
      if (blob.size === 0) throw new Error('FFmpeg a produit un fichier vidéo vide.');
      const outputName = decodeURIComponent(
        completed.headers.get('x-video-output-name') || session.outputName,
      );
      const objectUrl = URL.createObjectURL(blob);
      const download = document.createElement('a');
      download.href = objectUrl;
      download.download = outputName;
      download.style.display = 'none';
      document.body.append(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      onProgress({
        generatedFrames: frameCount,
        encodedFrames: frameCount,
        totalFrames: frameCount,
        elapsedSeconds: (performance.now() - startedAt) / 1000,
        remainingSeconds: 0,
        percent: 100,
      });
      return {
        outputPath: outputName,
        size: blob.size,
        width,
        height,
        fps: settings.fps,
        frameCount,
        duration: frameCount / settings.fps,
      };
    } catch (error) {
      if (session) {
        await fetch(`${BROWSER_EXPORT_API}/sessions/${session.id}`, { method: 'DELETE' }).catch(
          () => undefined,
        );
      }
      throw error;
    } finally {
      frameSession?.destroy();
      this.browserExportAbort = null;
      this.browserExportSessionId = null;
    }
  }

  private async responseError(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) return body.error;
    } catch {
      // Keep the HTTP status as a useful fallback for an empty or non-JSON response.
    }
    return `Le service vidéo a répondu avec le statut HTTP ${response.status}.`;
  }
}
