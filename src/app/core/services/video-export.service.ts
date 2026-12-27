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

@Injectable({ providedIn: 'root' })
export class VideoExportService {
  calculateDimensions(projectWidth: number, projectHeight: number, preset: VideoResolutionPreset) {
    return calculateVideoDimensions(projectWidth, projectHeight, preset);
  }

  frameCount(duration: number, fps: number): number {
    return calculateVideoFrameCount(duration, fps);
  }

  async export(
    project: Project,
    renderer: PixiSceneRenderer,
    settings: VideoExportSettings,
    onStarted: (path: string, width: number, height: number, frameCount: number) => void,
    onProgress: (progress: VideoExportProgress) => void,
  ): Promise<VideoExportResult | null> {
    const bridge = window.lae;
    if (!bridge) throw new Error('L’export vidéo est disponible dans la version desktop de l’application.');
    const { width, height } = this.calculateDimensions(project.width, project.height, settings.resolution);
    const frameCount = this.frameCount(project.duration, settings.fps);
    await renderer.prepareImages(project);
    const destination = await bridge.startVideoExport({
      format: settings.format,
      quality: settings.quality,
      width,
      height,
      fps: settings.fps,
      frameCount,
      backgroundColor: settings.backgroundColor,
      projectName: project.name,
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
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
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
}
