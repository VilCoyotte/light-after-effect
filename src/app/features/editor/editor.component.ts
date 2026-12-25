import type { AfterViewInit, OnDestroy } from '@angular/core';
import { ChangeDetectorRef, Component, ElementRef, inject, NgZone, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import type {
  AnimationAction,
  AnimationKind,
  PositionAnimationAction,
  Project,
  SceneObject,
  SceneObjectKind,
  TweenAnimationAction,
} from '../../core/models/project.model';
import { createDemoProject } from '../../core/models/demo-project';
import { ProjectFileService } from '../../core/services/project-file.service';
import { evaluateScene } from '../../engine/animation/animation-evaluator';
import type { SelectionHandle } from '../../engine/rendering/pixi-scene-renderer';
import { PixiSceneRenderer } from '../../engine/rendering/pixi-scene-renderer';
import { LayersPanelComponent } from '../layers/layers-panel.component';
import { InspectorPanelComponent } from '../inspector/inspector-panel.component';
import { TimelinePanelComponent } from '../timeline/timeline-panel.component';

type CanvasInteraction =
  | {
      type: 'move';
      id: string;
      offsetX: number;
      offsetY: number;
      keyframeTime?: number;
      keyframeId?: string;
    }
  | { type: 'rotate'; id: string; centerX: number; centerY: number; startAngle: number; rotation: number }
  | {
      type: 'resize';
      id: string;
      handle: Exclude<SelectionHandle, 'rotate'>;
      base: Pick<SceneObject, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'scaleX' | 'scaleY'>;
      anchorX: number;
      anchorY: number;
      positionTime?: number;
      positionKeyframeId?: string;
    };

@Component({
  selector: 'lae-root',
  standalone: true,
  templateUrl: './editor.component.html',
  styleUrl: './editor.component.scss',
  imports: [CommonModule, LayersPanelComponent, InspectorPanelComponent, TimelinePanelComponent],
})
export class EditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('imageInput', { static: true }) imageInputRef!: ElementRef<HTMLInputElement>;
  @ViewChild('timelineResizer', { static: true }) timelineResizerRef!: ElementRef<HTMLDivElement>;
  @ViewChild(TimelinePanelComponent) timelinePanel?: TimelinePanelComponent;
  project: Project = createDemoProject();
  selectedId: string | null = 'title';
  selectedKeyframeId: string | null = null;
  time = 0;
  playing = false;
  loop = true;
  dirty = false;
  zoom = 0.56;
  timelineHeight = 250;
  readonly minimumTimelineHeight = 150;
  private readonly minimumPreviewHeight = 240;
  Math = Math;
  private raf = 0;
  private last = 0;
  private interaction: CanvasInteraction | null = null;
  private readonly renderer = new PixiSceneRenderer();
  private readonly projectFiles = inject(ProjectFileService);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly zone = inject(NgZone);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private previewResizeObserver?: ResizeObserver;
  private resizeStart: { pointerY: number; height: number } | null = null;
  private readonly listenerController = new AbortController();
  private fittedProjectSize = { width: 0, height: 0 };
  private readonly undoHistory: string[] = [];
  private readonly redoHistory: string[] = [];
  private historySnapshot = '';
  private transactionSnapshot: string | null = null;
  private imageAssignmentTarget: string | null = null;

  constructor() {
    this.historySnapshot = this.serializeProject();
  }
  get selected() {
    return this.project.objects.find((o) => o.id === this.selectedId);
  }
  get selectedActions() {
    return this.project.actions.filter((a) => a.target === this.selectedId);
  }
  get evaluatedSelected(): SceneObject | undefined {
    return evaluateScene(this.project, this.time).find((object) => object.id === this.selectedId);
  }
  get positionX(): number {
    return this.evaluatedSelected?.x ?? 0;
  }
  get positionY(): number {
    return this.evaluatedSelected?.y ?? 0;
  }
  get hasRenderableObjects(): boolean {
    return this.project.objects.some((object) => object.kind !== 'empty' && object.visible);
  }
  get canUndo(): boolean {
    return this.undoHistory.length > 0;
  }
  get canRedo(): boolean {
    return this.redoHistory.length > 0;
  }
  get maximumTimelineHeight(): number {
    const shell = this.host.nativeElement.querySelector('.app-shell');
    const toolbar = this.host.nativeElement.querySelector('.topbar');
    const separator = this.timelineResizerRef?.nativeElement;
    if (!shell || !toolbar || !separator) return this.minimumTimelineHeight;
    return Math.max(
      this.minimumTimelineHeight,
      shell.clientHeight - toolbar.clientHeight - separator.clientHeight - this.minimumPreviewHeight,
    );
  }

  async ngAfterViewInit() {
    await this.renderer.initialize(this.canvasRef.nativeElement);
    this.timelineHeight = this.clampTimelineHeight(this.timelineHeight);
    this.fit();
    const preview = this.canvasRef.nativeElement.parentElement?.parentElement;
    if (preview) {
      this.previewResizeObserver = new ResizeObserver(() => this.zone.run(() => this.fit()));
      this.previewResizeObserver.observe(preview);
    }
    this.bindCanvas();
    this.bindTimelineResizer();
    this.bindShortcuts();
    this.render();
    this.loopFrame();
  }
  ngOnDestroy() {
    cancelAnimationFrame(this.raf);
    this.listenerController.abort();
    this.previewResizeObserver?.disconnect();
    this.renderer.destroy();
  }
  private bindShortcuts(): void {
    document.addEventListener(
      'keydown',
      (event) => {
        const target = event.target;
        const editingText =
          target instanceof HTMLElement &&
          (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
        if (editingText) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.redo();
          else this.undo();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          this.redo();
        } else if (event.key === 'Delete' && this.selectedKeyframeId) {
          this.removeSelectedKeyframe();
        } else if (event.key === 'Delete' && this.selectedId) {
          this.remove(this.selectedId);
        }
      },
      { signal: this.listenerController.signal },
    );
  }

  beginHistoryTransaction(): void {
    if (!this.transactionSnapshot) this.transactionSnapshot = this.historySnapshot;
  }

  endHistoryTransaction(): void {
    if (!this.transactionSnapshot) return;
    const current = this.serializeProject();
    if (current !== this.transactionSnapshot) {
      this.undoHistory.push(this.transactionSnapshot);
      this.redoHistory.length = 0;
    }
    this.historySnapshot = current;
    this.transactionSnapshot = null;
  }

  undo(): void {
    this.endHistoryTransaction();
    const previous = this.undoHistory.pop();
    if (!previous) return;
    this.redoHistory.push(this.serializeProject());
    this.restoreHistory(previous);
  }

  redo(): void {
    this.endHistoryTransaction();
    const next = this.redoHistory.pop();
    if (!next) return;
    this.undoHistory.push(this.serializeProject());
    this.restoreHistory(next);
  }

  private restoreHistory(snapshot: string): void {
    this.project = JSON.parse(snapshot) as Project;
    this.selectedId = this.project.objects.some((object) => object.id === this.selectedId)
      ? this.selectedId
      : null;
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe) this.time = selectedKeyframe.keyframe.time;
    else this.selectedKeyframeId = null;
    this.historySnapshot = snapshot;
    this.playing = false;
    this.dirty = true;
    this.fit();
  }

  private serializeProject(): string {
    return JSON.stringify(this.project);
  }

  private readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('Le fichier image est illisible.'));
      reader.onerror = () => reject(new Error('Le fichier image est illisible.'));
      reader.readAsDataURL(file);
    });
  }
  fit() {
    const host = this.canvasRef.nativeElement.parentElement;
    if (!host) return;
    if (host.clientWidth === 0 || host.clientHeight === 0) return;
    this.timelineHeight = this.clampTimelineHeight(this.timelineHeight);
    this.zoom = this.renderer.resize(this.project, host.clientWidth, host.clientHeight);
    this.fittedProjectSize = { width: this.project.width, height: this.project.height };
    this.render();
    this.changeDetector.detectChanges();
  }
  render() {
    this.renderer.setSelection(this.selectedId);
    this.renderer.render(this.project, this.time);
  }
  private loopFrame() {
    this.raf = this.zone.runOutsideAngular(() =>
      requestAnimationFrame((now) => {
        if (this.playing) {
          const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
          this.time += dt;
          if (this.time >= this.project.duration) this.time = this.loop ? 0 : this.project.duration;
          this.clearSelectedKeyframeIfTimeChanged(this.time);
          this.render();
          if (!this.loop && this.time === this.project.duration) this.playing = false;
          this.timelinePanel?.syncPlaybackState(this.time, this.playing, this.selectedKeyframeId);
        }
        this.last = now;
        this.loopFrame();
      }),
    );
  }
  private bindCanvas() {
    const el = this.canvasRef.nativeElement;
    el.addEventListener(
      'pointerdown',
      (e) => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const selected = this.selected;
        const selectedPositionAction = selected ? this.positionAction(selected.id) : undefined;
        const handle = selected
          ? this.renderer.selectionHandleAt(this.project, this.time, selected.id, x, y)
          : undefined;

        if (handle && selected && !selected.locked) {
          if (handle === 'rotate') {
            const current = evaluateScene(this.project, this.time).find((item) => item.id === selected.id);
            if (current) {
              this.beginHistoryTransaction();
              this.interaction = {
                type: 'rotate',
                id: selected.id,
                centerX: current.x,
                centerY: current.y,
                startAngle: Math.atan2(
                  y - (this.renderer.viewOffset.y + current.y * this.zoom),
                  x - (this.renderer.viewOffset.x + current.x * this.zoom),
                ),
                rotation: selected.rotation,
              };
            }
          } else {
            const signs = this.resizeHandleSigns(handle);
            const current = evaluateScene(this.project, this.time).find((item) => item.id === selected.id);
            if (!current) return;
            this.beginHistoryTransaction();
            this.interaction = {
              type: 'resize',
              id: selected.id,
              handle,
              base: {
                x: current.x,
                y: current.y,
                width: current.width,
                height: current.height,
                rotation: current.rotation,
                scaleX: current.scaleX,
                scaleY: current.scaleY,
              },
              anchorX: (-signs[0] * current.width * Math.abs(current.scaleX)) / 2,
              anchorY: (-signs[1] * current.height * Math.abs(current.scaleY)) / 2,
              ...(selectedPositionAction
                ? {
                    positionTime: this.time,
                    positionKeyframeId: this.keyframeAtTime(selectedPositionAction, this.time)?.id,
                  }
                : {}),
            };
          }
          el.setPointerCapture(e.pointerId);
          return;
        }

        const hit = this.renderer.pickObject(this.project, this.time, x, y);
        this.zone.run(() => {
          if (hit) {
            this.select(hit.id);
            const positionAction = this.positionAction(hit.id);
            if (!hit.locked && !positionAction?.locked) {
              this.beginHistoryTransaction();
              const world = this.screenToComposition(x, y);
              this.interaction = {
                type: 'move',
                id: hit.id,
                offsetX: world.x - hit.x,
                offsetY: world.y - hit.y,
                ...(positionAction
                  ? {
                      keyframeTime: this.time,
                      keyframeId: this.keyframeAtTime(positionAction, this.time)?.id,
                    }
                  : {}),
              };
              el.setPointerCapture(e.pointerId);
            }
          } else {
            this.select('');
          }
        });
      },
      { signal: this.listenerController.signal },
    );
    el.addEventListener(
      'pointermove',
      (e) => {
        if (!this.interaction) return;
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const interaction = this.interaction;
        const o = this.project.objects.find((object) => object.id === interaction.id);
        if (!o) return;
        this.zone.run(() => {
          if (interaction.type === 'move') {
            const world = this.screenToComposition(x, y);
            const nextX = world.x - interaction.offsetX;
            const nextY = world.y - interaction.offsetY;
            const positionAction = this.positionAction(o.id);
            if (positionAction) {
              if (positionAction.locked) return;
              const time = interaction.keyframeTime ?? this.time;
              const keyframe = this.writePositionKeyframe(
                positionAction,
                time,
                nextX,
                nextY,
                interaction.keyframeId,
              );
              interaction.keyframeId = keyframe.id;
              this.selectedKeyframeId = keyframe.id;
            } else {
              o.x = nextX;
              o.y = nextY;
            }
          } else if (interaction.type === 'rotate') {
            const world = this.screenToComposition(x, y);
            const angle = Math.atan2(world.y - interaction.centerY, world.x - interaction.centerX);
            o.rotation = interaction.rotation + ((angle - interaction.startAngle) * 180) / Math.PI;
          } else {
            const preview = evaluateScene(this.project, this.time).find((item) => item.id === o.id);
            if (!preview) return;
            this.resizeObject(preview, interaction, x, y, e.shiftKey);
            o.width = preview.width;
            o.height = preview.height;
            const positionAction = this.positionAction(o.id);
            if (!positionAction?.locked) {
              if (positionAction) {
                const keyframe = this.writePositionKeyframe(
                  positionAction,
                  interaction.positionTime ?? this.time,
                  preview.x,
                  preview.y,
                  interaction.positionKeyframeId,
                );
                interaction.positionKeyframeId = keyframe.id;
                this.selectedKeyframeId = keyframe.id;
              } else {
                o.x = preview.x;
                o.y = preview.y;
              }
            }
          }
          this.changed();
        });
      },
      { signal: this.listenerController.signal },
    );
    const stopInteraction = () => {
      if (!this.interaction) return;
      this.interaction = null;
      this.endHistoryTransaction();
    };
    el.addEventListener('pointerup', stopInteraction, { signal: this.listenerController.signal });
    el.addEventListener('lostpointercapture', stopInteraction, { signal: this.listenerController.signal });
  }

  private screenToComposition(x: number, y: number): { x: number; y: number } {
    const offset = this.renderer.viewOffset;
    return { x: (x - offset.x) / this.zoom, y: (y - offset.y) / this.zoom };
  }

  private resizeObject(
    object: SceneObject,
    interaction: Extract<CanvasInteraction, { type: 'resize' }>,
    screenX: number,
    screenY: number,
    preserveRatio: boolean,
  ): void {
    const base = interaction.base;
    const pointer = this.screenToComposition(screenX, screenY);
    const dx = pointer.x - base.x;
    const dy = pointer.y - base.y;
    const radians = (base.rotation * Math.PI) / 180;
    const pointX = dx * Math.cos(radians) + dy * Math.sin(radians);
    const pointY = -dx * Math.sin(radians) + dy * Math.cos(radians);
    const signs = this.resizeHandleSigns(interaction.handle);
    let width =
      signs[0] === 0
        ? base.width * Math.abs(base.scaleX)
        : Math.max(8, Math.abs(pointX - interaction.anchorX));
    let height =
      signs[1] === 0
        ? base.height * Math.abs(base.scaleY)
        : Math.max(8, Math.abs(pointY - interaction.anchorY));
    const ratio = (base.width * Math.abs(base.scaleX)) / (base.height * Math.abs(base.scaleY));
    if (preserveRatio) {
      if (signs[0] === 0) width = height * ratio;
      else if (signs[1] === 0) height = width / ratio;
      else if (width / height > ratio) width = height * ratio;
      else height = width / ratio;
    }
    const centerOffsetX = signs[0] === 0 ? 0 : (pointX + interaction.anchorX) / 2;
    const centerOffsetY = signs[1] === 0 ? 0 : (pointY + interaction.anchorY) / 2;
    object.x = base.x + centerOffsetX * Math.cos(radians) - centerOffsetY * Math.sin(radians);
    object.y = base.y + centerOffsetX * Math.sin(radians) + centerOffsetY * Math.cos(radians);
    object.width = width / Math.max(0.001, Math.abs(base.scaleX));
    object.height = height / Math.max(0.001, Math.abs(base.scaleY));
  }

  private resizeHandleSigns(handle: Exclude<SelectionHandle, 'rotate'>): [number, number] {
    switch (handle) {
      case 'top-left':
        return [-1, -1];
      case 'top':
        return [0, -1];
      case 'top-right':
        return [1, -1];
      case 'right':
        return [1, 0];
      case 'bottom-right':
        return [1, 1];
      case 'bottom':
        return [0, 1];
      case 'bottom-left':
        return [-1, 1];
      case 'left':
        return [-1, 0];
    }
  }

  private bindTimelineResizer(): void {
    const handle = this.timelineResizerRef.nativeElement;
    handle.addEventListener(
      'pointerdown',
      (event) => {
        event.preventDefault();
        this.resizeStart = { pointerY: event.clientY, height: this.timelineHeight };
        handle.setPointerCapture(event.pointerId);
      },
      { signal: this.listenerController.signal },
    );
    handle.addEventListener(
      'pointermove',
      (event) => {
        if (!this.resizeStart) return;
        const delta = this.resizeStart.pointerY - event.clientY;
        this.zone.run(() => {
          this.setTimelineHeight(this.resizeStart!.height + delta);
        });
      },
      { signal: this.listenerController.signal },
    );
    const stopResizing = () => {
      this.resizeStart = null;
    };
    handle.addEventListener('pointerup', stopResizing, { signal: this.listenerController.signal });
    handle.addEventListener('lostpointercapture', stopResizing, { signal: this.listenerController.signal });
  }

  adjustTimelineHeight(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const step = event.key === 'ArrowUp' ? 16 : -16;
    this.setTimelineHeight(this.timelineHeight + step);
  }

  private setTimelineHeight(height: number): void {
    this.timelineHeight = Math.min(this.maximumTimelineHeight, Math.max(this.minimumTimelineHeight, height));
    this.changeDetector.detectChanges();
  }

  private clampTimelineHeight(height: number): number {
    return Math.min(this.maximumTimelineHeight, Math.max(this.minimumTimelineHeight, height));
  }
  select(id: string) {
    this.selectedId = id || null;
    this.selectedKeyframeId = null;
    this.render();
    this.changeDetector.detectChanges();
  }
  changed() {
    this.dirty = true;
    if (!this.transactionSnapshot) {
      const current = this.serializeProject();
      if (current !== this.historySnapshot) {
        this.undoHistory.push(this.historySnapshot);
        this.redoHistory.length = 0;
        this.historySnapshot = current;
      }
    }
    if (
      this.project.width !== this.fittedProjectSize.width ||
      this.project.height !== this.fittedProjectSize.height
    ) {
      this.fit();
    } else {
      this.render();
      this.changeDetector.detectChanges();
    }
    this.timelinePanel?.syncProjectState(this.project, this.time);
  }
  seek(t: number) {
    this.time = Math.max(0, Math.min(this.project.duration, t));
    this.clearSelectedKeyframeIfTimeChanged(this.time);
    this.render();
    this.timelinePanel?.syncProjectState(this.project, this.time);
    this.changeDetector.detectChanges();
  }
  addShape() {
    this.addObject('rect');
  }
  addObject(kind: SceneObjectKind) {
    if (kind === 'image') {
      this.openImagePicker();
      return;
    }
    const id = crypto.randomUUID();
    const isEmpty = kind === 'empty';
    const isText = kind === 'text';
    const isLine = kind === 'line';
    this.project.objects.push({
      id,
      name: isEmpty
        ? 'Calque vide'
        : kind === 'rect'
          ? 'Rectangle'
          : kind === 'circle'
            ? 'Cercle'
            : kind === 'line'
              ? 'Ligne'
              : 'Nouveau texte',
      kind,
      x: this.project.width / 2,
      y: this.project.height / 2,
      width: isText ? 650 : isLine ? 320 : isEmpty ? 200 : kind === 'circle' ? 180 : 260,
      height: isText ? 120 : isLine ? 8 : isEmpty ? 140 : kind === 'circle' ? 180 : 160,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      color: isText ? '#ffffff' : kind === 'circle' ? '#53dbb1' : '#8b75ff',
      text: isText ? 'Votre texte' : '',
      visible: true,
      locked: false,
    });
    this.select(id);
    this.changed();
  }
  addText() {
    this.addObject('text');
  }
  assignContent(kind: SceneObjectKind): void {
    const object = this.selected;
    if (!object || object.kind !== 'empty' || kind === 'empty') return;
    if (kind === 'image') {
      this.openImagePicker(object.id);
      return;
    }
    object.kind = kind;
    object.text = kind === 'text' ? 'Votre texte' : '';
    object.color = kind === 'text' ? '#ffffff' : kind === 'circle' ? '#53dbb1' : '#8b75ff';
    delete object.src;
    this.changed();
  }

  private openImagePicker(targetId: string | null = null): void {
    this.imageAssignmentTarget = targetId;
    this.imageInputRef.nativeElement.click();
  }
  openImagePickerFromToolbar(): void {
    this.openImagePicker();
  }
  cancelImageImport(): void {
    this.imageAssignmentTarget = null;
  }
  remove(id: string) {
    this.project.objects = this.project.objects.filter((o) => o.id !== id);
    this.project.actions = this.project.actions.filter((a) => a.target !== id);
    if (this.selectedId === id) {
      this.selectedId = null;
      this.selectedKeyframeId = null;
    }
    this.changed();
  }
  toggleVisible(o: SceneObject) {
    o.visible = !o.visible;
    this.changed();
  }
  toggleLock(object: SceneObject) {
    object.locked = !object.locked;
    this.changed();
  }
  duplicateObject(id: string) {
    const object = this.project.objects.find((item) => item.id === id);
    if (!object) return;
    const duplicate = structuredClone(object);
    duplicate.id = crypto.randomUUID();
    duplicate.name = `${object.name} copie`;
    const offset = { x: 32, y: 32 };
    duplicate.x += offset.x;
    duplicate.y += offset.y;
    const duplicatedActions = this.project.actions
      .filter((action) => action.target === object.id)
      .map((action) => {
        const copy = structuredClone(action);
        copy.id = crypto.randomUUID();
        copy.target = duplicate.id;
        if (copy.kind === 'move') {
          copy.keyframes = copy.keyframes.map((keyframe) => ({
            id: crypto.randomUUID(),
            time: keyframe.time,
            value: [keyframe.value[0] + offset.x, keyframe.value[1] + offset.y],
          }));
        }
        return copy;
      });
    const index = this.project.objects.indexOf(object);
    this.project.objects.splice(index + 1, 0, duplicate);
    this.project.actions.push(...duplicatedActions);
    this.select(duplicate.id);
    this.changed();
  }
  duplicateSelected(): void {
    if (this.selectedId) this.duplicateObject(this.selectedId);
  }
  moveObject(id: string, direction: number) {
    const index = this.project.objects.findIndex((object) => object.id === id);
    const target = Math.max(0, Math.min(this.project.objects.length - 1, index + direction));
    if (index < 0 || target === index) return;
    const [object] = this.project.objects.splice(index, 1);
    this.project.objects.splice(target, 0, object);
    this.changed();
  }
  addAction() {
    const object = this.selected;
    if (!object) return;
    if (object.kind !== 'text') {
      const existing = this.positionAction(object.id);
      if (existing) {
        const keyframe = existing.keyframes[0];
        if (keyframe) this.selectKeyframe(existing.id, keyframe.id);
        return;
      }
    }
    const evaluated = this.evaluatedSelected ?? object;
    const id = crypto.randomUUID();
    if (object.kind === 'text') {
      const duration = Math.min(1, this.project.duration);
      const start = Math.min(this.time, this.project.duration - duration);
      this.project.actions.push({
        id,
        target: object.id,
        kind: 'typewriter',
        start,
        duration,
        from: [0],
        to: [1],
        ease: 'easeInOut',
      });
    } else {
      const duration = Math.min(1, this.project.duration);
      const start = Math.min(this.time, this.project.duration - duration);
      const end = start + duration;
      const value: [number, number] = [evaluated.x, evaluated.y];
      const action: PositionAnimationAction = {
        id,
        target: object.id,
        kind: 'move',
        start,
        duration,
        locked: false,
        keyframes: [
          { id: crypto.randomUUID(), time: start, value: [...value] },
          { id: crypto.randomUUID(), time: end, value: [...value] },
        ],
      };
      this.project.actions.push(action);
      this.time = start;
      this.selectedKeyframeId = action.keyframes[0]?.id ?? null;
    }
    this.changed();
  }
  removeAction(id: string) {
    const action = this.project.actions.find((item) => item.id === id);
    if (action?.kind === 'move' && action.locked) return;
    this.project.actions = this.project.actions.filter((action) => action.id !== id);
    if (action?.kind === 'move') this.selectedKeyframeId = null;
    this.changed();
  }
  duplicateAction(id: string): void {
    const action = this.project.actions.find((item) => item.id === id);
    if (!action || action.kind === 'move') return;
    const duplicate: TweenAnimationAction = structuredClone(action);
    duplicate.id = crypto.randomUUID();
    duplicate.start = Math.min(this.project.duration - duplicate.duration, action.start + action.duration);
    this.project.actions.push(duplicate);
    this.changed();
  }

  selectKeyframe(actionId: string, keyframeId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (action?.kind !== 'move') return;
    const keyframe = action.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) return;
    this.selectedId = action.target;
    this.selectedKeyframeId = keyframe.id;
    this.time = keyframe.time;
    this.render();
    this.timelinePanel?.syncProjectState(this.project, this.time);
    this.changeDetector.detectChanges();
  }

  updatePosition(value: { x?: number; y?: number }): void {
    const object = this.selected;
    if (!object) return;
    const current = this.evaluatedSelected ?? object;
    const x = value.x ?? current.x;
    const y = value.y ?? current.y;
    const action = this.positionAction(object.id);
    if (action?.locked) return;
    if (action) {
      const keyframe = this.writePositionKeyframe(action, this.time, x, y);
      this.selectedKeyframeId = keyframe.id;
    } else {
      object.x = x;
      object.y = y;
    }
    this.changed();
  }

  addPositionKeyframe(actionId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (action?.kind !== 'move' || action.locked) return;
    const current = this.evaluatedSelected;
    const target = this.project.objects.find((object) => object.id === action.target);
    if (!target) return;
    const state =
      current?.id === target.id
        ? current
        : evaluateScene(this.project, this.time).find((item) => item.id === target.id);
    if (!state) return;
    const existing = this.keyframeAtTime(action, this.time);
    const keyframe = this.writePositionKeyframe(action, this.time, state.x, state.y);
    this.selectedId = action.target;
    this.selectedKeyframeId = keyframe.id;
    if (!existing) this.changed();
    else {
      this.render();
      this.changeDetector.detectChanges();
    }
  }

  movePositionKeyframe(actionId: string, keyframeId: string, requestedTime: number): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (action?.kind !== 'move' || action.locked) return;
    const keyframe = action.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) return;
    const time = Math.max(
      0,
      Math.min(this.project.duration, Math.round(requestedTime * this.project.fps) / this.project.fps),
    );
    if (action.keyframes.some((item) => item.id !== keyframeId && Math.abs(item.time - time) < 1e-8)) return;
    if (Math.abs(keyframe.time - time) < 1e-8) return;
    keyframe.time = time;
    action.keyframes.sort((first, second) => first.time - second.time);
    this.updatePositionActionRange(action);
    this.selectedId = action.target;
    this.selectedKeyframeId = keyframeId;
    this.time = time;
    this.changed();
  }

  togglePositionLock(actionId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (action?.kind !== 'move') return;
    action.locked = !action.locked;
    this.changed();
  }

  changeActionKind(actionId: string, kind: AnimationKind): void {
    const index = this.project.actions.findIndex((item) => item.id === actionId);
    const existing = this.project.actions[index];
    if (!existing || existing.kind === kind || (existing.kind === 'move' && existing.locked)) return;
    if (kind === 'move') {
      if (this.positionAction(existing.target)) return;
      const state = evaluateScene(this.project, this.time).find((object) => object.id === existing.target);
      if (!state) return;
      const duration = Math.min(1, this.project.duration);
      const start = Math.min(this.time, this.project.duration - duration);
      const position: [number, number] = [state.x, state.y];
      this.project.actions[index] = {
        id: existing.id,
        target: existing.target,
        kind: 'move',
        start,
        duration,
        locked: false,
        keyframes: [
          { id: crypto.randomUUID(), time: start, value: [...position] },
          { id: crypto.randomUUID(), time: start + duration, value: [...position] },
        ],
      };
      const action = this.project.actions[index];
      if (action?.kind === 'move') {
        this.selectedId = action.target;
        this.selectedKeyframeId = action.keyframes[0]?.id ?? null;
        this.time = start;
      }
    } else {
      if (existing.kind === 'move') this.selectedKeyframeId = null;
      this.project.actions[index] = this.createTweenAction(existing, kind);
    }
    this.changed();
  }

  removeSelectedKeyframe(): void {
    const found = this.findSelectedKeyframe();
    if (!found || found.action.locked) return;
    const { action, keyframe } = found;
    const object = this.project.objects.find((item) => item.id === action.target);
    if (!object) return;
    if (action.keyframes.length === 1) {
      const current = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
      if (current) {
        object.x = current.x;
        object.y = current.y;
      }
      this.project.actions = this.project.actions.filter((item) => item.id !== action.id);
    } else {
      action.keyframes = action.keyframes.filter((item) => item.id !== keyframe.id);
      this.updatePositionActionRange(action);
    }
    this.selectedKeyframeId = null;
    this.changed();
  }

  private positionAction(targetId: string): PositionAnimationAction | undefined {
    const selected = this.findSelectedKeyframe();
    if (selected?.action.target === targetId) return selected.action;
    return [...this.project.actions]
      .reverse()
      .find(
        (action): action is PositionAnimationAction => action.target === targetId && action.kind === 'move',
      );
  }

  private keyframeAtTime(
    action: PositionAnimationAction,
    time: number,
  ): PositionAnimationAction['keyframes'][number] | undefined {
    return action.keyframes.find((keyframe) => Math.abs(keyframe.time - time) < 1e-8);
  }

  private writePositionKeyframe(
    action: PositionAnimationAction,
    time: number,
    x: number,
    y: number,
    preferredId?: string,
  ): PositionAnimationAction['keyframes'][number] {
    const keyframe =
      action.keyframes.find((item) => item.id === preferredId) ?? this.keyframeAtTime(action, time);
    if (keyframe) {
      keyframe.value = [x, y];
      return keyframe;
    }
    const created = { id: crypto.randomUUID(), time, value: [x, y] as [number, number] };
    action.keyframes.push(created);
    action.keyframes.sort((first, second) => first.time - second.time);
    this.updatePositionActionRange(action);
    return created;
  }

  private updatePositionActionRange(action: PositionAnimationAction): void {
    const first = action.keyframes[0];
    const last = action.keyframes.at(-1);
    if (!first || !last) return;
    action.start = first.time;
    action.duration = last.time - first.time;
  }

  private findSelectedKeyframe():
    { action: PositionAnimationAction; keyframe: PositionAnimationAction['keyframes'][number] } | undefined {
    if (!this.selectedKeyframeId) return undefined;
    for (const action of this.project.actions) {
      if (action.kind !== 'move') continue;
      const keyframe = action.keyframes.find((item) => item.id === this.selectedKeyframeId);
      if (keyframe) return { action, keyframe };
    }
    return undefined;
  }

  private clearSelectedKeyframeIfTimeChanged(time: number): void {
    const selected = this.findSelectedKeyframe();
    if (selected && Math.abs(selected.keyframe.time - time) >= 1e-8) this.selectedKeyframeId = null;
  }

  private createTweenAction(
    existing: AnimationAction,
    kind: Exclude<AnimationKind, 'move'>,
  ): TweenAnimationAction {
    const object = this.project.objects.find((item) => item.id === existing.target);
    const values: Record<Exclude<AnimationKind, 'move'>, { from: number[]; to: number[] }> = {
      rotate: { from: [object?.rotation ?? 0], to: [(object?.rotation ?? 0) + 360] },
      scale: {
        from: [object?.scaleX ?? 1, object?.scaleY ?? 1],
        to: [(object?.scaleX ?? 1) * 1.3, (object?.scaleY ?? 1) * 1.3],
      },
      fade: { from: [0], to: [1] },
      bounce: { from: [0], to: [65] },
      pulse: { from: [0], to: [0.2] },
      shake: { from: [3, 2], to: [10, 5] },
      typewriter: { from: [0], to: [1] },
    };
    return {
      id: existing.id,
      target: existing.target,
      kind,
      start: existing.start,
      duration: Math.max(1 / this.project.fps, existing.duration),
      ...values[kind],
      ease: 'easeInOut',
    };
  }

  newProject() {
    if (this.dirty && !confirm('Les modifications ne sont pas enregistrées. Continuer ?')) return;
    this.project = { ...createDemoProject(), name: 'Nouveau projet', objects: [], actions: [] };
    this.selectedId = null;
    this.selectedKeyframeId = null;
    this.time = 0;
    this.playing = false;
    this.changed();
    this.fit();
  }
  loadDemo() {
    this.project = createDemoProject();
    this.selectedId = this.project.objects[0]?.id ?? null;
    this.selectedKeyframeId = null;
    this.time = 0;
    this.changed();
  }
  async open() {
    if (this.dirty && !confirm('Les modifications ne sont pas enregistrées. Continuer ?')) return;
    try {
      const project = await this.projectFiles.openProject();
      if (!project) return;
      await this.renderer.prepareImages(project);
      this.project = project;
      this.selectedId = this.project.objects[0]?.id || null;
      this.selectedKeyframeId = null;
      this.dirty = false;
      this.undoHistory.length = 0;
      this.redoHistory.length = 0;
      this.historySnapshot = this.serializeProject();
      this.fit();
    } catch (error) {
      console.error('Unable to open the project.', error);
      alert('Le projet est invalide ou une image référencée est illisible.');
    }
  }
  async save() {
    try {
      if (await this.projectFiles.saveProject(this.project)) {
        this.dirty = false;
        this.changeDetector.detectChanges();
      }
    } catch (error) {
      console.error('Unable to save the project.', error);
      alert('L’enregistrement du projet a échoué.');
    }
  }
  async saveAs() {
    await this.save();
  }
  async importImage(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      this.imageAssignmentTarget = null;
      return;
    }
    try {
      if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type)) {
        throw new Error('Choisissez une image PNG, JPEG ou SVG.');
      }
      const src = await this.readFileAsDataUrl(file);
      const image = new Image();
      image.src = src;
      await image.decode();
      await this.renderer.loadImage(src);
      this.zone.run(() => {
        const targetId = this.imageAssignmentTarget;
        const target = targetId ? this.project.objects.find((object) => object.id === targetId) : undefined;
        if (targetId && target?.kind === 'empty') {
          target.kind = 'image';
          target.width = image.width;
          target.height = image.height;
          target.src = src;
        } else if (!targetId) {
          const id = crypto.randomUUID();
          const scale = Math.min(1, 600 / image.width, 600 / image.height);
          this.project.objects.push({
            id,
            name: file.name,
            kind: 'image',
            x: this.project.width / 2,
            y: this.project.height / 2,
            width: image.width,
            height: image.height,
            scaleX: scale,
            scaleY: scale,
            rotation: 0,
            opacity: 1,
            color: '#ffffff',
            text: '',
            visible: true,
            locked: false,
            src,
          });
          this.selectedId = id;
        }
        this.changed();
        this.changeDetector.detectChanges();
      });
    } catch (error) {
      console.error('Unable to import image.', error);
      alert(error instanceof Error ? error.message : 'Le chargement de cette image a échoué.');
    } finally {
      this.imageAssignmentTarget = null;
      input.value = '';
    }
  }
  async exportPng() {
    const was = this.playing;
    this.playing = false;
    this.render();
    try {
      const total = Math.ceil(this.project.duration * this.project.fps);
      const frames = await this.renderer.exportFrames(this.project, total);
      await this.projectFiles.exportPngSequence(frames, this.project.fps);
    } catch (error) {
      console.error('Unable to export the project.', error);
      alert('L’export de la séquence PNG a échoué.');
    } finally {
      this.playing = was;
      this.render();
    }
  }
}
