import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  Output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  AnimationAction,
  AnimationKeyframe,
  AnimationKind,
  PositionAnimationAction,
  Project,
} from '../../core/models/project.model';

@Component({
  selector: 'lae-timeline-panel',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './timeline-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimelinePanelComponent {
  @Input({ required: true }) project!: Project;
  @Input() time = 0;
  @Input() playing = false;
  @Input() loop = true;
  @Input() selectedKeyframeId: string | null = null;
  @Output() seekTime = new EventEmitter<number>();
  @Output() togglePlayback = new EventEmitter<void>();
  @Output() loopChange = new EventEmitter<boolean>();
  @Output() selectObject = new EventEmitter<string>();
  @Output() actionChanged = new EventEmitter<void>();
  @Output() beginActionEdit = new EventEmitter<void>();
  @Output() endActionEdit = new EventEmitter<void>();
  @Output() selectKeyframe = new EventEmitter<{ actionId: string; keyframeId: string }>();
  @Output() moveKeyframe = new EventEmitter<{ actionId: string; keyframeId: string; time: number }>();
  @Output() toggleActionLock = new EventEmitter<string>();
  private readonly changeDetector = inject(ChangeDetectorRef);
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
    action: PositionAnimationAction;
    keyframe: AnimationKeyframe<[number, number]>;
    left: number;
    width: number;
  } | null = null;
  private keyframeEditController?: AbortController;

  get ticks(): number[] {
    const duration = Math.max(0, this.project.duration);
    if (duration === 0) return [0];
    const ticks = Array.from({ length: Math.ceil(duration) }, (_value, index) => index);
    return [...ticks, duration];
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
    this.changeDetector.detectChanges();
  }

  startActionEdit(event: PointerEvent, action: AnimationAction): void {
    if (action.kind === 'move') return;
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
    action: PositionAnimationAction,
    keyframe: AnimationKeyframe<[number, number]>,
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
    action: PositionAnimationAction,
    keyframe: AnimationKeyframe<[number, number]>,
  ): void {
    if (event.detail === 0) this.selectKeyframe.emit({ actionId: action.id, keyframeId: keyframe.id });
  }

  toggleTrackLock(event: MouseEvent, action: PositionAnimationAction): void {
    event.stopPropagation();
    this.toggleActionLock.emit(action.id);
  }

  private readonly updateActionEdit = (event: PointerEvent): void => {
    if (!this.actionEdit) return;
    const edit = this.actionEdit;
    const secondsPerPixel = this.project.duration / Math.max(1, edit.width);
    const delta = (event.clientX - edit.startX) * secondsPerPixel;
    if (edit.resize) {
      edit.action.duration = Math.max(
        1 / this.project.fps,
        Math.min(this.project.duration - edit.start, edit.duration + delta),
      );
    } else {
      edit.action.start = Math.max(0, Math.min(this.project.duration - edit.duration, edit.start + delta));
    }
    this.actionChanged.emit();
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

  positionActionsFor(objectId: string): PositionAnimationAction[] {
    return this.project.actions.filter(
      (action): action is PositionAnimationAction => action.target === objectId && action.kind === 'move',
    );
  }

  laneCount(objectId: string): number {
    return Math.max(1, this.project.actions.filter((action) => action.target === objectId).length);
  }

  actionName(kind: AnimationKind): string {
    return {
      move: 'Déplacer',
      rotate: 'Rotation',
      scale: 'Échelle',
      fade: 'Opacité',
      bounce: 'Rebond',
      pulse: 'Pulsation',
      shake: 'Tremblement',
      typewriter: 'Écriture',
    }[kind];
  }

  ngOnDestroy(): void {
    this.actionEditController?.abort();
    this.keyframeEditController?.abort();
  }
}
