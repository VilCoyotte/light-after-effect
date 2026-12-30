import { CommonModule } from '@angular/common';
import type { ElementRef, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  Output,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/services/i18n.service';
import { TranslatePipe } from '../../core/services/translate.pipe';
import type {
  AnimationAction,
  AnimationKeyframe,
  KeyframedAnimationAction,
  Project,
  SceneObject,
} from '../../core/models/project.model';

@Component({
  selector: 'lae-timeline-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslatePipe],
  templateUrl: './timeline-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimelinePanelComponent implements OnDestroy, OnChanges {
  @ViewChild('durationInput', { static: true }) durationInputRef!: ElementRef<HTMLInputElement>;
  @ViewChild('timelineScroll', { static: true }) timelineScrollRef!: ElementRef<HTMLDivElement>;
  @ViewChild('timelineAxis', { static: true }) timelineAxisRef!: ElementRef<HTMLDivElement>;
  @ViewChild('currentTime') currentTimeRef!: ElementRef<HTMLSpanElement>;
  @ViewChild('scrubber') scrubberRef!: ElementRef<HTMLInputElement>;
  @ViewChild('playButton') playButtonRef!: ElementRef<HTMLButtonElement>;
  @Input({ required: true }) project!: Project;
  time = 0;
  @Input() playing = false;
  @Input() pivotEditing = false;
  @Input() loop = true;
  @Input() selectedKeyframeId: string | null = null;
  @Input() selectedActionId: string | null = null;
  @Input() selectedObjectIds: string[] = [];
  @Input() expandedGroupIds: string[] = [];
  @Input() animationMessage: string | null = null;
  @Output() seekTime = new EventEmitter<number>();
  @Output() togglePlayback = new EventEmitter<void>();
  @Output() loopChange = new EventEmitter<boolean>();
  @Output() selectObject = new EventEmitter<string>();
  @Output() selectionRequested = new EventEmitter<{ id: string; control: boolean; shift: boolean }>();
  @Output() groupExpansionRequested = new EventEmitter<string>();
  @Output() enterGroupRequested = new EventEmitter<string>();
  @Output() selectAction = new EventEmitter<{ objectId: string; actionId: string }>();
  @Output() actionChanged = new EventEmitter<void>();
  @Output() beginActionEdit = new EventEmitter<void>();
  @Output() endActionEdit = new EventEmitter<void>();
  @Output() selectKeyframe = new EventEmitter<{ actionId: string; keyframeId: string }>();
  @Output() moveKeyframe = new EventEmitter<{ actionId: string; keyframeId: string; time: number }>();
  @Output() toggleActionLock = new EventEmitter<string>();
  @Output() actionTimingChange = new EventEmitter<{ actionId: string; start: number; duration: number }>();
  @Output() durationChange = new EventEmitter<number>();
  @Output() lifetimeChange = new EventEmitter<{
    objectId: string;
    start: number;
    end: number;
    linked: boolean;
  }>();
  @Output() beginLifetimeShift = new EventEmitter<string>();
  @Output() shiftLifetime = new EventEmitter<{ objectId: string; delta: number }>();
  @Output() objectShiftBlocked = new EventEmitter<string>();
  @Output() endLifetimeShift = new EventEmitter<void>();
  durationDraft: number | null | undefined;
  durationError: string | null = null;
  zoomPercent = 100;
  timelineContentWidth = 0;
  durationScale = 0.001;
  ticks: number[] = [0];
  visibleObjects: { object: SceneObject; depth: number; hasChildren: boolean }[] = [];
  private readonly changeDetector = inject(ChangeDetectorRef);
  private timelineResizeObserver?: ResizeObserver;
  private timelineViewportWidth = 0;
  private timelineLabelWidth = 0;
  private timelineHorizontalPadding = 0;
  private readonly i18n = inject(I18nService);
  private readonly actionsByObject = new Map<string, AnimationAction[]>();
  private readonly objectsById = new Map<string, SceneObject>();
  private readonly formattedTickCache = new Map<number, string>();
  private tickFormatterLanguage = '';
  private tickFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6, useGrouping: false });
  private lastRenderedPlaying: boolean | undefined;
  private actionEdit: {
    action: AnimationAction;
    startX: number;
    start: number;
    duration: number;
    width: number;
    resize: boolean;
  } | null = null;
  private actionEditController?: AbortController;
  private keyframeEdit: {
    action: KeyframedAnimationAction;
    keyframe: AnimationKeyframe<readonly number[]>;
    left: number;
    width: number;
  } | null = null;
  private keyframeEditController?: AbortController;
  private lifetimeEdit: {
    object: SceneObject;
    startX: number;
    width: number;
    start: number;
    end: number;
    mode: 'start' | 'end' | 'shift';
    lastDelta: number;
  } | null = null;
  private lifetimeEditController?: AbortController;

  private buildVisibleObjects(): { object: SceneObject; depth: number; hasChildren: boolean }[] {
    const children = new Map<string, SceneObject[]>();
    for (const object of this.project.objects) {
      if (!object.parentId) continue;
      const current = children.get(object.parentId) ?? [];
      current.push(object);
      children.set(object.parentId, current);
    }
    const result: { object: SceneObject; depth: number; hasChildren: boolean }[] = [];
    const append = (object: SceneObject, depth: number, ancestors: Set<string>) => {
      const members = children.get(object.id) ?? [];
      result.push({ object, depth, hasChildren: members.length > 0 });
      if (object.kind !== 'group' || !this.expandedGroupIds.includes(object.id) || ancestors.has(object.id))
        return;
      const next = new Set(ancestors).add(object.id);
      for (const member of members) append(member, depth + 1, next);
    };
    for (const object of this.project.objects) if (!object.parentId) append(object, 0, new Set());
    return result;
  }

  toggleGroupExpansion(event: MouseEvent, id: string): void {
    event.stopPropagation();
    this.groupExpansionRequested.emit(id);
  }

  enterGroup(event: MouseEvent, object: SceneObject): void {
    if (event.detail < 2 || object.kind !== 'group') return;
    event.stopPropagation();
    this.enterGroupRequested.emit(object.id);
  }

  private calculateTimelineContentWidth(): number {
    const viewportWidth = this.timelineViewportWidth;
    const fittedAxisWidth = Math.max(
      0,
      viewportWidth - this.timelineLabelWidth - this.timelineHorizontalPadding,
    );
    const timeExtent = this.durationScale;
    return Math.max(
      viewportWidth,
      this.timelineLabelWidth +
        this.timelineHorizontalPadding +
        ((fittedAxisWidth * this.zoomPercent) / 100) * (timeExtent / this.durationScale),
    );
  }

  get timeAxisWidth(): number {
    return this.timelineAxisRef?.nativeElement.clientWidth ?? 0;
  }

  private calculateTicks(): number[] {
    const duration = Math.max(0, this.project.duration);
    if (duration === 0) return [0];
    const axisWidth = Math.max(
      0,
      this.timelineContentWidth - this.timelineLabelWidth - this.timelineHorizontalPadding,
    );
    const interval = this.tickInterval(duration, axisWidth);
    const ticks = Array.from(
      { length: Math.floor(duration / interval) + 1 },
      (_value, index) => index * interval,
    );
    const lastTick = ticks.at(-1) ?? 0;
    if (duration - lastTick > interval * 1e-8) {
      if (duration - lastTick < interval * 0.65 && ticks.length > 1) ticks.pop();
      ticks.push(duration);
    }
    return ticks;
  }

  private calculateTimeExtent(): number {
    let timeExtent = this.project.duration;
    for (const object of this.project.objects) {
      timeExtent = Math.max(timeExtent, object.lifetimeStart ?? 0);
      if (object.lifetimeEndLinked === false)
        timeExtent = Math.max(timeExtent, object.lifetimeEnd ?? this.project.duration);
    }
    for (const action of this.project.actions) {
      timeExtent = Math.max(timeExtent, action.start + action.duration);
      for (const keyframe of this.actionKeyframes(action)) timeExtent = Math.max(timeExtent, keyframe.time);
    }
    return timeExtent;
  }

  syncPlaybackState(time: number, playing: boolean, selectedKeyframeId: string | null): void {
    this.time = time;
    this.playing = playing;
    this.updatePlaybackDom(selectedKeyframeId);
  }

  syncTimelineTime(time: number, selectedKeyframeId: string | null): void {
    this.time = time;
    this.updatePlaybackDom(selectedKeyframeId);
  }

  syncProjectState(project: Project, time: number): void {
    this.project = project;
    this.time = time;
    this.durationDraft = undefined;
    this.durationError = null;
    this.rebuildTimelineData();
    this.updatePlaybackDom(this.selectedKeyframeId);
    this.changeDetector.detectChanges();
  }

  private updatePlaybackDom(selectedKeyframeId: string | null): void {
    const timecode = `${this.time.toFixed(2)} s`;
    if (this.currentTimeRef && this.currentTimeRef.nativeElement.textContent !== timecode)
      this.currentTimeRef.nativeElement.textContent = timecode;
    if (this.scrubberRef) this.scrubberRef.nativeElement.value = String(this.time);
    if (this.playButtonRef && this.lastRenderedPlaying !== this.playing) {
      this.playButtonRef.nativeElement.textContent = this.playing ? 'Ⅱ' : '▶';
      this.lastRenderedPlaying = this.playing;
    }
    if (this.selectedKeyframeId === selectedKeyframeId) return;
    this.timelineScrollRef.nativeElement
      .querySelector('.timeline-keyframe.selected')
      ?.classList.remove('selected');
    if (selectedKeyframeId) {
      this.timelineScrollRef.nativeElement
        .querySelector(`[data-keyframe-id="${CSS.escape(selectedKeyframeId)}"]`)
        ?.classList.add('selected');
    }
    this.selectedKeyframeId = selectedKeyframeId;
  }

  private rebuildTimelineData(): void {
    this.ensureTickFormatter();
    this.durationScale = Math.max(0.001, this.calculateTimeExtent());
    this.timelineContentWidth = this.calculateTimelineContentWidth();
    this.ticks = this.calculateTicks();
    this.visibleObjects = this.buildVisibleObjects();
    this.objectsById.clear();
    this.actionsByObject.clear();
    for (const object of this.project.objects) this.objectsById.set(object.id, object);
    for (const action of this.project.actions) {
      const actions = this.actionsByObject.get(action.target) ?? [];
      actions.push(action);
      this.actionsByObject.set(action.target, actions);
    }
    this.formattedTickCache.clear();
    for (const tick of this.ticks) this.formattedTickCache.set(tick, this.tickFormatter.format(tick));
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['project'] || changes['expandedGroupIds']) this.rebuildTimelineData();
  }

  updateDurationDraft(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    this.durationDraft = Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber;
  }

  ngAfterViewInit(): void {
    const scroll = this.timelineScrollRef.nativeElement;
    const layout = getComputedStyle(scroll);
    this.timelineLabelWidth = Number.parseFloat(layout.getPropertyValue('--timeline-label-width'));
    this.timelineHorizontalPadding =
      Number.parseFloat(layout.getPropertyValue('--timeline-horizontal-padding')) * 2;
    this.timelineViewportWidth = scroll.clientWidth;
    this.rebuildTimelineData();
    this.timelineResizeObserver = new ResizeObserver(() => this.resizeTimeline());
    this.timelineResizeObserver.observe(this.timelineScrollRef.nativeElement);
    this.changeDetector.detectChanges();
  }

  commitDuration(event?: Event): void {
    if (event) {
      event.preventDefault();
      (event.currentTarget as HTMLInputElement).blur();
      return;
    }
    if (this.durationDraft === undefined) return;
    const requestedDuration = this.durationDraft;
    if (requestedDuration === null || !Number.isFinite(requestedDuration) || requestedDuration <= 0) {
      this.durationError = this.i18n.translate('errors.duration');
      this.durationDraft = undefined;
      this.durationInputRef.nativeElement.value = String(this.project.duration);
      this.changeDetector.detectChanges();
      return;
    }
    if (requestedDuration === this.project.duration) {
      this.durationDraft = undefined;
      this.durationError = null;
      this.durationInputRef.nativeElement.value = String(this.project.duration);
      this.changeDetector.detectChanges();
      return;
    }
    this.durationDraft = undefined;
    this.durationError = null;
    this.durationChange.emit(requestedDuration);
  }

  commitDurationAfterArrow(event: KeyboardEvent): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') this.commitDuration();
  }

  setZoom(value: number): void {
    if (!Number.isFinite(value)) return;
    const nextZoom = Math.max(100, Math.min(1600, value));
    if (nextZoom === this.zoomPercent) return;
    const scroll = this.timelineScrollRef.nativeElement;
    const oldAxisWidth = this.timeAxisWidth;
    const playheadPosition = (this.time / this.durationScale) * oldAxisWidth - scroll.scrollLeft;
    this.zoomPercent = nextZoom;
    this.rebuildTimelineData();
    this.changeDetector.detectChanges();
    scroll.scrollLeft =
      nextZoom === 100 ? 0 : (this.time / this.durationScale) * this.timeAxisWidth - playheadPosition;
  }

  changeZoom(delta: number): void {
    this.setZoom(this.zoomPercent + delta);
  }

  fitTimeline(): void {
    this.zoomPercent = 100;
    this.rebuildTimelineData();
    this.changeDetector.detectChanges();
    this.timelineScrollRef.nativeElement.scrollLeft = 0;
  }

  formatTick(time: number): string {
    this.ensureTickFormatter();
    let formatted = this.formattedTickCache.get(time);
    if (formatted === undefined) {
      formatted = this.tickFormatter.format(time);
      this.formattedTickCache.set(time, formatted);
    }
    return formatted;
  }

  private ensureTickFormatter(): void {
    const language = this.i18n.language();
    if (language === this.tickFormatterLanguage) return;
    this.tickFormatterLanguage = language;
    const locale = { en: 'en-US', fr: 'fr-FR', es: 'es-ES' }[language];
    this.tickFormatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 6, useGrouping: false });
    this.formattedTickCache.clear();
  }

  lifetimeStart(object: SceneObject): number {
    return object.lifetimeStart ?? 0;
  }

  lifetimeEnd(object: SceneObject): number {
    return object.lifetimeEndLinked === false
      ? (object.lifetimeEnd ?? this.project.duration)
      : this.project.duration;
  }

  lifetimeVisible(object: SceneObject): boolean {
    return this.lifetimeEnd(object) > this.lifetimeStart(object);
  }

  lifetimeWidth(object: SceneObject): number {
    return Math.max(0, this.lifetimeEnd(object) - this.lifetimeStart(object));
  }

  isTimeInLifetime(object: SceneObject, time: number): boolean {
    return time >= this.lifetimeStart(object) && time < this.lifetimeEnd(object);
  }

  animationBarBackground(object: SceneObject, action: AnimationAction): string | null {
    const start = action.start;
    const end = start + action.duration;
    const lifeStart = this.lifetimeStart(object);
    const lifeEnd = this.lifetimeEnd(object);
    const duration = Math.max(1e-8, end - start);
    const visibleStart = Math.max(0, Math.min(100, ((lifeStart - start) / duration) * 100));
    const visibleEnd = Math.max(visibleStart, Math.min(100, ((lifeEnd - start) / duration) * 100));
    if (visibleStart <= 0 && visibleEnd >= 100) return null;
    return `linear-gradient(to right, #716b80 0 ${visibleStart}%, #564c83 ${visibleStart}% ${visibleEnd}%, #716b80 ${visibleEnd}% 100%)`;
  }

  updateLifetimeStart(object: SceneObject, value: number): void {
    const end = this.lifetimeEnd(object);
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const start = Math.max(0, Math.min(end - frame, Math.round(value * this.project.fps) / this.project.fps));
    this.lifetimeChange.emit({ objectId: object.id, start, end, linked: object.lifetimeEndLinked !== false });
  }

  updateLifetimeEnd(object: SceneObject, value: number): void {
    const start = this.lifetimeStart(object);
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const end = Math.max(
      start + frame,
      Math.min(this.project.duration, Math.round(value * this.project.fps) / this.project.fps),
    );
    this.lifetimeChange.emit({ objectId: object.id, start, end, linked: false });
  }

  startLifetimeEdit(event: PointerEvent, object: SceneObject): void {
    event.preventDefault();
    event.stopPropagation();
    const target = event.target;
    const handle = target instanceof HTMLElement ? target.closest('.lifetime-grip') : null;
    const barBounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const mode =
      handle?.classList.contains('lifetime-start-grip') || Math.abs(event.clientX - barBounds.left) <= 8
        ? 'start'
        : handle?.classList.contains('lifetime-end-grip') || Math.abs(event.clientX - barBounds.right) <= 8
          ? 'end'
          : 'shift';
    if (
      mode === 'shift' &&
      this.project.actions.some(
        (action) => action.target === object.id && action.locked && this.actionHasKeyframes(action),
      )
    ) {
      this.objectShiftBlocked.emit(object.id);
      return;
    }
    const axis = event.currentTarget as HTMLElement;
    const bounds = axis.parentElement?.getBoundingClientRect();
    if (!bounds) return;
    this.lifetimeEditController?.abort();
    this.lifetimeEditController = new AbortController();
    this.lifetimeEdit = {
      object,
      startX: event.clientX,
      width: bounds.width,
      start: this.lifetimeStart(object),
      end: this.lifetimeEnd(object),
      mode,
      lastDelta: 0,
    };
    if (mode === 'shift') this.beginLifetimeShift.emit(object.id);
    this.beginActionEdit.emit();
    window.addEventListener('pointermove', this.updateLifetimeEdit, {
      signal: this.lifetimeEditController.signal,
    });
    window.addEventListener('pointerup', this.finishLifetimeEdit, {
      signal: this.lifetimeEditController.signal,
      once: true,
    });
    window.addEventListener('pointercancel', this.finishLifetimeEdit, {
      signal: this.lifetimeEditController.signal,
      once: true,
    });
  }

  private actionHasKeyframes(action: AnimationAction): boolean {
    return action.kind === 'move' || action.kind === 'point' || Boolean(action.keyframes?.length);
  }

  private actionKeyframes(action: AnimationAction): readonly AnimationKeyframe<readonly number[]>[] {
    return action.kind === 'move' || action.kind === 'point' ? action.keyframes : (action.keyframes ?? []);
  }

  private readonly updateLifetimeEdit = (event: PointerEvent): void => {
    const edit = this.lifetimeEdit;
    if (!edit) return;
    const rawDelta = ((event.clientX - edit.startX) / Math.max(1, edit.width)) * this.durationScale;
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const delta = Math.round(rawDelta / frame) * frame;
    if (edit.mode === 'shift') {
      const step = delta - edit.lastDelta;
      if (Math.abs(step) < 1e-8) return;
      edit.lastDelta = delta;
      this.shiftLifetime.emit({ objectId: edit.object.id, delta: step });
      return;
    }
    if (edit.mode === 'start') {
      const start = Math.max(0, Math.min(edit.end - frame, edit.start + delta));
      this.lifetimeChange.emit({
        objectId: edit.object.id,
        start,
        end: edit.end,
        linked: edit.object.lifetimeEndLinked !== false,
      });
    } else {
      const end = Math.max(edit.start + frame, Math.min(this.project.duration, edit.end + delta));
      this.lifetimeChange.emit({ objectId: edit.object.id, start: edit.start, end, linked: false });
    }
  };

  private readonly finishLifetimeEdit = (): void => {
    if (!this.lifetimeEdit) return;
    const mode = this.lifetimeEdit.mode;
    this.lifetimeEdit = null;
    this.lifetimeEditController?.abort();
    this.lifetimeEditController = undefined;
    if (mode === 'shift') this.endLifetimeShift.emit();
    this.endActionEdit.emit();
  };

  private tickInterval(duration: number, axisWidth: number): number {
    const minimumSpacing = 72;
    const compositionAxisWidth = axisWidth * (duration / this.durationScale);
    const targetInterval = (duration * minimumSpacing) / Math.max(1, compositionAxisWidth);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(targetInterval, 1e-6)));
    return [1, 2, 5, 10].map((factor) => factor * magnitude).find((interval) => interval >= targetInterval)!;
  }

  private resizeTimeline(): void {
    const scroll = this.timelineScrollRef.nativeElement;
    const oldAxisWidth = this.timelineAxisRef.nativeElement.clientWidth;
    const oldScrollLeft = scroll.scrollLeft;
    this.timelineViewportWidth = scroll.clientWidth;
    this.rebuildTimelineData();
    this.changeDetector.detectChanges();
    scroll.scrollLeft =
      this.zoomPercent === 100 || oldAxisWidth === 0
        ? 0
        : (oldScrollLeft / oldAxisWidth) * this.timeAxisWidth;
  }

  startActionEdit(event: PointerEvent, action: AnimationAction): void {
    if (action.kind === 'move' || action.locked) return;
    const target = event.target;
    const block = event.currentTarget as HTMLElement;
    const track = block.parentElement;
    if (!track) return;
    event.preventDefault();
    event.stopPropagation();
    this.actionEditController?.abort();
    this.actionEditController = new AbortController();
    this.actionEdit = {
      action,
      startX: event.clientX,
      start: action.start,
      duration: action.duration,
      width: track.clientWidth,
      resize: target instanceof HTMLElement && target.classList.contains('block-resize-grip'),
    };
    this.beginActionEdit.emit();
    window.addEventListener('pointermove', this.updateActionEdit, {
      signal: this.actionEditController.signal,
    });
    window.addEventListener('pointerup', this.finishActionEdit, {
      signal: this.actionEditController.signal,
      once: true,
    });
    window.addEventListener('pointercancel', this.finishActionEdit, {
      signal: this.actionEditController.signal,
      once: true,
    });
  }

  startKeyframeEdit(
    event: PointerEvent,
    action: KeyframedAnimationAction,
    keyframe: AnimationKeyframe<readonly number[]>,
  ): void {
    if (action.kind === 'move' && this.objectsById.get(action.target)?.pathTargetId) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
    this.selectKeyframe.emit({ actionId: action.id, keyframeId: keyframe.id });
    if (action.locked) return;
    const axis = (event.currentTarget as HTMLElement).parentElement;
    if (!axis) return;
    const bounds = axis.getBoundingClientRect();
    this.keyframeEditController?.abort();
    this.lifetimeEditController?.abort();
    this.keyframeEditController = new AbortController();
    this.keyframeEdit = { action, keyframe, left: bounds.left, width: bounds.width };
    this.beginActionEdit.emit();
    window.addEventListener('pointermove', this.updateKeyframeEdit, {
      signal: this.keyframeEditController.signal,
    });
    window.addEventListener('pointerup', this.finishKeyframeEdit, {
      signal: this.keyframeEditController.signal,
      once: true,
    });
    window.addEventListener('pointercancel', this.finishKeyframeEdit, {
      signal: this.keyframeEditController.signal,
      once: true,
    });
  }

  private readonly updateKeyframeEdit = (event: PointerEvent): void => {
    const edit = this.keyframeEdit;
    if (!edit || edit.action.locked) return;
    const progress = Math.max(0, Math.min(1, (event.clientX - edit.left) / Math.max(1, edit.width)));
    this.moveKeyframe.emit({
      actionId: edit.action.id,
      keyframeId: edit.keyframe.id,
      time: progress * this.durationScale,
    });
  };

  private readonly finishKeyframeEdit = (): void => {
    if (!this.keyframeEdit) return;
    this.keyframeEdit = null;
    this.keyframeEditController?.abort();
    this.keyframeEditController = undefined;
    this.endActionEdit.emit();
  };

  activateKeyframeFromKeyboard(
    event: MouseEvent,
    action: KeyframedAnimationAction,
    keyframe: AnimationKeyframe<readonly number[]>,
  ): void {
    event.stopPropagation();
    this.selectKeyframe.emit({ actionId: action.id, keyframeId: keyframe.id });
  }

  toggleTrackLock(event: MouseEvent, action: AnimationAction): void {
    event.stopPropagation();
    this.toggleActionLock.emit(action.id);
  }

  private readonly updateActionEdit = (event: PointerEvent): void => {
    if (!this.actionEdit) return;
    const edit = this.actionEdit;
    const secondsPerPixel = this.durationScale / Math.max(1, edit.width);
    const delta = (event.clientX - edit.startX) * secondsPerPixel;
    const duration = edit.resize
      ? Math.max(1 / this.project.fps, Math.min(this.project.duration - edit.start, edit.duration + delta))
      : edit.duration;
    const start = edit.resize
      ? edit.start
      : Math.max(0, Math.min(this.project.duration - edit.duration, edit.start + delta));
    this.actionTimingChange.emit({ actionId: edit.action.id, start, duration });
  };

  private readonly finishActionEdit = (): void => {
    if (!this.actionEdit) return;
    this.actionEdit = null;
    this.actionEditController?.abort();
    this.actionEditController = undefined;
    this.endActionEdit.emit();
  };

  actionsFor(objectId: string) {
    return this.actionsByObject.get(objectId) ?? [];
  }

  isKeyframedAction(action: AnimationAction): action is KeyframedAnimationAction {
    return (
      action.kind === 'move' ||
      action.kind === 'point' ||
      ((action.kind === 'rotate' ||
        action.kind === 'zIndex' ||
        action.kind === 'scale' ||
        action.kind === 'fade' ||
        action.kind === 'stroke' ||
        action.kind === 'textProgress' ||
        action.kind === 'pathProgress') &&
        Array.isArray(action.keyframes))
    );
  }

  actionLabel(action: AnimationAction): string {
    if (action.kind === 'point') {
      const object = this.objectsById.get(action.target);
      const index = object?.geometryPoints?.findIndex((point) => point.id === action.pointId) ?? -1;
      const pointName =
        object?.kind === 'polyline' || object?.kind === 'bezier' || object?.kind === 'polygon'
          ? this.i18n.translate('object.numberedPoint', { number: index + 1 })
          : this.i18n.translate('object.letteredPoint', { letter: String.fromCharCode(65 + index) });
      const propertyName = {
        position: this.i18n.translate('common.position'),
        incomingTangent: this.i18n.translate('object.incoming'),
        outgoingTangent: this.i18n.translate('object.outgoing'),
      }[action.property ?? 'position'];
      return `${pointName} · ${propertyName}`;
    }
    const matching = this.actionsFor(action.target)
      .filter((item) => item.kind === action.kind)
      .sort((first, second) => first.start - second.start || first.id.localeCompare(second.id));
    const index = matching.findIndex((item) => item.id === action.id);
    return `${this.actionName(action.kind)} ${index + 1}`;
  }

  actionName(kind: AnimationAction['kind']): string {
    const key = {
      move: 'animation.moveAction',
      zIndex: 'stacking.zIndex',
      rotate: 'animation.rotate',
      scale: 'animation.scale',
      fade: 'animation.fade',
      bounce: 'animation.bounce',
      pulse: 'animation.pulse',
      shake: 'animation.shake',
      typewriter: 'animation.typewriter',
      point: 'object.pointAnimation',
      stroke: 'animation.strokeProgress',
      textProgress: 'animation.textProgress',
      pathProgress: 'followPath.actionName',
      textPathOffset: 'textPath.offset',
      textPathDistance: 'textPath.distance',
      textPathSpacing: 'textPath.spacing',
    }[kind];
    return this.i18n.translate(key);
  }

  ngOnDestroy(): void {
    this.timelineResizeObserver?.disconnect();
    this.actionEditController?.abort();
    this.keyframeEditController?.abort();
  }
}
