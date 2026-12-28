import { CommonModule } from '@angular/common';
import type { ElementRef, OnDestroy } from '@angular/core';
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
import type {
  AnimationAction,
  AnimationKeyframe,
  KeyframedAnimationAction,
  Project,
} from '../../core/models/project.model';

@Component({
  selector: 'lae-timeline-panel',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './timeline-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimelinePanelComponent implements OnDestroy {
  @ViewChild('durationInput', { static: true }) durationInputRef!: ElementRef<HTMLInputElement>;
  @ViewChild('timelineScroll', { static: true }) timelineScrollRef!: ElementRef<HTMLDivElement>;
  @ViewChild('timelineAxis', { static: true }) timelineAxisRef!: ElementRef<HTMLDivElement>;
  @Input({ required: true }) project!: Project;
  @Input() time = 0;
  @Input() playing = false;
  @Input() pivotEditing = false;
  @Input() loop = true;
  @Input() selectedKeyframeId: string | null = null;
  @Input() selectedActionId: string | null = null;
  @Input() animationMessage: string | null = null;
  @Output() seekTime = new EventEmitter<number>();
  @Output() togglePlayback = new EventEmitter<void>();
  @Output() loopChange = new EventEmitter<boolean>();
  @Output() selectObject = new EventEmitter<string>();
  @Output() selectAction = new EventEmitter<{ objectId: string; actionId: string }>();
  @Output() actionChanged = new EventEmitter<void>();
  @Output() beginActionEdit = new EventEmitter<void>();
  @Output() endActionEdit = new EventEmitter<void>();
  @Output() selectKeyframe = new EventEmitter<{ actionId: string; keyframeId: string }>();
  @Output() moveKeyframe = new EventEmitter<{ actionId: string; keyframeId: string; time: number }>();
  @Output() toggleActionLock = new EventEmitter<string>();
  @Output() actionTimingChange = new EventEmitter<{ actionId: string; start: number; duration: number }>();
  @Output() durationChange = new EventEmitter<number>();
  durationDraft: number | null | undefined;
  durationError: string | null = null;
  zoomPercent = 100;
  private readonly changeDetector = inject(ChangeDetectorRef);
  private timelineResizeObserver?: ResizeObserver;
  private timelineViewportWidth = 0;
  private timelineLabelWidth = 0;
  private timelineHorizontalPadding = 0;
  private readonly timeFormatter = new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 6,
    useGrouping: false,
  });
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

  get timelineContentWidth(): number {
    const viewportWidth = this.timelineViewportWidth;
    const fittedAxisWidth = Math.max(
      0,
      viewportWidth - this.timelineLabelWidth - this.timelineHorizontalPadding,
    );
    return Math.max(
      viewportWidth,
      this.timelineLabelWidth + this.timelineHorizontalPadding + (fittedAxisWidth * this.zoomPercent) / 100,
    );
  }

  get timeAxisWidth(): number {
    return this.timelineAxisRef?.nativeElement.clientWidth ?? 0;
  }

  get ticks(): number[] {
    const duration = Math.max(0, this.project.duration);
    if (duration === 0) return [0];
    const interval = this.tickInterval(duration);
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

  get durationScale(): number {
    return Math.max(0.001, this.project.duration);
  }

  syncPlaybackState(time: number, playing: boolean, selectedKeyframeId: string | null): void {
    this.time = time;
    this.playing = playing;
    this.selectedKeyframeId = selectedKeyframeId;
    this.changeDetector.detectChanges();
  }

  syncProjectState(project: Project, time: number): void {
    this.project = project;
    this.time = time;
    this.durationDraft = undefined;
    this.durationError = null;
    this.changeDetector.detectChanges();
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
      this.durationError = 'Saisissez une durée positive valide.';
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
    const minimumDuration = this.project.actions.reduce((minimum, action) => {
      const animationEnd = action.start + action.duration;
      const lastKeyframe =
        action.kind === 'move' || action.kind === 'point'
          ? Math.max(...action.keyframes.map((keyframe) => keyframe.time))
          : 0;
      return Math.max(minimum, animationEnd, lastKeyframe);
    }, 0);
    if (requestedDuration + 1e-8 < minimumDuration) {
      const formattedMinimum = this.formatTick(minimumDuration);
      this.durationError =
        `La durée minimale autorisée est de ${formattedMinimum} s, ` +
        'car une animation ou une image clé atteint cet instant.';
      this.durationDraft = undefined;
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
    this.changeDetector.detectChanges();
    scroll.scrollLeft =
      nextZoom === 100 ? 0 : (this.time / this.durationScale) * this.timeAxisWidth - playheadPosition;
  }

  changeZoom(delta: number): void {
    this.setZoom(this.zoomPercent + delta);
  }

  fitTimeline(): void {
    this.zoomPercent = 100;
    this.changeDetector.detectChanges();
    this.timelineScrollRef.nativeElement.scrollLeft = 0;
  }

  formatTick(time: number): string {
    return this.timeFormatter.format(time);
  }

  private tickInterval(duration: number): number {
    const minimumSpacing = 72;
    const targetInterval = (duration * minimumSpacing) / Math.max(1, this.timeAxisWidth);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(targetInterval, 1e-6)));
    return [1, 2, 5, 10].map((factor) => factor * magnitude).find((interval) => interval >= targetInterval)!;
  }

  private resizeTimeline(): void {
    const scroll = this.timelineScrollRef.nativeElement;
    const oldAxisWidth = this.timelineAxisRef.nativeElement.clientWidth;
    const oldScrollLeft = scroll.scrollLeft;
    this.timelineViewportWidth = scroll.clientWidth;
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
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
    this.selectKeyframe.emit({ actionId: action.id, keyframeId: keyframe.id });
    if (action.locked) return;
    const axis = (event.currentTarget as HTMLElement).parentElement;
    if (!axis) return;
    const bounds = axis.getBoundingClientRect();
    this.keyframeEditController?.abort();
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
      time: progress * this.project.duration,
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
    const secondsPerPixel = this.project.duration / Math.max(1, edit.width);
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
    return this.project.actions.filter((action) => action.target === objectId);
  }

  isKeyframedAction(action: AnimationAction): action is KeyframedAnimationAction {
    return (
      action.kind === 'move' ||
      action.kind === 'point' ||
      ((action.kind === 'rotate' || action.kind === 'scale' || action.kind === 'fade') &&
        Array.isArray(action.keyframes))
    );
  }

  actionLabel(action: AnimationAction): string {
    if (action.kind === 'point') {
      const object = this.project.objects.find((item) => item.id === action.target);
      const index = object?.geometryPoints?.findIndex((point) => point.id === action.pointId) ?? -1;
      const pointName =
        object?.kind === 'polyline' || object?.kind === 'bezier' || object?.kind === 'polygon'
          ? `Point ${index + 1}`
          : `Point ${String.fromCharCode(65 + index)}`;
      const propertyName = {
        position: 'Position',
        incomingTangent: 'Tangente entrante',
        outgoingTangent: 'Tangente sortante',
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
    return {
      move: 'Déplacer',
      rotate: 'Rotation',
      scale: 'Échelle',
      fade: 'Opacité',
      bounce: 'Rebond',
      pulse: 'Pulsation',
      shake: 'Tremblement',
      typewriter: 'Écriture',
      point: 'Position du point',
    }[kind];
  }

  ngOnDestroy(): void {
    this.timelineResizeObserver?.disconnect();
    this.actionEditController?.abort();
    this.keyframeEditController?.abort();
  }
}
