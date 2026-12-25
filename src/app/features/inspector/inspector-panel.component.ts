import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  AnimationAction,
  AnimationKind,
  Project,
  SceneObject,
  SceneObjectKind,
} from '../../core/models/project.model';

@Component({
  selector: 'lae-inspector-panel',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './inspector-panel.component.html',
})
export class InspectorPanelComponent {
  @Input({ required: true }) project!: Project;
  @Input() selected: SceneObject | undefined;
  @Input() selectedActions: AnimationAction[] = [];
  @Input() positionX = 0;
  @Input() positionY = 0;
  @Input() currentTime = 0;
  @Input() selectedKeyframeId: string | null = null;
  @Output() changed = new EventEmitter<void>();
  @Output() removeObject = new EventEmitter<string>();
  @Output() loadDemo = new EventEmitter<void>();
  @Output() addAction = new EventEmitter<void>();
  @Output() removeAction = new EventEmitter<string>();
  @Output() duplicateAction = new EventEmitter<string>();
  @Output() assignContent = new EventEmitter<SceneObjectKind>();
  @Output() positionChanged = new EventEmitter<{ x?: number; y?: number }>();
  @Output() addKeyframe = new EventEmitter<string>();
  @Output() changeActionKind = new EventEmitter<{ actionId: string; kind: AnimationKind }>();

  get positionLocked(): boolean {
    const selected = this.selectedActions.find(
      (action) =>
        action.kind === 'move' &&
        action.keyframes.some((keyframe) => keyframe.id === this.selectedKeyframeId),
    );
    const active = selected ?? [...this.selectedActions].reverse().find((action) => action.kind === 'move');
    return active?.kind === 'move' && active.locked;
  }

  parameterName(kind: AnimationKind, index: number): string {
    return kind === 'move' ? (index === 0 ? 'X' : 'Y') : `Échelle ${index === 0 ? 'X' : 'Y'}`;
  }

  configureAction(action: AnimationAction, kind: AnimationKind): void {
    if (action.kind === kind || (action.kind === 'move' && action.locked)) return;
    this.changeActionKind.emit({ actionId: action.id, kind });
  }

  parameterValues(action: AnimationAction, endpoint: 'from' | 'to'): number[] {
    return action.kind === 'move' ? [] : action[endpoint];
  }

  updateParameter(action: AnimationAction, endpoint: 'from' | 'to', index: number, value: number): void {
    if (action.kind === 'move') return;
    action[endpoint][index] = value;
    this.changed.emit();
  }
}
