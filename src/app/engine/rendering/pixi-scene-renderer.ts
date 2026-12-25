import {
  Application,
  Assets,
  Container,
  Graphics,
  Rectangle,
  Sprite,
  Text as PixiText,
  TextStyle,
} from 'pixi.js';
import type { ICanvas, Texture } from 'pixi.js';
import type { Project, SceneObject } from '../../core/models/project.model';
import { evaluateScene } from '../animation/animation-evaluator';

type DisplayRecord = {
  kind: SceneObject['kind'];
  container: Container;
  graphic?: Graphics;
  text?: PixiText;
  textStyleKey?: string;
  sprite?: Sprite;
  imageSrc?: string;
};

export type SelectionHandle =
  'top-left' | 'top' | 'top-right' | 'right' | 'bottom-right' | 'bottom' | 'bottom-left' | 'left' | 'rotate';

/** PixiJS adapter: evaluates domain data and updates reusable display objects. */
export class PixiSceneRenderer {
  private readonly root = new Container();
  private readonly selectionOverlay = new Graphics();
  private readonly displayObjects = new Map<string, DisplayRecord>();
  private readonly loadedTextures = new Map<string, Texture>();
  private readonly textureLoads = new Map<string, Promise<Texture>>();
  private app?: Application;
  private zoom = 1;
  private selectedId: string | null = null;

  async initialize(canvas: HTMLCanvasElement): Promise<void> {
    this.app = new Application();
    await this.app.init({
      canvas,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    this.app.stage.addChild(this.root, this.selectionOverlay);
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
    const sources = [
      ...new Set(
        project.objects.flatMap((object) => (object.kind === 'image' && object.src ? [object.src] : [])),
      ),
    ];
    await Promise.all(sources.map((source) => this.loadImage(source)));
  }

  resize(project: Project, viewportWidth: number, viewportHeight: number): number {
    if (!this.app) return this.zoom;
    this.zoom = Math.min(viewportWidth / project.width, viewportHeight / project.height);
    this.app.renderer.resize(viewportWidth, viewportHeight);
    this.root.scale.set(this.zoom);
    this.root.position.set(
      (viewportWidth - project.width * this.zoom) / 2,
      (viewportHeight - project.height * this.zoom) / 2,
    );
    return this.zoom;
  }

  setSelection(id: string | null): void {
    this.selectedId = id;
  }

  render(project: Project, time: number): void {
    if (!this.app) return;
    const evaluated = evaluateScene(project, time);
    const activeIds = new Set(
      project.objects.filter((object) => object.kind !== 'empty').map((object) => object.id),
    );

    for (const [id, record] of this.displayObjects) {
      if (activeIds.has(id)) continue;
      record.container.destroy({ children: true });
      this.displayObjects.delete(id);
    }

    this.root.removeChildren();
    for (const object of evaluated) {
      if (!object.visible || object.kind === 'empty') continue;
      const record = this.getRecord(object);
      if (!record) continue;
      this.updateDisplayObject(record, object);
      this.root.addChild(record.container);
    }
    this.drawSelection(evaluated.find((object) => object.id === this.selectedId));
    this.app.renderer.render(this.app.stage);
  }

  async exportFrames(project: Project, frameCount: number): Promise<string[]> {
    await this.prepareImages(project);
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
    exportApp.stage.addChild(exportRoot);
    const records = new Map<string, DisplayRecord>();
    const frames: string[] = [];

    try {
      for (let index = 0; index < frameCount; index += 1) {
        exportRoot.removeChildren();
        for (const object of evaluateScene(project, index / project.fps)) {
          if (!object.visible || object.kind === 'empty') continue;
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
          this.updateDisplayObject(record, object);
          exportRoot.addChild(record.container);
        }
        exportApp.renderer.render(exportApp.stage);
        const extracted = await exportApp.renderer.extract.canvas({
          target: exportApp.stage,
          frame: new Rectangle(0, 0, project.width, project.height),
        });
        frames.push(await canvasToDataUrl(extracted));
      }
    } finally {
      exportApp.destroy({ removeView: true }, { children: true });
    }
    return frames;
  }

  pickObject(project: Project, time: number, screenX: number, screenY: number): SceneObject | undefined {
    const pointX = (screenX - this.root.x) / this.zoom;
    const pointY = (screenY - this.root.y) / this.zoom;

    return evaluateScene(project, time)
      .reverse()
      .find((object) => {
        if (
          !object.visible ||
          object.kind === 'empty' ||
          object.opacity <= 0 ||
          object.scaleX === 0 ||
          object.scaleY === 0
        )
          return false;
        const radians = (object.rotation * Math.PI) / 180;
        const dx = pointX - object.x;
        const dy = pointY - object.y;
        const localX = (dx * Math.cos(radians) + dy * Math.sin(radians)) / object.scaleX;
        const localY = (-dx * Math.sin(radians) + dy * Math.cos(radians)) / object.scaleY;
        return Math.abs(localX) <= object.width / 2 && Math.abs(localY) <= object.height / 2;
      });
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
    this.selectionOverlay.visible = false;
    try {
      return (await this.app.renderer.extract.canvas({ target: this.app.stage })) as HTMLCanvasElement;
    } finally {
      this.selectionOverlay.visible = wasVisible;
      this.app.renderer.render(this.app.stage);
    }
  }

  destroy(): void {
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

  private updateDisplayObject(record: DisplayRecord, object: SceneObject): void {
    const { container } = record;
    container.x = object.x;
    container.y = object.y;
    container.pivot.set(object.width / 2, object.height / 2);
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
      }
      record.text.position.set(object.width / 2, object.height / 2);
    } else if (record.sprite) {
      record.sprite.width = object.width;
      record.sprite.height = object.height;
    } else if (record.graphic) {
      record.graphic.clear();
      if (object.kind === 'circle') {
        record.graphic
          .ellipse(object.width / 2, object.height / 2, object.width / 2, object.height / 2)
          .fill(object.color);
      } else if (object.kind === 'line') {
        record.graphic
          .roundRect(0, 0, object.width, object.height, Math.min(object.width, object.height) / 2)
          .fill(object.color);
      } else {
        record.graphic.roundRect(0, 0, object.width, object.height, 16).fill(object.color);
      }
    }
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

  private drawSelection(object?: SceneObject): void {
    this.selectionOverlay.clear();
    if (!object) return;
    const corners = this.getCorners(object);
    this.selectionOverlay.moveTo(corners[0].x, corners[0].y);
    for (const corner of corners.slice(1)) this.selectionOverlay.lineTo(corner.x, corner.y);
    this.selectionOverlay.closePath().stroke({ color: 0xa18dff, width: 1 });
    for (const point of Object.values(this.getSelectionHandles(object))) {
      this.selectionOverlay.circle(point.x, point.y, 4).fill(0xffffff).stroke({ color: 0x806aff, width: 1 });
    }
  }

  private getSelectionHandles(object: SceneObject): Record<SelectionHandle, { x: number; y: number }> {
    const corners = this.getCorners(object);
    const midpoint = (first: { x: number; y: number }, second: { x: number; y: number }) => ({
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
    });
    const topCenter = midpoint(corners[0], corners[1]);
    const centerX = this.root.x + object.x * this.zoom;
    const centerY = this.root.y + object.y * this.zoom;
    const dx = topCenter.x - centerX;
    const dy = topCenter.y - centerY;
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
    const radians = (object.rotation * Math.PI) / 180;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    return [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([horizontal, vertical]) => {
      const localX = (horizontal * object.width * object.scaleX) / 2;
      const localY = (vertical * object.height * object.scaleY) / 2;
      return {
        x: this.root.x + (object.x + localX * cosine - localY * sine) * this.zoom,
        y: this.root.y + (object.y + localX * sine + localY * cosine) * this.zoom,
      };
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
