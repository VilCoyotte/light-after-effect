import { Injectable } from '@angular/core';
import type { AnimatedClipContent, Project } from '../models/project.model';
import { createDemoProject } from '../models/demo-project';
import { PixiSceneRenderer, type VideoFrameSession } from '../../engine/rendering/pixi-scene-renderer';

export interface ClipPreviewSession {
  render(time: number): Promise<string>;
  destroy(): Promise<void>;
}

interface ContentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SampleFrame {
  time: number;
  pixels: Uint8Array;
  visiblePixels: number;
}

const RENDER_WIDTH = 512;
const RENDER_HEIGHT = 384;
const THUMBNAIL_WIDTH = 320;
const THUMBNAIL_HEIGHT = 240;
const THUMBNAIL_MARGIN = 8;
const ALPHA_THRESHOLD = 6;

@Injectable({ providedIn: 'root' })
export class ClipLibraryRenderService {
  private readonly renderer = new PixiSceneRenderer();
  private readonly boundsByClip = new Map<string, ContentBounds>();
  private renderQueue: Promise<void> = Promise.resolve();

  async renderThumbnail(clipId: string, content: AnimatedClipContent): Promise<string> {
    let result: string | undefined;
    const operation = this.renderQueue.then(async () => {
      const session = await this.createFrameSession(content);
      try {
        const samples = await this.captureRepresentativeFrames(session, content);
        const bounds = this.unionVisibleBounds(samples);
        if (!bounds) throw new Error('library.thumbnail-empty');
        this.boundsByClip.set(clipId, bounds);
        const representative = samples.reduce((best, sample) =>
          sample.visiblePixels > best.visiblePixels ? sample : best,
        );
        result = this.cropToDataUrl(representative.pixels, bounds);
      } finally {
        await session.destroy();
      }
    });
    this.renderQueue = operation.catch(() => undefined);
    await operation;
    if (!result) throw new Error('library.thumbnail-failed');
    return result;
  }

  async createPreviewSession(clipId: string, content: AnimatedClipContent): Promise<ClipPreviewSession> {
    const session = await this.createFrameSession(content);
    let bounds = this.boundsByClip.get(clipId);
    if (!bounds) {
      try {
        bounds =
          this.unionVisibleBounds(await this.captureRepresentativeFrames(session, content)) ?? undefined;
      } catch (error) {
        await session.destroy();
        throw error;
      }
      if (!bounds) {
        await session.destroy();
        throw new Error('library.preview-empty');
      }
      this.boundsByClip.set(clipId, bounds);
    }
    return {
      render: async (time: number) =>
        this.cropToDataUrl(await session.render(time % content.duration), bounds!),
      destroy: async () => session.destroy(),
    };
  }

  forgetClip(clipId: string): void {
    this.boundsByClip.delete(clipId);
  }

  private async createFrameSession(content: AnimatedClipContent): Promise<VideoFrameSession> {
    const source = createDemoProject();
    const rootIds = new Set(content.objects.filter((object) => !object.parentId).map((object) => object.id));
    const objects = structuredClone(content.objects);
    for (const object of objects) {
      if (!rootIds.has(object.id)) continue;
      object.x += content.width / 2;
      object.y += content.height / 2;
    }
    const actions = structuredClone(content.actions);
    for (const action of actions) {
      if (action.kind !== 'move' || !rootIds.has(action.target)) continue;
      action.keyframes = action.keyframes.map((keyframe) => ({
        ...keyframe,
        value: [keyframe.value[0] + content.width / 2, keyframe.value[1] + content.height / 2],
      }));
    }
    // Clip root coordinates are centered around the clip origin; the standalone scene uses top-left coordinates.
    const project: Project = {
      ...source,
      name: content.name,
      width: content.width,
      height: content.height,
      duration: content.duration,
      backgroundColor: null,
      objects,
      actions,
    };
    return this.renderer.createVideoFrameSession(project, RENDER_WIDTH, RENDER_HEIGHT, null);
  }

  private async captureRepresentativeFrames(
    session: VideoFrameSession,
    content: AnimatedClipContent,
  ): Promise<SampleFrame[]> {
    const keyframeTimes = content.actions.flatMap((action) =>
      'keyframes' in action && action.keyframes
        ? action.keyframes.map((keyframe) => keyframe.time)
        : [action.start, action.start + action.duration * 0.5, action.start + action.duration],
    );
    const times = new Set<number>([
      0,
      content.duration * 0.125,
      content.duration * 0.25,
      content.duration * 0.375,
      content.duration * 0.5,
      content.duration * 0.625,
      content.duration * 0.75,
      content.duration * 0.875,
      ...keyframeTimes.filter((time) => Number.isFinite(time) && time >= 0 && time < content.duration),
    ]);
    const samples: SampleFrame[] = [];
    for (const time of times) {
      const pixels = await session.render(time);
      samples.push({ time, pixels, visiblePixels: this.countVisiblePixels(pixels) });
    }
    if (!samples.some((sample) => sample.visiblePixels > 0)) throw new Error('library.thumbnail-empty');
    return samples;
  }

  private countVisiblePixels(pixels: Uint8Array): number {
    let count = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > ALPHA_THRESHOLD) count += 1;
    }
    return count;
  }

  private unionVisibleBounds(samples: SampleFrame[]): ContentBounds | null {
    let minX = RENDER_WIDTH;
    let minY = RENDER_HEIGHT;
    let maxX = -1;
    let maxY = -1;
    for (const sample of samples) {
      if (!sample.visiblePixels) continue;
      const pixels = sample.pixels;
      for (let y = 0; y < RENDER_HEIGHT; y += 1) {
        for (let x = 0; x < RENDER_WIDTH; x += 1) {
          if (pixels[(y * RENDER_WIDTH + x) * 4 + 3] <= ALPHA_THRESHOLD) continue;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    }
    return maxX < minX || maxY < minY
      ? null
      : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  private cropToDataUrl(pixels: Uint8Array, bounds: ContentBounds): string {
    const source = document.createElement('canvas');
    source.width = RENDER_WIDTH;
    source.height = RENDER_HEIGHT;
    const sourceContext = source.getContext('2d');
    if (!sourceContext) throw new Error('library.canvas-unavailable');
    const image = sourceContext.createImageData(RENDER_WIDTH, RENDER_HEIGHT);
    image.data.set(pixels);
    sourceContext.putImageData(image, 0, 0);

    const thumbnail = document.createElement('canvas');
    thumbnail.width = THUMBNAIL_WIDTH;
    thumbnail.height = THUMBNAIL_HEIGHT;
    const context = thumbnail.getContext('2d');
    if (!context) throw new Error('library.canvas-unavailable');
    const fitScale = Math.min(
      (THUMBNAIL_WIDTH - THUMBNAIL_MARGIN * 2) / bounds.width,
      (THUMBNAIL_HEIGHT - THUMBNAIL_MARGIN * 2) / bounds.height,
    );
    const outputWidth = bounds.width * fitScale;
    const outputHeight = bounds.height * fitScale;
    context.drawImage(
      source,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      (THUMBNAIL_WIDTH - outputWidth) / 2,
      (THUMBNAIL_HEIGHT - outputHeight) / 2,
      outputWidth,
      outputHeight,
    );
    return thumbnail.toDataURL('image/png');
  }
}
