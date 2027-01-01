import {
  Application,
  Assets,
  CanvasTextMetrics,
  Container,
  Graphics,
  Rectangle,
  RendererType,
  Sprite,
  Text as PixiText,
  TextStyle,
} from 'pixi.js';
import type { ICanvas, Texture } from 'pixi.js';
import type { GeometryPoint, Project, SceneObject } from '../../core/models/project.model';
import { evaluateScene } from '../animation/animation-evaluator';
import type { DrawingPoint, DrawingPreview } from './shape-drawing';
import { localPointToWorld, pivotLocal, pivotWorld, worldPointToLocal } from './pivot-transform';
import { visibleStrokePath } from './stroke-geometry';
import {
  createFollowPathSampler,
  isClosedPathSupport,
  isPathSupport,
  pathPointsForObject,
} from '../animation/path-geometry';
import { segmentTextUnits, textUnitProgress, textUnitRanks } from './text-unit-layout';
import { DEFAULT_TEXT_ANIMATION_SETTINGS } from '../../core/models/project.model';
import type { PerformanceFrameInput } from '../../core/services/performance-diagnostics';

type DisplayRecord = {
  kind: SceneObject['kind'];
  container: Container;
  graphic?: Graphics;
  text?: PixiText;
  textStyleKey?: string;
  sprite?: Sprite;
  imageSrc?: string;
  textUnits?: TextUnitDisplay[];
  textUnitCacheKey?: string;
  textPathGlyphs?: TextPathGlyph[];
  textPathCacheKey?: string;
  textPathUnitCount?: number;
  textPathTooLong?: boolean;
};

type TextUnitDisplay = {
  container: Container;
  text: PixiText;
  mask: Graphics;
  centerX: number;
  centerY: number;
};

type TextPathGlyph = {
  container: Container;
  text: PixiText;
  startAdvance: number;
  endAdvance: number;
  unitIndex: number;
};

export interface VideoFrameSession {
  render(time: number): Promise<Uint8Array>;
  destroy(): void;
}

export type SelectionHandle =
  'top-left' | 'top' | 'top-right' | 'right' | 'bottom-right' | 'bottom' | 'bottom-left' | 'left' | 'rotate';

export interface PrecisionGuide {
  id: string;
  orientation: 'horizontal' | 'vertical';
  position: number;
}

/** PixiJS adapter: evaluates domain data and updates reusable display objects. */
export class PixiSceneRenderer {
  private readonly root = new Container();
  private readonly objectsLayer = new Container();
  private readonly compositionBackground = new Graphics();
  private readonly selectionOverlay = new Graphics();
  private readonly pathSelectionOverlay = new Graphics();
  private readonly marqueeOverlay = new Graphics();
  private readonly drawingOverlay = new Graphics();
  private readonly gridOverlay = new Graphics();
  private readonly precisionOverlay = new Graphics();
  private readonly pointLabels = new Map<string, PixiText>();
  private readonly displayObjects = new Map<string, DisplayRecord>();
  private readonly loadedTextures = new Map<string, Texture>();
  private readonly textureLoads = new Map<string, Promise<Texture>>();
  private app?: Application;
  private zoom = 1;
  private selectedIds: string[] = [];
  private selectionMarquee?: { left: number; top: number; right: number; bottom: number };
  private pivotEditing = false;
  private pointEditing = false;
  private textEditingObjectId: string | null = null;
  private drawingPreview?: DrawingPreview;
  private currentScene: readonly SceneObject[] = [];
  private editingGroupId: string | null = null;
  private gridVisible = false;
  private gridSpacing = 20;
  private smartGuideLines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  private manualGuides: readonly PrecisionGuide[] = [];
  private selectedManualGuideId: string | null = null;
  private pathSelectionHoverId: string | null = null;
  private performanceRecorder?: (frame: PerformanceFrameInput, targetFps: number) => void;
  private performanceEnabled = false;
  private tickerCallbackCount = 0;
  private readonly countTickerCallback = (): void => {
    this.tickerCallbackCount++;
  };

  setPerformanceRecorder(
    recorder: ((frame: PerformanceFrameInput, targetFps: number) => void) | undefined,
    enabled: boolean,
  ): void {
    this.performanceRecorder = recorder;
    const ticker = this.app?.ticker;
    if (enabled && !this.performanceEnabled) ticker?.add(this.countTickerCallback);
    if (!enabled && this.performanceEnabled) ticker?.remove(this.countTickerCallback);
    this.performanceEnabled = enabled;
  }

  resetPerformanceCounters(): void {
    this.tickerCallbackCount = 0;
  }

  get pixiTickerCallbackCount(): number {
    return this.tickerCallbackCount;
  }

  get version(): string {
    return '8.23.0';
  }

  get backend(): string {
    const type = this.app?.renderer.type;
    return type === RendererType.WEBGL
      ? 'WebGL'
      : type === RendererType.WEBGPU
        ? 'WebGPU'
        : type === RendererType.CANVAS
          ? 'Canvas'
          : 'unavailable';
  }

  get bufferSize(): string {
    const view = this.app?.canvas;
    return view ? `${view.width}x${view.height}` : 'unavailable';
  }

  async initialize(canvas: HTMLCanvasElement): Promise<void> {
    this.app = new Application();
    await this.app.init({
      canvas,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    if (this.performanceEnabled) this.app.ticker.add(this.countTickerCallback);
    this.root.addChild(this.compositionBackground, this.gridOverlay, this.objectsLayer);
    this.app.stage.addChild(
      this.root,
      this.pathSelectionOverlay,
      this.selectionOverlay,
      this.marqueeOverlay,
      this.drawingOverlay,
      this.precisionOverlay,
    );
  }

  async loadImage(src: string): Promise<Texture> {
    const loaded = this.loadedTextures.get(src);
    if (loaded) return loaded;

    const pending = this.textureLoads.get(src);
    if (pending) return pending;

    const load = Assets.load<Texture>(src)
      .then((texture) => {
        this.loadedTextures.set(src, texture);
        this.textureLoads.delete(src);
        return texture;
      })
      .catch((error: unknown) => {
        this.textureLoads.delete(src);
        throw error;
      });
    this.textureLoads.set(src, load);
    return load;
  }

  async prepareImages(project: Project): Promise<void> {
    const sources = [...new Set(collectImageSources(project.objects))];
    await Promise.all(sources.map((source) => this.loadImage(source)));
  }

  resize(project: Project, viewportWidth: number, viewportHeight: number): number {
    if (!this.app) return this.zoom;
    this.zoom = Math.min(viewportWidth / project.width, viewportHeight / project.height);
    this.app.renderer.resize(viewportWidth, viewportHeight);
    this.setView(
      this.zoom,
      (viewportWidth - project.width * this.zoom) / 2,
      (viewportHeight - project.height * this.zoom) / 2,
    );
    return this.zoom;
  }

  setView(zoom: number, offsetX: number, offsetY: number): void {
    this.zoom = zoom;
    this.root.scale.set(zoom);
    this.root.position.set(offsetX, offsetY);
  }

  setPrecisionOverlay(
    gridVisible: boolean,
    gridSpacing: number,
    guides: readonly { x1: number; y1: number; x2: number; y2: number }[] = [],
    manualGuides: readonly PrecisionGuide[] = [],
    selectedManualGuideId: string | null = null,
  ): void {
    this.gridVisible = gridVisible;
    this.gridSpacing = gridSpacing;
    this.smartGuideLines = [...guides];
    this.manualGuides = manualGuides;
    this.selectedManualGuideId = selectedManualGuideId;
  }

  setSelection(ids: string | null | readonly string[]): void {
    this.selectedIds = typeof ids === 'string' ? [ids] : [...(ids ?? [])];
  }

  setEditingGroup(id: string | null): void {
    this.editingGroupId = id;
  }

  setSelectionMarquee(rectangle?: { left: number; top: number; right: number; bottom: number }): void {
    this.selectionMarquee = rectangle;
  }

  setPathSelectionHoverId(id: string | null): void {
    this.pathSelectionHoverId = id;
    this.pathSelectionOverlay.clear();
  }

  getObjectScreenBounds(object: SceneObject): { left: number; top: number; right: number; bottom: number } {
    if (object.kind === 'group') {
      const descendants = this.currentScene.filter(
        (candidate) => candidate.kind !== 'group' && this.isDescendantOf(candidate, object.id),
      );
      if (descendants.length > 0) {
        const bounds = descendants.map((candidate) => this.getCorners(candidate));
        const points = bounds.flat();
        return {
          left: Math.min(...points.map((point) => point.x)),
          top: Math.min(...points.map((point) => point.y)),
          right: Math.max(...points.map((point) => point.x)),
          bottom: Math.max(...points.map((point) => point.y)),
        };
      }
    }
    const corners = this.getCorners(object);
    return {
      left: Math.min(...corners.map((point) => point.x)),
      top: Math.min(...corners.map((point) => point.y)),
      right: Math.max(...corners.map((point) => point.x)),
      bottom: Math.max(...corners.map((point) => point.y)),
    };
  }

  setTextEditingObjectId(id: string | null): void {
    this.textEditingObjectId = id;
  }

  textEditingTransform(
    id: string,
  ): { a: number; b: number; c: number; d: number; tx: number; ty: number } | undefined {
    const record = this.displayObjects.get(id);
    if (!record) return undefined;
    const matrix = record.container.worldTransform;
    return { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, tx: matrix.tx, ty: matrix.ty };
  }

  canvasLogicalSize(): { width: number; height: number } {
    const screen = this.app?.renderer.screen;
    return { width: screen?.width ?? 0, height: screen?.height ?? 0 };
  }

  textObjectAt(project: Project, time: number, x: number, y: number): SceneObject | undefined {
    return evaluateScene(project, time)
      .reverse()
      .find((object) => {
        if (object.kind !== 'text' || !object.visible || object.opacity <= 0) return false;
        if (object.textPathTargetId) {
          const bounds = this.textPathScreenBounds(object.id);
          return (
            !!bounds &&
            x >= bounds.left - 8 &&
            x <= bounds.right + 8 &&
            y >= bounds.top - 8 &&
            y <= bounds.bottom + 8
          );
        }
        const bounds = this.getObjectScreenBounds(object);
        return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
      });
  }

  textPathScreenBounds(id: string): { left: number; top: number; right: number; bottom: number } | undefined {
    const glyphs = this.displayObjects.get(id)?.textPathGlyphs ?? [];
    const visibleBounds = glyphs
      .filter((glyph) => glyph.container.visible)
      .map((glyph) => glyph.container.getBounds());
    if (visibleBounds.length === 0) return undefined;
    return {
      left: Math.min(...visibleBounds.map((bounds) => bounds.x)),
      top: Math.min(...visibleBounds.map((bounds) => bounds.y)),
      right: Math.max(...visibleBounds.map((bounds) => bounds.x + bounds.width)),
      bottom: Math.max(...visibleBounds.map((bounds) => bounds.y + bounds.height)),
    };
  }

  getObjectScreenCorners(object: SceneObject): Array<{ x: number; y: number }> {
    return this.getCorners(object).map((point) => ({ ...point }));
  }

  getObjectPivotScreenPoint(object: SceneObject): { x: number; y: number } {
    return this.pivotScreenPoint(object);
  }

  visibleGeometryPoints(): Array<{ id: string; objectId: string; x: number; y: number }> {
    return this.currentScene
      .filter((object) => object.visible && object.kind !== 'group')
      .flatMap((object) =>
        (object.geometryPoints ?? []).map((point) => {
          const world = localPointToWorld(object, point);
          return {
            id: point.id,
            objectId: object.id,
            x: this.root.position.x + world.x * this.zoom,
            y: this.root.position.y + world.y * this.zoom,
          };
        }),
      );
  }

  collectiveBounds(
    objects: readonly SceneObject[],
  ): { left: number; top: number; right: number; bottom: number } | undefined {
    const visible = objects.filter((object) => object.visible);
    if (visible.length === 0) return undefined;
    const bounds = visible.map((object) => this.getObjectScreenBounds(object));
    return {
      left: Math.min(...bounds.map((bound) => bound.left)),
      top: Math.min(...bounds.map((bound) => bound.top)),
      right: Math.max(...bounds.map((bound) => bound.right)),
      bottom: Math.max(...bounds.map((bound) => bound.bottom)),
    };
  }

  collectiveHandleAt(
    objects: readonly SceneObject[],
    screenX: number,
    screenY: number,
  ): SelectionHandle | undefined {
    const bounds = this.collectiveBounds(objects);
    if (!bounds) return undefined;
    const handles = this.collectiveHandles(bounds);
    return (Object.entries(handles) as [SelectionHandle, { x: number; y: number }][])
      .filter(([kind]) => ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'rotate'].includes(kind))
      .find(([, point]) => Math.hypot(point.x - screenX, point.y - screenY) <= 10)?.[0];
  }

  setPivotEditing(editing: boolean): void {
    this.pivotEditing = editing;
  }

  setPointEditing(editing: boolean): void {
    this.pointEditing = editing;
  }

  geometryPointHandleAt(
    project: Project,
    time: number,
    id: string,
    screenX: number,
    screenY: number,
    preferredPointId?: string | null,
  ): string | undefined {
    const object = evaluateScene(project, time).find((item) => item.id === id && item.visible);
    if (!object || !hasEditableGeometryPoints(object)) return undefined;
    const hits = (object.geometryPoints ?? []).filter((point) => {
      const world = localPointToWorld(object, point);
      return (
        Math.hypot(
          this.root.x + world.x * this.zoom - screenX,
          this.root.y + world.y * this.zoom - screenY,
        ) <= 12
      );
    });
    return hits.find((point) => point.id === preferredPointId)?.id ?? hits[0]?.id;
  }

  geometryTangentHandleAt(
    project: Project,
    time: number,
    id: string,
    pointId: string,
    screenX: number,
    screenY: number,
  ): { pointId: string; handleId: string; property: 'incomingTangent' | 'outgoingTangent' } | undefined {
    const object = evaluateScene(project, time).find((item) => item.id === id && item.visible);
    if (object?.kind !== 'bezier') return undefined;
    const point = object.geometryPoints?.find((item) => item.id === pointId);
    if (!point) return undefined;
    for (const [property, tangent] of [
      ['incomingTangent', point.incomingTangent],
      ['outgoingTangent', point.outgoingTangent],
    ] as const) {
      if (!tangent) continue;
      const handle = localPointToWorld(object, { x: point.x + tangent.x, y: point.y + tangent.y });
      const x = this.root.x + handle.x * this.zoom;
      const y = this.root.y + handle.y * this.zoom;
      if (Math.hypot(x - screenX, y - screenY) <= 10) return { pointId, handleId: tangent.id, property };
    }
    return undefined;
  }

  geometrySegmentAt(
    project: Project,
    time: number,
    id: string,
    screenX: number,
    screenY: number,
  ): { startPointId: string; endPointId: string; progress: number } | undefined {
    const object = evaluateScene(project, time).find((item) => item.id === id && item.visible);
    if (
      (object?.kind !== 'polyline' && object?.kind !== 'bezier' && object?.kind !== 'polygon') ||
      (object.geometryPoints?.length ?? 0) < 2
    )
      return undefined;
    const points = object.geometryPoints!;
    let nearest: { startPointId: string; endPointId: string; progress: number; distance: number } | undefined;
    const segments =
      object.kind === 'bezier'
        ? sampleBezierSegments(points)
        : object.kind === 'polygon'
          ? closedLinearSegments(points)
          : linearSegments(points);
    for (const segment of segments) {
      const start = localPointToWorld(object, segment.start);
      const end = localPointToWorld(object, segment.end);
      const startX = this.root.x + start.x * this.zoom;
      const startY = this.root.y + start.y * this.zoom;
      const endX = this.root.x + end.x * this.zoom;
      const endY = this.root.y + end.y * this.zoom;
      const dx = endX - startX;
      const dy = endY - startY;
      const lengthSquared = dx * dx + dy * dy;
      const progress =
        lengthSquared > 0
          ? Math.max(0, Math.min(1, ((screenX - startX) * dx + (screenY - startY) * dy) / lengthSquared))
          : 0;
      const distance = Math.hypot(startX + dx * progress - screenX, startY + dy * progress - screenY);
      if (distance > 10 || (nearest && distance >= nearest.distance)) continue;
      nearest = {
        startPointId: segment.startPointId,
        endPointId: segment.endPointId,
        progress: segment.progressStart + (segment.progressEnd - segment.progressStart) * progress,
        distance,
      };
    }
    if (!nearest) return undefined;
    return { startPointId: nearest.startPointId, endPointId: nearest.endPointId, progress: nearest.progress };
  }

  setDrawingPreview(preview: DrawingPreview | undefined): void {
    this.drawingPreview = preview;
  }

  render(
    project: Project,
    time: number,
    selectedGeometryPointId: string | null = null,
    playbackIntervalMs = 0,
  ): void {
    if (!this.app) return;
    const measure = this.performanceEnabled && playbackIntervalMs > 0;
    let evaluationMs = 0;
    let geometryMs = 0;
    let textMs = 0;
    let created = 0;
    let destroyed = 0;
    let hierarchyChanges = 0;
    let visibleCount = 0;
    let geometryRebuilds = 0;
    const evaluatedAt = measure ? performance.now() : 0;
    const evaluated = evaluateScene(project, time);
    if (measure) evaluationMs = performance.now() - evaluatedAt;
    this.currentScene = evaluated;
    const activeIds = new Set(
      evaluated.filter((object) => object.kind !== 'empty').map((object) => object.id),
    );

    for (const [id, record] of this.displayObjects) {
      if (activeIds.has(id)) continue;
      record.container.destroy({ children: true });
      this.displayObjects.delete(id);
      if (measure) destroyed++;
    }

    this.updateCompositionBackground(project);
    this.drawGrid();
    const renderedRecords: DisplayRecord[] = [];
    for (const object of evaluated) {
      if (!object.visible || object.kind === 'empty' || object.kind === 'group') continue;
      if (measure) visibleCount++;
      const previousRecord = measure ? this.displayObjects.get(object.id) : undefined;
      const recordNeedsReplacement =
        measure &&
        previousRecord !== undefined &&
        (previousRecord.kind !== object.kind ||
          (object.kind === 'image' && previousRecord.imageSrc !== object.src));
      const record = this.getRecord(object);
      if (!record) continue;
      if (measure && (!previousRecord || recordNeedsReplacement)) created++;
      if (measure && recordNeedsReplacement) destroyed++;
      const outsideEditingContext =
        this.editingGroupId !== null &&
        object.id !== this.editingGroupId &&
        !this.isDescendantOf(object, this.editingGroupId);
      const updateStarted = measure ? performance.now() : 0;
      const displayedObject =
        object.id === this.textEditingObjectId ? { ...object, textProgress: 100 } : object;
      this.updateDisplayObject(
        record,
        outsideEditingContext
          ? { ...displayedObject, opacity: displayedObject.opacity * 0.25 }
          : displayedObject,
      );
      renderedRecords.push(record);
      if (measure) {
        const updateMs = performance.now() - updateStarted;
        // These include the renderer's property synchronization for each corresponding display kind.
        if (record.graphic) {
          geometryMs += updateMs;
          geometryRebuilds++;
        }
        if (record.text) textMs += updateMs;
      }
    }
    // The evaluator supplies hierarchy-local stacking order; keep Pixi children stable until that order changes.
    const orderChanged =
      this.objectsLayer.children.length !== renderedRecords.length ||
      this.objectsLayer.children.some((child, index) => child !== renderedRecords[index]?.container);
    if (orderChanged) {
      const previousCount = this.objectsLayer.children.length;
      this.objectsLayer.removeChildren();
      for (const record of renderedRecords) this.objectsLayer.addChild(record.container);
      if (measure) hierarchyChanges += previousCount + renderedRecords.length;
    }
    const overlayStarted = measure ? performance.now() : 0;
    const selectedSet = new Set(this.selectedIds);
    const selected = evaluated.filter(
      (object) => selectedSet.has(object.id) && !this.hasSelectedAncestor(object, selectedSet),
    );
    if (this.textEditingObjectId) this.drawSelection(undefined, null);
    else if (selected.length > 1 || selected[0]?.kind === 'group') this.drawCollectiveSelection(selected);
    else this.drawSelection(selected[0]?.visible ? selected[0] : undefined, selectedGeometryPointId);
    const selectedPathId =
      selected.find((object) => object.pathTargetId)?.pathTargetId ??
      selected.find((object) => object.textPathTargetId)?.textPathTargetId;
    this.drawPathSelectionOverlay(this.pathSelectionHoverId ?? selectedPathId ?? null);
    this.drawSelectionMarquee();
    this.drawDrawingPreview();
    this.drawPrecisionGuides();
    const overlayMs = measure ? performance.now() - overlayStarted : 0;
    const renderStarted = measure ? performance.now() : 0;
    this.app.renderer.render(this.app.stage);
    if (measure && this.performanceRecorder) {
      const renderCpuMs = performance.now() - renderStarted;
      let objectCount = 0;
      let groupCount = 0;
      let animatedCount = 0;
      for (const object of project.objects) {
        if (object.kind === 'empty') continue;
        objectCount++;
        if (object.kind === 'group') groupCount++;
        if (project.actions.some((action) => action.target === object.id)) animatedCount++;
      }
      this.performanceRecorder(
        {
          intervalMs: playbackIntervalMs,
          evaluationMs,
          synchronizationMs: Math.max(0, renderStarted - evaluatedAt - evaluationMs - overlayMs),
          geometryMs,
          textMs,
          renderCpuMs,
          overlayMs,
          angularTimelineMs: 0,
          objectCount,
          visibleCount,
          animatedCount,
          groupCount,
          created,
          destroyed,
          geometryRebuilds,
          hierarchyChanges,
          compositionTime: time,
        },
        project.fps,
      );
    }
  }

  private drawGrid(): void {
    this.gridOverlay.clear();
    if (!this.gridVisible || !Number.isFinite(this.gridSpacing) || this.gridSpacing <= 0) return;
    const spacingOnScreen = this.gridSpacing * this.zoom;
    const stride = spacingOnScreen < 4 ? Math.ceil(4 / spacingOnScreen) : 1;
    const step = this.gridSpacing * stride;
    const alpha = Math.min(0.46, Math.max(0.3, 0.36 / Math.sqrt(stride)));
    const screen = this.app?.renderer.screen;
    if (!screen) return;
    const left = -this.root.position.x / this.zoom;
    const right = (screen.width - this.root.position.x) / this.zoom;
    const top = -this.root.position.y / this.zoom;
    const bottom = (screen.height - this.root.position.y) / this.zoom;
    const firstX = Math.ceil(left / step) * step;
    const firstY = Math.ceil(top / step) * step;
    for (let x = firstX; x <= right; x += step) {
      this.gridOverlay.moveTo(x, top).lineTo(x, bottom);
    }
    for (let y = firstY; y <= bottom; y += step) {
      this.gridOverlay.moveTo(left, y).lineTo(right, y);
    }
    this.gridOverlay.stroke({ color: 0xffb347, alpha, width: 1 / this.zoom });
  }

  private drawPrecisionGuides(): void {
    this.precisionOverlay.clear();
    const screen = this.app?.renderer.screen;
    if (!screen) return;
    for (const guide of this.manualGuides) {
      const position =
        (guide.orientation === 'vertical' ? this.root.position.x : this.root.position.y) +
        guide.position * this.zoom;
      if (guide.orientation === 'vertical') {
        this.precisionOverlay.moveTo(position, 0).lineTo(position, screen.height);
      } else {
        this.precisionOverlay.moveTo(0, position).lineTo(screen.width, position);
      }
      this.precisionOverlay.stroke({
        color: guide.id === this.selectedManualGuideId ? 0xffd166 : 0x48d7df,
        alpha: 0.95,
        width: guide.id === this.selectedManualGuideId ? 2 : 1.5,
      });
    }
    for (const guide of this.smartGuideLines) {
      this.precisionOverlay.moveTo(guide.x1, guide.y1).lineTo(guide.x2, guide.y2);
    }
    if (this.smartGuideLines.length) {
      this.precisionOverlay.stroke({ color: 0x35d7cf, alpha: 0.9, width: 1.25 });
    }
  }

  async exportFrames(project: Project, frameCount: number): Promise<string[]> {
    if (!Number.isInteger(frameCount) || frameCount < 0)
      throw new Error('Frame count must be a non-negative integer.');
    return this.exportFramesAtTimes(
      project,
      Array.from({ length: frameCount }, (_, index) => index / project.fps),
    );
  }

  async exportFramesAtTimes(project: Project, times: readonly number[]): Promise<string[]> {
    if (times.some((time) => !Number.isFinite(time) || time < 0 || time > project.duration)) {
      throw new Error('Preview times must fall within the composition duration.');
    }
    await this.prepareImages(project);
    await prepareTextFonts(project);
    const canvas = document.createElement('canvas');
    const exportApp = new Application();
    await exportApp.init({
      canvas,
      width: project.width,
      height: project.height,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: 1,
    });
    const exportRoot = new Container();
    const sceneBackground = new Graphics();
    exportApp.stage.addChild(exportRoot);
    const records = new Map<string, DisplayRecord>();
    const frames: string[] = [];

    try {
      for (const time of times) {
        const evaluated = evaluateScene(project, time);
        exportRoot.removeChildren();
        sceneBackground.clear();
        if (project.backgroundColor) {
          sceneBackground
            .rect(0, 0, project.width, project.height)
            .fill({ color: Number.parseInt(project.backgroundColor.slice(1), 16) });
        }
        exportRoot.addChild(sceneBackground);
        for (const object of evaluated) {
          if (!object.visible || object.kind === 'empty' || object.kind === 'group') continue;
          let record = records.get(object.id);
          if (
            !record ||
            record.kind !== object.kind ||
            (object.kind === 'image' && record.imageSrc !== object.src)
          ) {
            record?.container.destroy({ children: true });
            record = this.createRecord(object);
            if (record) records.set(object.id, record);
          }
          if (!record) continue;
          this.updateDisplayObject(record, object, evaluated);
          exportRoot.addChild(record.container);
        }
        exportApp.renderer.render(exportApp.stage);
        const extracted = await exportApp.renderer.extract.canvas({
          target: exportApp.stage,
          frame: new Rectangle(0, 0, project.width, project.height),
          clearColor: [0, 0, 0, 0],
        });
        frames.push(await canvasToDataUrl(extracted));
      }
    } finally {
      exportApp.destroy({ removeView: true }, { children: true });
    }
    return frames;
  }

  /** Creates an isolated output renderer that shares the deterministic scene evaluator. */
  async createVideoFrameSession(
    project: Project,
    width: number,
    height: number,
    outputBackground: string | null,
  ): Promise<VideoFrameSession> {
    await this.prepareImages(project);
    await prepareTextFonts(project);
    const exportApp = new Application();
    const canvas = document.createElement('canvas');
    await exportApp.init({
      canvas,
      width,
      height,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: 1,
    });
    const outputBackgroundGraphic = new Graphics();
    const exportRoot = new Container();
    const sceneBackground = new Graphics();
    const scale = Math.min(width / project.width, height / project.height);
    exportRoot.scale.set(scale);
    exportRoot.position.set((width - project.width * scale) / 2, (height - project.height * scale) / 2);
    if (outputBackground) {
      outputBackgroundGraphic
        .rect(0, 0, width, height)
        .fill({ color: Number.parseInt(outputBackground.slice(1), 16) });
      exportApp.stage.addChild(outputBackgroundGraphic);
    }
    exportApp.stage.addChild(exportRoot);
    const records = new Map<string, DisplayRecord>();
    let destroyed = false;

    return {
      render: async (time: number) => {
        if (destroyed) throw new Error('Video frame session has already been released.');
        const evaluated = evaluateScene(project, time);
        const activeIds = new Set(project.objects.map((object) => object.id));
        for (const [id, record] of records) {
          if (activeIds.has(id)) continue;
          record.container.destroy({ children: true });
          records.delete(id);
        }
        exportRoot.removeChildren();
        sceneBackground.clear();
        if (project.backgroundColor) {
          sceneBackground
            .rect(0, 0, project.width, project.height)
            .fill({ color: Number.parseInt(project.backgroundColor.slice(1), 16) });
        }
        exportRoot.addChild(sceneBackground);
        for (const object of evaluated) {
          if (!object.visible || object.kind === 'empty' || object.kind === 'group') continue;
          let record = records.get(object.id);
          if (
            !record ||
            record.kind !== object.kind ||
            (object.kind === 'image' && record.imageSrc !== object.src)
          ) {
            record?.container.destroy({ children: true });
            record = this.createRecord(object);
            if (record) records.set(object.id, record);
          }
          if (!record) continue;
          this.updateDisplayObject(record, object, evaluated);
          exportRoot.addChild(record.container);
        }
        exportApp.renderer.render(exportApp.stage);
        const extracted = exportApp.renderer.extract.pixels({
          target: exportApp.stage,
          frame: new Rectangle(0, 0, width, height),
          clearColor: [0, 0, 0, 0],
        });
        return new Uint8Array(extracted.pixels);
      },
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        exportApp.destroy({ removeView: true }, { children: true });
      },
    };
  }

  pickObject(
    project: Project,
    time: number,
    screenX: number,
    screenY: number,
    eligible?: (object: SceneObject) => boolean,
  ): SceneObject | undefined {
    const pointX = (screenX - this.root.x) / this.zoom;
    const pointY = (screenY - this.root.y) / this.zoom;

    return evaluateScene(project, time)
      .reverse()
      .find((object) => {
        if (eligible && !eligible(object)) return false;
        if (
          !object.visible ||
          object.kind === 'empty' ||
          object.kind === 'group' ||
          object.opacity <= 0 ||
          object.scaleX === 0 ||
          object.scaleY === 0
        )
          return false;
        const local = worldPointToLocal(object, { x: pointX, y: pointY });
        if (
          (object.kind === 'line' || object.kind === 'polyline' || object.kind === 'bezier') &&
          object.geometryPoints?.length
        ) {
          const localPath =
            object.kind === 'bezier' ? sampleBezierPath(object.geometryPoints) : localGeometryPoints(object);
          const worldPath = localPath.map((point) => localPointToWorld(object, point));
          const tolerance = Math.max(7 / this.zoom, (object.strokeWidth ?? 2) / 2);
          return distanceToPolyline({ x: pointX, y: pointY }, worldPath) <= tolerance;
        }
        if (object.kind === 'arrow' && object.geometryPoints?.length) {
          const points = localGeometryPoints(object);
          const head = arrowHeadPoints(points, object.strokeWidth ?? 2);
          if (head.length && pointInPolygon(local, head)) return true;
          return (
            distanceToPolyline(
              { x: pointX, y: pointY },
              points.map((point) => localPointToWorld(object, point)),
            ) <= Math.max(7 / this.zoom, (object.strokeWidth ?? 2) / 2)
          );
        }
        if (object.kind === 'triangle') {
          const points = object.geometryPoints?.length
            ? localGeometryPoints(object)
            : defaultTriangle(object);
          return pointInPolygon(local, points);
        }
        if (object.kind === 'polygon' && object.geometryPoints?.length) {
          const points = localGeometryPoints(object);
          const closedPath = [...points, points[0]!];
          return (
            pointInPolygon(local, points) ||
            distanceToPolyline(
              { x: pointX, y: pointY },
              closedPath.map((point) => localPointToWorld(object, point)),
            ) <= Math.max(7 / this.zoom, (object.strokeWidth ?? 2) / 2)
          );
        }
        if (object.kind === 'circle') {
          const normalizedX = (local.x - object.width / 2) / Math.max(object.width / 2, 1e-6);
          const normalizedY = (local.y - object.height / 2) / Math.max(object.height / 2, 1e-6);
          return normalizedX * normalizedX + normalizedY * normalizedY <= 1;
        }
        return local.x >= 0 && local.x <= object.width && local.y >= 0 && local.y <= object.height;
      });
  }

  pivotHandleAt(project: Project, time: number, id: string, screenX: number, screenY: number): boolean {
    const object = evaluateScene(project, time).find((item) => item.id === id && item.visible);
    if (!object) return false;
    const point = this.pivotScreenPoint(object);
    return Math.hypot(point.x - screenX, point.y - screenY) <= 11;
  }

  pivotScreenPoint(object: SceneObject): { x: number; y: number } {
    const point = pivotWorld(object);
    return { x: this.root.x + point.x * this.zoom, y: this.root.y + point.y * this.zoom };
  }

  selectionHandleAt(
    project: Project,
    time: number,
    id: string,
    screenX: number,
    screenY: number,
  ): SelectionHandle | undefined {
    const object = evaluateScene(project, time).find((item) => item.id === id && item.visible);
    if (!object) return undefined;
    const handles = this.getSelectionHandles(object);
    return (Object.entries(handles) as [SelectionHandle, { x: number; y: number }][]).find(
      ([, point]) => Math.hypot(point.x - screenX, point.y - screenY) <= 9,
    )?.[0];
  }

  get viewOffset(): { x: number; y: number } {
    return { x: this.root.x, y: this.root.y };
  }

  get scale(): number {
    return this.zoom;
  }

  async extractFrame(): Promise<HTMLCanvasElement> {
    if (!this.app) throw new Error('Pixi renderer has not been initialized.');
    const wasVisible = this.selectionOverlay.visible;
    const wasMarqueeVisible = this.marqueeOverlay.visible;
    const pointLabelVisibility = new Map(
      [...this.pointLabels].map(([id, label]) => [id, label.visible] as const),
    );
    this.selectionOverlay.visible = false;
    this.marqueeOverlay.visible = false;
    this.pointLabels.forEach((label) => (label.visible = false));
    try {
      return (await this.app.renderer.extract.canvas({ target: this.app.stage })) as HTMLCanvasElement;
    } finally {
      this.selectionOverlay.visible = wasVisible;
      this.marqueeOverlay.visible = wasMarqueeVisible;
      this.pointLabels.forEach((label, id) => (label.visible = pointLabelVisibility.get(id) ?? false));
      this.app.renderer.render(this.app.stage);
    }
  }

  destroy(): void {
    if (this.performanceEnabled) this.app?.ticker?.remove(this.countTickerCallback);
    this.performanceEnabled = false;
    this.performanceRecorder = undefined;
    this.pointLabels.forEach((label) => label.destroy());
    this.pointLabels.clear();
    this.app?.destroy(true);
    this.app = undefined;
    this.displayObjects.clear();
    const sources = [...this.loadedTextures.keys()];
    this.loadedTextures.clear();
    this.textureLoads.clear();
    void Promise.allSettled(sources.map((source) => Assets.unload(source)));
  }

  private getRecord(object: SceneObject): DisplayRecord | undefined {
    const existing = this.displayObjects.get(object.id);
    if (existing?.kind === object.kind && (object.kind !== 'image' || existing.imageSrc === object.src))
      return existing;
    if (existing) existing.container.destroy({ children: true });

    const record = this.createRecord(object);
    if (record) this.displayObjects.set(object.id, record);
    return record;
  }

  private updateCompositionBackground(project: Project): void {
    this.compositionBackground.clear();
    if (project.backgroundColor) {
      this.compositionBackground
        .rect(0, 0, project.width, project.height)
        .fill({ color: Number.parseInt(project.backgroundColor.slice(1), 16) });
    }
  }

  private createRecord(object: SceneObject): DisplayRecord | undefined {
    const container = new Container();
    const record: DisplayRecord = { kind: object.kind, container };
    if (object.kind === 'text') {
      record.text = new PixiText({ text: object.text, style: this.createTextStyle(object) });
      record.text.anchor.set(0.5);
      container.addChild(record.text);
    } else if (object.kind === 'image') {
      const texture = object.src ? this.loadedTextures.get(object.src) : undefined;
      if (!texture) return undefined;
      record.sprite = new Sprite(texture);
      // Shapes and selection bounds use a top-left local origin; keep the sprite in that same frame.
      record.sprite.anchor.set(0, 0);
      record.imageSrc = object.src;
      container.addChild(record.sprite);
    } else {
      record.graphic = new Graphics();
      container.addChild(record.graphic);
    }
    return record;
  }

  private updateDisplayObject(
    record: DisplayRecord,
    object: SceneObject,
    evaluatedScene: readonly SceneObject[] = this.currentScene,
  ): void {
    const { container } = record;
    const pivot = pivotLocal(object);
    const position = pivotWorld(object);
    container.x = position.x;
    container.y = position.y;
    container.pivot.set(pivot.x, pivot.y);
    container.scale.set(object.scaleX, object.scaleY);
    container.rotation = (object.rotation * Math.PI) / 180;
    container.alpha = object.opacity;

    if (record.text) {
      if (record.text.text !== object.text) record.text.text = object.text;
      const styleKey = JSON.stringify([
        object.fontFamily || 'Arial',
        Math.max(18, object.height * 0.58),
        object.color,
        object.width,
      ]);
      if (record.textStyleKey !== styleKey) {
        record.text.style = this.createTextStyle(object);
        record.textStyleKey = styleKey;
        this.clearTextUnits(record);
        this.clearTextPathGlyphs(record);
      }
      record.text.position.set(object.width / 2, object.height / 2);
      const pathSupport = object.textPathTargetId
        ? evaluatedScene.find((item) => item.id === object.textPathTargetId)
        : undefined;
      if (pathSupport && isPathSupport(pathSupport) && this.updateTextPath(record, object, pathSupport)) {
        record.text.visible = false;
        return;
      }
      this.clearTextPathGlyphs(record);
      this.updateTextUnits(record, object);
      if (object.id === this.textEditingObjectId) record.text.visible = false;
    } else if (record.sprite) {
      record.sprite.width = object.width;
      record.sprite.height = object.height;
    } else if (record.graphic) {
      this.drawVectorShape(record.graphic, object);
    }
  }

  private drawVectorShape(graphic: Graphics, object: SceneObject): void {
    graphic.clear();
    const closed =
      object.kind === 'rect' ||
      object.kind === 'circle' ||
      object.kind === 'triangle' ||
      object.kind === 'polygon';
    const fillEnabled = object.fillEnabled ?? closed;
    const fillColor = object.fillColor ?? object.color;
    const strokeEnabled =
      object.strokeEnabled ??
      (object.kind === 'line' ||
        object.kind === 'polyline' ||
        object.kind === 'bezier' ||
        object.kind === 'arrow');
    const strokeColor = object.strokeColor ?? object.color;
    const strokeWidth = object.strokeWidth ?? 2;

    const strokeProgress = Math.max(0, Math.min(100, object.strokeProgress ?? 100));
    const strokeDirection = object.strokeDirection ?? 'normal';
    if (object.kind === 'line' && !object.geometryPoints && strokeProgress === 100) {
      graphic
        .roundRect(0, 0, object.width, object.height, Math.min(object.width, object.height) / 2)
        .fill(object.color);
      return;
    }

    let path: DrawingPoint[];
    if (object.kind === 'rect') {
      path = [
        { x: 0, y: 0 },
        { x: object.width, y: 0 },
        { x: object.width, y: object.height },
        { x: 0, y: object.height },
      ];
      if (fillEnabled) {
        if (object.fillEnabled === undefined)
          graphic.roundRect(0, 0, object.width, object.height, 16).fill(fillColor);
        else graphic.rect(0, 0, object.width, object.height).fill(fillColor);
      }
    } else if (object.kind === 'circle') {
      path = ellipsePoints(object.width, object.height);
      if (fillEnabled)
        graphic
          .ellipse(object.width / 2, object.height / 2, object.width / 2, object.height / 2)
          .fill(fillColor);
    } else if (object.kind === 'triangle') {
      path = object.geometryPoints?.length ? localGeometryPoints(object) : defaultTriangle(object);
      if (fillEnabled && path.length >= 3) fillPolygon(graphic, path, fillColor);
    } else if (object.kind === 'polygon') {
      path = localGeometryPoints(object);
      if (fillEnabled && path.length >= 3) fillPolygon(graphic, path, fillColor);
    } else {
      path = object.geometryPoints?.length
        ? object.kind === 'bezier'
          ? sampleBezierPath(object.geometryPoints)
          : localGeometryPoints(object)
        : [
            object.kind === 'line' && !object.geometryPoints && object.width === 0
              ? { x: 0, y: 0 }
              : { x: 0, y: object.height / 2 },
            object.kind === 'line' && !object.geometryPoints && object.width === 0
              ? { x: 0, y: object.height }
              : { x: object.width, y: object.height / 2 },
          ];
    }

    if (strokeEnabled && strokeWidth > 0) {
      const strokePath =
        strokeProgress < 100
          ? visibleStrokePath(
              object.kind === 'circle'
                ? ellipsePoints(object.width, object.height, 256)
                : object.kind === 'bezier' && object.geometryPoints?.length
                  ? sampleBezierPath(object.geometryPoints, 96)
                  : path,
              strokeProgress,
              strokeDirection,
              closed,
            )
          : path;
      this.drawStyledStroke(
        graphic,
        strokePath,
        strokeProgress >= 100 && closed,
        strokeColor,
        strokeWidth,
        object.strokeStyle ?? 'solid',
        object.kind === 'polyline' || object.kind === 'bezier' || object.kind === 'polygon',
        true,
      );
      if (object.kind === 'arrow' && strokeProgress > 0 && strokeEnabled) {
        const head =
          strokeProgress >= 100
            ? arrowHeadPoints(path, strokeWidth)
            : progressiveArrowHead(strokePath, strokeWidth, strokeDirection);
        if (head.length) fillPolygon(graphic, head, strokeColor);
      }
    }
  }

  private drawStyledStroke(
    graphic: Graphics,
    points: readonly DrawingPoint[],
    closed: boolean,
    color: string,
    width: number,
    style: 'solid' | 'dashed' | 'dotted',
    roundedPath = false,
    continuousPattern = roundedPath,
  ): void {
    if (points.length < 2) return;
    const edges = points.slice(1).map((point, index) => [points[index]!, point] as const);
    if (closed) edges.push([points.at(-1)!, points[0]!] as const);
    if (style === 'solid') {
      graphic.moveTo(points[0]!.x, points[0]!.y);
      for (const point of points.slice(1)) graphic.lineTo(point.x, point.y);
      if (closed) graphic.closePath();
      graphic.stroke({ color, width, ...(roundedPath ? { join: 'round', cap: 'round' } : {}) });
      return;
    }

    let pathDistance = 0;
    for (const [start, end] of edges) {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (length <= 1e-8) continue;
      const interval = style === 'dotted' ? Math.max(width * 2.4, 2) : Math.max(width * 5, 6);
      const segmentLength = style === 'dotted' ? 0 : Math.max(width * 3, 4);
      if (continuousPattern) {
        if (style === 'dotted') {
          const firstDot = Math.ceil(pathDistance / interval);
          const lastDot = Math.floor((pathDistance + length) / interval);
          for (let dot = firstDot; dot <= lastDot; dot += 1) {
            const distance = dot * interval - pathDistance;
            if (pathDistance > 0 && distance <= 1e-8) continue;
            const ratio = distance / length;
            graphic.circle(start.x + dx * ratio, start.y + dy * ratio, width / 2).fill(color);
          }
        } else {
          const firstDash = Math.floor(pathDistance / interval);
          const lastDash = Math.floor((pathDistance + length) / interval);
          for (let dash = firstDash; dash <= lastDash; dash += 1) {
            const dashStart = dash * interval - pathDistance;
            const dashEnd = dashStart + segmentLength;
            const segmentStart = Math.max(0, dashStart);
            const segmentEnd = Math.min(length, dashEnd);
            if (segmentEnd - segmentStart <= 1e-8) continue;
            graphic
              .moveTo(start.x + dx * (segmentStart / length), start.y + dy * (segmentStart / length))
              .lineTo(start.x + dx * (segmentEnd / length), start.y + dy * (segmentEnd / length));
          }
        }
        pathDistance += length;
        continue;
      }
      for (let distance = 0; distance <= length; distance += interval) {
        const ratio = Math.min(1, distance / length);
        const x = start.x + dx * ratio;
        const y = start.y + dy * ratio;
        if (style === 'dotted') {
          graphic.circle(x, y, width / 2).fill(color);
        } else {
          const endRatio = Math.min(1, (distance + segmentLength) / length);
          graphic.moveTo(x, y).lineTo(start.x + dx * endRatio, start.y + dy * endRatio);
        }
      }
    }
    if (style === 'dashed') graphic.stroke({ color, width, ...(roundedPath ? { cap: 'round' } : {}) });
  }

  private drawDrawingPreview(): void {
    const preview = this.drawingPreview;
    this.drawingOverlay.clear();
    if (!preview) return;
    const toCanvas = (point: DrawingPoint) => ({
      x: this.root.x + point.x * this.zoom,
      y: this.root.y + point.y * this.zoom,
    });
    const placed = preview.placed.map(toCanvas);
    const cursor = preview.cursor ? toCanvas(preview.cursor) : undefined;
    if (preview.tool === 'rectangle' || preview.tool === 'ellipse') {
      const start = placed[0];
      if (start && cursor) {
        const left = Math.min(start.x, cursor.x);
        const top = Math.min(start.y, cursor.y);
        const width = Math.abs(cursor.x - start.x);
        const height = Math.abs(cursor.y - start.y);
        if (preview.tool === 'rectangle') {
          this.drawingOverlay.rect(left, top, width, height).fill({ color: 0xff9a42, alpha: 0.12 });
          this.drawPreviewStroke(
            [start, { x: cursor.x, y: start.y }, cursor, { x: start.x, y: cursor.y }],
            true,
          );
        } else {
          this.drawingOverlay
            .ellipse(left + width / 2, top + height / 2, width / 2, height / 2)
            .fill({ color: 0xff9a42, alpha: 0.12 });
          this.drawPreviewStroke(
            ellipsePoints(width, height).map((point) => ({ x: left + point.x, y: top + point.y })),
            true,
          );
        }
      }
    } else if (preview.tool === 'polyline') {
      const points = cursor ? [...placed, cursor] : placed;
      this.drawPreviewStroke(points, false);
    } else if (preview.tool === 'bezier') {
      const points = preview.cursor ? [...preview.placed, preview.cursor] : preview.placed;
      if (points.length >= 2)
        this.drawPreviewStroke(sampleBezierPath(initializePreviewBezierPoints(points)).map(toCanvas), false);
    } else if (preview.tool === 'polygon') {
      const first = placed[0];
      const path = cursor ? [...placed, cursor] : placed;
      if (first) {
        this.drawPreviewStroke([...path, first], false);
        if (path.length >= 3) {
          this.drawingOverlay.moveTo(path[0]!.x, path[0]!.y).lineTo(path[1]!.x, path[1]!.y);
          for (const point of path.slice(2)) this.drawingOverlay.lineTo(point.x, point.y);
          this.drawingOverlay.closePath().fill({ color: 0xff9a42, alpha: 0.12 });
        }
        this.drawingOverlay
          .circle(first.x, first.y, preview.closeReady ? 10 : 6)
          .fill({ color: preview.closeReady ? 0x45d6bd : 0xff9a42, alpha: 0.9 })
          .stroke({ color: 0xffffff, width: 1.5 });
      }
    } else if (preview.tool === 'triangle') {
      const points = cursor ? [...placed, cursor] : placed;
      if (points.length >= 3)
        this.drawingOverlay
          .moveTo(points[0]!.x, points[0]!.y)
          .lineTo(points[1]!.x, points[1]!.y)
          .lineTo(points[2]!.x, points[2]!.y)
          .closePath()
          .fill({ color: 0xff9a42, alpha: 0.12 });
      this.drawPreviewStroke(points, points.length >= 3);
    } else {
      const start = placed[0];
      if (start && cursor) {
        this.drawPreviewStroke([start, cursor], false);
        if (preview.tool === 'arrow') {
          const head = arrowHeadPoints([start, cursor], 2, 14);
          if (head.length) fillPolygon(this.drawingOverlay, head, '#ff9a42');
        }
      }
    }
    if (cursor) {
      this.drawingOverlay.moveTo(cursor.x - 8, cursor.y).lineTo(cursor.x + 8, cursor.y);
      this.drawingOverlay.moveTo(cursor.x, cursor.y - 8).lineTo(cursor.x, cursor.y + 8);
      this.drawingOverlay.stroke({ color: 0xff9a42, width: 1.5 });
    }
  }

  private drawPreviewStroke(points: readonly DrawingPoint[], closed: boolean): void {
    if (points.length < 2) return;
    const edges = points.slice(1).map((point, index) => [points[index]!, point] as const);
    if (closed) edges.push([points.at(-1)!, points[0]!] as const);
    for (const [start, end] of edges) {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      for (let distance = 0; distance < length; distance += 10) {
        const first = distance / length;
        const last = Math.min(1, (distance + 6) / length);
        this.drawingOverlay
          .moveTo(start.x + dx * first, start.y + dy * first)
          .lineTo(start.x + dx * last, start.y + dy * last);
      }
    }
    this.drawingOverlay.stroke({ color: 0xff9a42, width: 2 });
  }

  private createTextStyle(object: SceneObject): TextStyle {
    return new TextStyle({
      fontFamily: object.fontFamily || 'Arial',
      fontSize: Math.max(18, object.height * 0.58),
      fontWeight: '700',
      fill: object.color,
      align: 'center',
      wordWrap: true,
      wordWrapWidth: object.width,
    });
  }

  private updateTextUnits(record: DisplayRecord, object: SceneObject): void {
    const progress = Math.max(0, Math.min(100, object.textProgress ?? 100));
    const settings = { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation };
    if (progress === 100) {
      if (record.text) record.text.visible = true;
      for (const unit of record.textUnits ?? []) unit.container.visible = false;
      return;
    }
    if (!this.app || !record.text) return;
    const cacheKey = JSON.stringify([
      object.text,
      object.width,
      object.height,
      record.textStyleKey,
      settings.unit,
    ]);
    if (record.textUnitCacheKey !== cacheKey) {
      this.clearTextUnits(record);
      const style = record.text.style;
      const metrics = CanvasTextMetrics.measureText(object.text, style);
      const layouts = segmentTextUnits(metrics.lines, settings.unit);
      const lineHeight = metrics.lineHeight;
      const textLeft = (object.width - metrics.width) / 2;
      const textTop = (object.height - metrics.height) / 2;
      // Keep Pixi's complete shaped text for every unit; masks animate slices without reflowing neighbors.
      record.textUnits = layouts
        .map((layout) => {
          const segment = layout.segments[0];
          if (!segment) return undefined;
          const line = metrics.lines[segment.lineIndex] ?? '';
          const before = CanvasTextMetrics.measureText(
            line.slice(0, segment.start),
            style,
            undefined,
            false,
          ).width;
          const content = CanvasTextMetrics.measureText(
            line.slice(segment.start, segment.end),
            style,
            undefined,
            false,
          ).width;
          const lineWidth = metrics.lineWidths[segment.lineIndex] ?? metrics.width;
          const alignedLeft = textLeft + (metrics.width - lineWidth) / 2;
          const left = alignedLeft + before;
          const width = Math.max(content, Math.min(2, lineWidth - before));
          const top = textTop + segment.lineIndex * lineHeight;
          const centerX = left + width / 2;
          const centerY = top + lineHeight / 2;
          const container = new Container();
          container.position.set(centerX, centerY);
          const text = new PixiText({ text: object.text, style });
          text.anchor.set(0.5);
          text.position.set(object.width / 2 - centerX, object.height / 2 - centerY);
          const mask = new Graphics().rect(-width / 2, -lineHeight / 2, width, lineHeight).fill(0xffffff);
          container.addChild(text, mask);
          text.mask = mask;
          record.container.addChild(container);
          return { container, text, mask, centerX, centerY };
        })
        .filter((unit): unit is TextUnitDisplay => unit !== undefined);
      record.textUnitCacheKey = cacheKey;
    }
    record.text.visible = false;
    const units = record.textUnits ?? [];
    const ranks = textUnitRanks(units.length, settings.order, settings.randomSeed);
    units.forEach((unit, index) => {
      const overlap = settings.effect === 'reveal' ? 0 : settings.overlap;
      const unitProgress = textUnitProgress(progress, ranks[index] ?? index, units.length, overlap);
      unit.container.visible = unitProgress > 0;
      const eased = settings.effect === 'reveal' ? (unitProgress >= 1 ? 1 : 0) : unitProgress;
      const hidden = 1 - eased;
      unit.container.alpha = settings.effect === 'opacity' ? eased : hidden === 0 ? 1 : eased;
      unit.container.position.set(
        unit.centerX + (settings.effect === 'position' ? settings.offsetX * hidden : 0),
        unit.centerY + (settings.effect === 'position' ? settings.offsetY * hidden : 0),
      );
      const scale =
        settings.effect === 'scale' ? settings.scaleStart / 100 + eased * (1 - settings.scaleStart / 100) : 1;
      unit.container.scale.set(scale);
      unit.container.rotation =
        settings.effect === 'rotation' ? (settings.rotationStart * Math.PI * hidden) / 180 : 0;
    });
  }

  private updateTextPath(record: DisplayRecord, object: SceneObject, support: SceneObject): boolean {
    if (!record.text || /[\r\n]/u.test(object.text)) {
      record.textPathTooLong = false;
      return false;
    }
    const pathSampler = createFollowPathSampler(support);
    const pathLength = pathSampler?.length ?? 0;
    if (!pathSampler || pathLength <= 1e-8) {
      record.textPathTooLong = false;
      return false;
    }
    const settings = { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation };
    const cacheKey = JSON.stringify([object.text, record.textStyleKey, settings.unit]);
    if (record.textPathCacheKey !== cacheKey) {
      this.clearTextPathGlyphs(record);
      const style = record.text.style;
      const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(object.text)];
      const layouts = segmentTextUnits([object.text], settings.unit);
      const glyphUnits: number[] = [];
      const advances: Array<{ start: number; end: number }> = [];
      let previousAdvance = 0;
      for (const part of graphemes) {
        const end = part.index + part.segment.length;
        const measured = CanvasTextMetrics.measureText(
          object.text.slice(0, end),
          style,
          undefined,
          false,
        ).width;
        advances.push({ start: previousAdvance, end: measured });
        previousAdvance = measured;
        const layoutIndex = layouts.findIndex((layout) =>
          layout.segments.some((segment) => part.index < segment.end && end > segment.start),
        );
        const priorLayout = [...layouts.keys()]
          .reverse()
          .find((index) => layouts[index]!.segments.some((segment) => segment.end <= part.index));
        glyphUnits.push(layoutIndex >= 0 ? layoutIndex : (priorLayout ?? 0));
      }
      record.textPathGlyphs = graphemes.map((part, index) => {
        const container = new Container();
        const text = new PixiText({ text: part.segment, style });
        text.anchor.set(0.5);
        container.addChild(text);
        record.container.addChild(container);
        return {
          container,
          text,
          startAdvance: advances[index]!.start,
          endAdvance: advances[index]!.end,
          unitIndex: glyphUnits[index] ?? 0,
        };
      });
      record.textPathUnitCount = Math.max(1, layouts.length);
      record.textPathCacheKey = cacheKey;
    }

    const glyphs = record.textPathGlyphs ?? [];
    if (glyphs.length === 0) return false;
    const reverse = object.textPathReverse ?? false;
    const scaleX = Math.abs(object.scaleX);
    const textWidth =
      glyphs.at(-1)!.endAdvance * scaleX + (glyphs.length - 1) * (object.textPathSpacing ?? 0);
    record.textPathTooLong = isClosedPathSupport(support) && textWidth > pathLength + 1e-6;
    let anchorDistance: number;
    switch (object.textPathAlignment ?? 'center') {
      case 'start':
        anchorDistance = 0;
        break;
      case 'end':
        anchorDistance = pathLength - textWidth;
        break;
      default:
        anchorDistance = (pathLength - textWidth) / 2;
    }
    const offsetDistance = ((object.textPathOffset ?? 0) / 100) * pathLength;
    const distanceFromPath = object.textPathDistance ?? 0;
    const progress = Math.max(0, Math.min(100, object.textProgress ?? 100));
    const animation = { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation };
    const ranks = textUnitRanks(record.textPathUnitCount ?? 1, animation.order, animation.randomSeed);
    glyphs.forEach((glyph, index) => {
      const glyphCenter =
        ((glyph.startAdvance + glyph.endAdvance) / 2) * scaleX + index * (object.textPathSpacing ?? 0);
      const along = anchorDistance + offsetDistance + glyphCenter;
      const closed = isClosedPathSupport(support);
      if (!closed && (along < 0 || along > pathLength)) {
        glyph.container.visible = false;
        return;
      }
      const wrappedDistance = closed ? ((along % pathLength) + pathLength) % pathLength : along;
      const sample = pathSampler.sample((wrappedDistance / pathLength) * 100, reverse ? 'reverse' : 'normal');
      if (!sample) {
        glyph.container.visible = false;
        return;
      }
      const unitProgress = textUnitProgress(
        progress,
        ranks[glyph.unitIndex] ?? 0,
        record.textPathUnitCount ?? 1,
        animation.overlap,
      );
      const eased = animation.effect === 'reveal' ? (unitProgress >= 1 ? 1 : 0) : unitProgress;
      const hidden = 1 - eased;
      glyph.container.visible = unitProgress > 0;
      glyph.container.alpha = animation.effect === 'opacity' ? eased : 1;
      const normalX = -sample.tangentY;
      const normalY = sample.tangentX;
      const local = worldPointToLocal(object, {
        x: sample.x + normalX * distanceFromPath,
        y: sample.y + normalY * distanceFromPath,
      });
      glyph.container.position.set(
        local.x + (animation.effect === 'position' ? animation.offsetX * hidden : 0),
        local.y + (animation.effect === 'position' ? animation.offsetY * hidden : 0),
      );
      const scale =
        animation.effect === 'scale'
          ? animation.scaleStart / 100 + eased * (1 - animation.scaleStart / 100)
          : 1;
      glyph.container.scale.set(scale);
      const angle = Math.atan2(sample.tangentY, sample.tangentX);
      glyph.container.rotation =
        angle + (animation.effect === 'rotation' ? (animation.rotationStart * Math.PI * hidden) / 180 : 0);
    });
    return true;
  }

  private clearTextPathGlyphs(record: DisplayRecord): void {
    for (const glyph of record.textPathGlyphs ?? []) glyph.container.destroy({ children: true });
    record.textPathGlyphs = undefined;
    record.textPathCacheKey = undefined;
    record.textPathUnitCount = undefined;
    record.textPathTooLong = false;
  }

  isTextPathTooLong(objectId: string): boolean {
    return this.displayObjects.get(objectId)?.textPathTooLong ?? false;
  }

  private clearTextUnits(record: DisplayRecord): void {
    for (const unit of record.textUnits ?? []) {
      unit.text.mask = null;
      unit.container.destroy({ children: true });
    }
    record.textUnits = undefined;
    record.textUnitCacheKey = undefined;
  }

  private drawPathSelectionOverlay(pathId: string | null): void {
    this.pathSelectionOverlay.clear();
    const object = this.currentScene.find((item) => item.id === pathId);
    if (!object || !isPathSupport(object)) return;
    const points = pathPointsForObject(object).map((point) => {
      const world = localPointToWorld(object, point);
      return { x: this.root.x + world.x * this.zoom, y: this.root.y + world.y * this.zoom };
    });
    if (points.length < 2) return;
    if (isClosedPathSupport(object)) points.push(points[0]!);
    this.pathSelectionOverlay.setStrokeStyle({ color: 0x45d6bd, alpha: 0.95, width: 3 });
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1]!;
      const end = points[index]!;
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      if (length <= 1e-8) continue;
      for (let offset = 0; offset < length; offset += 12) {
        const dashEnd = Math.min(length, offset + 7);
        const firstRatio = offset / length;
        const lastRatio = dashEnd / length;
        this.pathSelectionOverlay
          .moveTo(start.x + (end.x - start.x) * firstRatio, start.y + (end.y - start.y) * firstRatio)
          .lineTo(start.x + (end.x - start.x) * lastRatio, start.y + (end.y - start.y) * lastRatio);
      }
    }
    this.pathSelectionOverlay.stroke();
  }

  private drawSelection(object?: SceneObject, selectedGeometryPointId: string | null = null): void {
    this.selectionOverlay.clear();
    this.pointLabels.forEach((label) => (label.visible = false));
    if (!object) return;
    if (object.kind === 'group') {
      this.drawCollectiveSelection([object]);
      return;
    }
    const corners = this.getCorners(object);
    this.selectionOverlay.moveTo(corners[0].x, corners[0].y);
    for (const corner of corners.slice(1)) this.selectionOverlay.lineTo(corner.x, corner.y);
    this.selectionOverlay.closePath().stroke({ color: 0xa18dff, width: 1 });
    if (this.pointEditing && hasEditableGeometryPoints(object)) {
      (object.geometryPoints ?? []).forEach((point, index) => {
        const world = localPointToWorld(object, point);
        const x = this.root.x + world.x * this.zoom;
        const y = this.root.y + world.y * this.zoom;
        if (object.kind === 'bezier' && point.id === selectedGeometryPointId) {
          this.drawTangentHandles(object, point);
        }
        this.selectionOverlay
          .circle(x, y, 7)
          .fill(point.id === selectedGeometryPointId ? 0x45d6bd : 0xffb454)
          .stroke({ color: 0x20202a, width: 2 });
        let label = this.pointLabels.get(point.id);
        if (!label) {
          label = new PixiText({
            text: geometryPointLabel(object, index),
            style: { fontFamily: 'Arial', fontSize: 12, fontWeight: 'bold', fill: 0xffffff },
          });
          this.pointLabels.set(point.id, label);
          this.app?.stage.addChild(label);
        }
        label.text = geometryPointLabel(object, index);
        label.position.set(x + 9, y - 10);
        label.visible = true;
      });
      return;
    }
    if (!this.pivotEditing) {
      for (const point of Object.values(this.getSelectionHandles(object))) {
        this.selectionOverlay
          .circle(point.x, point.y, 4)
          .fill(0xffffff)
          .stroke({ color: 0x806aff, width: 1 });
      }
    }
    const pivot = this.pivotScreenPoint(object);
    const color = this.pivotEditing ? 0xff8a26 : 0xffffff;
    this.selectionOverlay.circle(pivot.x, pivot.y, 7).fill(color).stroke({ color: 0x20202a, width: 2 });
    this.selectionOverlay.moveTo(pivot.x - 10, pivot.y).lineTo(pivot.x + 10, pivot.y);
    this.selectionOverlay.moveTo(pivot.x, pivot.y - 10).lineTo(pivot.x, pivot.y + 10);
    this.selectionOverlay.stroke({ color: this.pivotEditing ? 0xff8a26 : 0x806aff, width: 2 });
  }

  private drawCollectiveSelection(objects: readonly SceneObject[]): void {
    this.selectionOverlay.clear();
    this.pointLabels.forEach((label) => (label.visible = false));
    const visible = objects.filter((object) => object.visible);
    if (visible.length === 0) return;
    for (const object of visible) {
      if (object.kind === 'group') {
        const bounds = this.getObjectScreenBounds(object);
        this.selectionOverlay
          .rect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top)
          .stroke({ color: 0x45d6bd, width: 1, alpha: 0.65 });
        continue;
      }
      const corners = this.getCorners(object);
      this.selectionOverlay.moveTo(corners[0]!.x, corners[0]!.y);
      for (const corner of corners.slice(1)) this.selectionOverlay.lineTo(corner.x, corner.y);
      this.selectionOverlay.closePath().stroke({ color: 0x45d6bd, width: 1, alpha: 0.65 });
    }
    const bounds = this.collectiveBounds(visible);
    if (!bounds) return;
    const corners = [
      { x: bounds.left, y: bounds.top },
      { x: bounds.right, y: bounds.top },
      { x: bounds.right, y: bounds.bottom },
      { x: bounds.left, y: bounds.bottom },
    ];
    this.selectionOverlay.moveTo(corners[0]!.x, corners[0]!.y);
    for (const corner of corners.slice(1)) this.selectionOverlay.lineTo(corner.x, corner.y);
    this.selectionOverlay.closePath().stroke({ color: 0x45d6bd, width: 1.5 });
    if (this.pivotEditing && visible.length === 1 && visible[0]?.kind === 'group') {
      const pivot = this.pivotScreenPoint(visible[0]);
      this.selectionOverlay.circle(pivot.x, pivot.y, 7).fill(0xff8a26).stroke({ color: 0x20202a, width: 2 });
      this.selectionOverlay.moveTo(pivot.x - 10, pivot.y).lineTo(pivot.x + 10, pivot.y);
      this.selectionOverlay.moveTo(pivot.x, pivot.y - 10).lineTo(pivot.x, pivot.y + 10);
      this.selectionOverlay.stroke({ color: 0xff8a26, width: 2 });
      return;
    }
    const center =
      visible.length === 1 && visible[0]?.kind === 'group'
        ? this.pivotScreenPoint(visible[0])
        : { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
    const handles = this.collectiveHandles(bounds);
    for (const [kind, point] of (
      Object.entries(handles) as [SelectionHandle, { x: number; y: number }][]
    ).filter(([handle]) =>
      ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'rotate'].includes(handle),
    )) {
      if (kind === 'rotate') {
        this.selectionOverlay.moveTo((bounds.left + bounds.right) / 2, bounds.top).lineTo(point.x, point.y);
      }
      this.selectionOverlay
        .circle(point.x, point.y, 5)
        .fill(0xffffff)
        .stroke({ color: 0x45d6bd, width: 1.5 });
    }
    this.selectionOverlay.circle(center.x, center.y, 5).fill(0x45d6bd).stroke({ color: 0x20202a, width: 1 });
    this.selectionOverlay.moveTo(center.x - 8, center.y).lineTo(center.x + 8, center.y);
    this.selectionOverlay.moveTo(center.x, center.y - 8).lineTo(center.x, center.y + 8);
    this.selectionOverlay.stroke({ color: 0x45d6bd, width: 1.5 });
  }

  private isDescendantOf(object: SceneObject, ancestorId: string): boolean {
    const parents = new Map(this.currentScene.map((candidate) => [candidate.id, candidate.parentId]));
    const visited = new Set<string>();
    let parentId = object.parentId;
    while (parentId && !visited.has(parentId)) {
      if (parentId === ancestorId) return true;
      visited.add(parentId);
      parentId = parents.get(parentId) ?? undefined;
    }
    return false;
  }

  private hasSelectedAncestor(object: SceneObject, selectedIds: ReadonlySet<string>): boolean {
    const parents = new Map(this.currentScene.map((candidate) => [candidate.id, candidate.parentId]));
    const visited = new Set<string>();
    let parentId = object.parentId;
    while (parentId && !visited.has(parentId)) {
      if (selectedIds.has(parentId)) return true;
      visited.add(parentId);
      parentId = parents.get(parentId) ?? undefined;
    }
    return false;
  }

  private collectiveHandles(bounds: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }): Record<SelectionHandle, { x: number; y: number }> {
    const middleX = (bounds.left + bounds.right) / 2;
    const middleY = (bounds.top + bounds.bottom) / 2;
    return {
      'top-left': { x: bounds.left, y: bounds.top },
      top: { x: middleX, y: bounds.top },
      'top-right': { x: bounds.right, y: bounds.top },
      right: { x: bounds.right, y: middleY },
      'bottom-right': { x: bounds.right, y: bounds.bottom },
      bottom: { x: middleX, y: bounds.bottom },
      'bottom-left': { x: bounds.left, y: bounds.bottom },
      left: { x: bounds.left, y: middleY },
      rotate: { x: middleX, y: bounds.top - 24 },
    };
  }

  private drawSelectionMarquee(): void {
    this.marqueeOverlay.clear();
    if (!this.selectionMarquee) return;
    const rect = this.selectionMarquee;
    this.marqueeOverlay
      .rect(rect.left, rect.top, Math.max(0, rect.right - rect.left), Math.max(0, rect.bottom - rect.top))
      .fill({ color: 0x45d6bd, alpha: 0.12 })
      .stroke({ color: 0x45d6bd, width: 1.5 });
  }

  private drawTangentHandles(object: SceneObject, point: GeometryPoint): void {
    const anchor = localPointToWorld(object, point);
    const anchorX = this.root.x + anchor.x * this.zoom;
    const anchorY = this.root.y + anchor.y * this.zoom;
    for (const tangent of [point.incomingTangent, point.outgoingTangent]) {
      if (!tangent) continue;
      const handle = localPointToWorld(object, { x: point.x + tangent.x, y: point.y + tangent.y });
      const handleX = this.root.x + handle.x * this.zoom;
      const handleY = this.root.y + handle.y * this.zoom;
      this.selectionOverlay.moveTo(anchorX, anchorY).lineTo(handleX, handleY);
      this.selectionOverlay.stroke({ color: 0x9e91d8, width: 1 });
      this.selectionOverlay
        .circle(handleX, handleY, 5)
        .fill(0x9f8bff)
        .stroke({ color: 0x20202a, width: 1.5 });
    }
  }

  private getSelectionHandles(object: SceneObject): Record<SelectionHandle, { x: number; y: number }> {
    const corners = this.getCorners(object);
    const midpoint = (first: { x: number; y: number }, second: { x: number; y: number }) => ({
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
    });
    const topCenter = midpoint(corners[0], corners[1]);
    const pivot = this.pivotScreenPoint(object);
    const dx = topCenter.x - pivot.x;
    const dy = topCenter.y - pivot.y;
    const length = Math.hypot(dx, dy) || 1;
    return {
      'top-left': corners[0],
      top: topCenter,
      'top-right': corners[1],
      right: midpoint(corners[1], corners[2]),
      'bottom-right': corners[2],
      bottom: midpoint(corners[2], corners[3]),
      'bottom-left': corners[3],
      left: midpoint(corners[3], corners[0]),
      rotate: { x: topCenter.x + (dx / length) * 24, y: topCenter.y + (dy / length) * 24 },
    };
  }

  private getCorners(object: SceneObject): { x: number; y: number }[] {
    const points = hasEditableGeometryPoints(object)
      ? object.kind === 'bezier'
        ? sampleBezierPath(object.geometryPoints ?? [])
        : (object.geometryPoints ?? [])
      : [];
    const strokePadding =
      object.kind === 'polyline' || object.kind === 'bezier' || object.kind === 'polygon'
        ? (object.strokeWidth ?? 2) / 2
        : 0;
    const left = points.length ? Math.min(...points.map((point) => point.x)) - strokePadding : 0;
    const top = points.length ? Math.min(...points.map((point) => point.y)) - strokePadding : 0;
    const right = points.length ? Math.max(...points.map((point) => point.x)) + strokePadding : object.width;
    const bottom = points.length
      ? Math.max(...points.map((point) => point.y)) + strokePadding
      : object.height;
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ].map((local) => {
      const world = localPointToWorld(object, local);
      return { x: this.root.x + world.x * this.zoom, y: this.root.y + world.y * this.zoom };
    });
  }
}

async function canvasToDataUrl(canvas: ICanvas): Promise<string> {
  if (canvas.toDataURL) return canvas.toDataURL('image/png');
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob>((resolve, reject) => {
        if (!canvas.toBlob) {
          reject(new Error('The active renderer cannot encode PNG frames.'));
          return;
        }
        canvas.toBlob(
          (result) => (result ? resolve(result) : reject(new Error('Unable to encode an exported frame.'))),
          'image/png',
        );
      });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Unable to encode an exported frame.'));
    reader.onerror = () => reject(new Error('Unable to encode an exported frame.'));
    reader.readAsDataURL(blob);
  });
}

function defaultTriangle(object: SceneObject): DrawingPoint[] {
  return [
    { x: object.width / 2, y: 0 },
    { x: object.width, y: object.height },
    { x: 0, y: object.height },
  ];
}

async function prepareTextFonts(project: Project): Promise<void> {
  if (!document.fonts) return;
  await Promise.all(
    project.objects
      .filter((object) => object.kind === 'text' && object.fontFamily)
      .map((object) => document.fonts.load(`16px "${object.fontFamily}"`, object.text)),
  );
  await document.fonts.ready;
}

function localGeometryPoints(object: SceneObject): DrawingPoint[] {
  return (object.geometryPoints ?? []).map(({ x, y }) => ({ x, y }));
}

interface SampledBezierSegment {
  startPointId: string;
  endPointId: string;
  start: DrawingPoint;
  end: DrawingPoint;
  progressStart: number;
  progressEnd: number;
}

function linearSegments(points: readonly GeometryPoint[]): SampledBezierSegment[] {
  return points.slice(1).map((end, index) => ({
    startPointId: points[index]!.id,
    endPointId: end.id,
    start: points[index]!,
    end,
    progressStart: 0,
    progressEnd: 1,
  }));
}

function closedLinearSegments(points: readonly GeometryPoint[]): SampledBezierSegment[] {
  if (points.length < 2) return [];
  return [
    ...linearSegments(points),
    {
      startPointId: points.at(-1)!.id,
      endPointId: points[0]!.id,
      start: points.at(-1)!,
      end: points[0]!,
      progressStart: 0,
      progressEnd: 1,
    },
  ];
}

function sampleBezierSegments(points: readonly GeometryPoint[], steps = 24): SampledBezierSegment[] {
  const segments: SampledBezierSegment[] = [];
  for (let index = 0; index + 1 < points.length; index += 1) {
    const start = points[index]!;
    const end = points[index + 1]!;
    const control1 = {
      x: start.x + (start.outgoingTangent?.x ?? 0),
      y: start.y + (start.outgoingTangent?.y ?? 0),
    };
    const control2 = {
      x: end.x + (end.incomingTangent?.x ?? 0),
      y: end.y + (end.incomingTangent?.y ?? 0),
    };
    let previous = { x: start.x, y: start.y };
    for (let step = 1; step <= steps; step += 1) {
      const progressEnd = step / steps;
      const current = cubicBezier(start, control1, control2, end, progressEnd);
      segments.push({
        startPointId: start.id,
        endPointId: end.id,
        start: previous,
        end: current,
        progressStart: (step - 1) / steps,
        progressEnd,
      });
      previous = current;
    }
  }
  return segments;
}

function sampleBezierPath(points: readonly GeometryPoint[], steps = 24): DrawingPoint[] {
  if (points.length < 2) return points.map(({ x, y }) => ({ x, y }));
  const segments = sampleBezierSegments(points, steps);
  return [segments[0]!.start, ...segments.map((segment) => segment.end)];
}

function cubicBezier(
  start: DrawingPoint,
  control1: DrawingPoint,
  control2: DrawingPoint,
  end: DrawingPoint,
  t: number,
): DrawingPoint {
  const inverse = 1 - t;
  const first = inverse * inverse * inverse;
  const second = 3 * inverse * inverse * t;
  const third = 3 * inverse * t * t;
  const fourth = t * t * t;
  return {
    x: first * start.x + second * control1.x + third * control2.x + fourth * end.x,
    y: first * start.y + second * control1.y + third * control2.y + fourth * end.y,
  };
}

function initializePreviewBezierPoints(points: readonly DrawingPoint[]): GeometryPoint[] {
  return points.map((point, index) => {
    const previous = points[index - 1];
    const next = points[index + 1];
    return {
      id: String(index),
      ...point,
      ...(previous && next
        ? (() => {
            const dx = next.x - previous.x;
            const dy = next.y - previous.y;
            const distance = Math.hypot(dx, dy);
            const length =
              Math.min(
                Math.hypot(point.x - previous.x, point.y - previous.y),
                Math.hypot(next.x - point.x, next.y - point.y),
              ) / 3;
            const x = distance > 1e-8 ? (dx / distance) * length : 0;
            const y = distance > 1e-8 ? (dy / distance) * length : 0;
            return {
              incomingTangent: { id: `in-${index}`, x: -x, y: -y },
              outgoingTangent: { id: `out-${index}`, x, y },
            };
          })()
        : next
          ? {
              outgoingTangent: {
                id: `out-${index}`,
                x: (next.x - point.x) / 3,
                y: (next.y - point.y) / 3,
              },
            }
          : previous
            ? {
                incomingTangent: {
                  id: `in-${index}`,
                  x: (previous.x - point.x) / 3,
                  y: (previous.y - point.y) / 3,
                },
              }
            : {}),
    };
  });
}

function hasEditableGeometryPoints(object: SceneObject): boolean {
  return (
    object.kind === 'line' ||
    object.kind === 'arrow' ||
    object.kind === 'polyline' ||
    object.kind === 'bezier' ||
    object.kind === 'polygon' ||
    object.kind === 'triangle'
  );
}

function geometryPointLabel(object: SceneObject, index: number): string {
  return object.kind === 'polyline' || object.kind === 'bezier' || object.kind === 'polygon'
    ? String(index + 1)
    : String.fromCharCode(65 + index);
}

function ellipsePoints(width: number, height: number, count = 48): DrawingPoint[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return { x: width / 2 + (Math.cos(angle) * width) / 2, y: height / 2 + (Math.sin(angle) * height) / 2 };
  });
}

function pointInPolygon(point: DrawingPoint, polygon: readonly DrawingPoint[]): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const currentPoint = polygon[index]!;
    const previousPoint = polygon[previous]!;
    const crosses =
      currentPoint.y > point.y !== previousPoint.y > point.y &&
      point.x <
        ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) /
          (previousPoint.y - currentPoint.y || Number.EPSILON) +
          currentPoint.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function distanceToPolyline(point: DrawingPoint, path: readonly DrawingPoint[]): number {
  if (!path.length) return Number.POSITIVE_INFINITY;
  if (path.length === 1) return Math.hypot(point.x - path[0]!.x, point.y - path[0]!.y);
  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 1; index < path.length; index += 1) {
    const start = path[index - 1]!;
    const end = path[index]!;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const ratio =
      lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
    minimum = Math.min(
      minimum,
      Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy)),
    );
  }
  return minimum;
}

function arrowHeadPoints(
  path: readonly DrawingPoint[],
  strokeWidth: number,
  forcedLength?: number,
): DrawingPoint[] {
  if (path.length < 2) return [];
  const end = path.at(-1)!;
  const start = path.at(-2)!;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length <= 1e-8) return [];
  const headLength = Math.min(forcedLength ?? Math.max(strokeWidth * 4, 10), length * 0.45);
  const halfWidth = Math.max(forcedLength ? 5 : strokeWidth * 2.5, 4);
  const ux = dx / length;
  const uy = dy / length;
  const base = { x: end.x - ux * headLength, y: end.y - uy * headLength };
  return [
    end,
    { x: base.x - uy * halfWidth, y: base.y + ux * halfWidth },
    { x: base.x + uy * halfWidth, y: base.y - ux * halfWidth },
  ];
}

function progressiveArrowHead(
  path: readonly DrawingPoint[],
  strokeWidth: number,
  direction: 'normal' | 'reverse',
): DrawingPoint[] {
  if (path.length < 2) return [];
  const tip = path.at(-1)!;
  const previous = path.at(-2)!;
  const dx = direction === 'reverse' ? previous.x - tip.x : tip.x - previous.x;
  const dy = direction === 'reverse' ? previous.y - tip.y : tip.y - previous.y;
  const tangentLength = Math.hypot(dx, dy);
  if (tangentLength <= 1e-8) return [];
  const visibleLength = path
    .slice(1)
    .reduce(
      (length, point, index) => length + Math.hypot(point.x - path[index]!.x, point.y - path[index]!.y),
      0,
    );
  const headLength = Math.min(Math.max(strokeWidth * 4, 10), visibleLength * 0.45);
  const halfWidth = Math.max(strokeWidth * 2.5, 4);
  const ux = dx / tangentLength;
  const uy = dy / tangentLength;
  const base = { x: tip.x - ux * headLength, y: tip.y - uy * headLength };
  return [
    tip,
    { x: base.x - uy * halfWidth, y: base.y + ux * halfWidth },
    { x: base.x + uy * halfWidth, y: base.y - ux * halfWidth },
  ];
}

function fillPolygon(graphic: Graphics, points: readonly DrawingPoint[], color: string | number): void {
  if (points.length < 3) return;
  graphic.moveTo(points[0]!.x, points[0]!.y);
  for (const point of points.slice(1)) graphic.lineTo(point.x, point.y);
  graphic.closePath().fill(color);
}

function collectImageSources(objects: readonly SceneObject[]): string[] {
  return objects.flatMap((object) => [
    ...(object.kind === 'image' && object.src ? [object.src] : []),
    ...(object.clipContent ? collectImageSources(object.clipContent.objects) : []),
  ]);
}
