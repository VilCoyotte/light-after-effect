import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import type { OnChanges, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/services/i18n.service';
import { TranslatePipe } from '../../core/services/translate.pipe';
import type {
  AnimationAction,
  AnimationKind,
  GeometryPoint,
  KeyframedAnimationAction,
  Project,
  SceneObject,
  SceneObjectKind,
  StrokeStyle,
  TextAnimationSettings,
  TangentMode,
  EasingKind,
} from '../../core/models/project.model';
import { DEFAULT_TEXT_ANIMATION_SETTINGS } from '../../core/models/project.model';

@Component({
  selector: 'lae-inspector-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslatePipe],
  templateUrl: './inspector-panel.component.html',
})
export class InspectorPanelComponent implements OnChanges {
  private readonly i18n = inject(I18nService);
  @Input({ required: true }) project!: Project;
  @Input() selected: SceneObject | undefined;
  @Input() selectedObjects: SceneObject[] = [];
  @Input() groupPositionX = 0;
  @Input() groupPositionY = 0;
  @Input() groupRotation = 0;
  @Input() groupScale = 100;
  @Input() commonOpacity: number | null = null;
  @Input() commonZIndex: number | null = null;
  @Input() currentZIndex = 0;
  @Input() canChangeStacking = true;
  @Input() commonFillColor: string | null = null;
  @Input() commonStrokeColor: string | null = null;
  @Input() commonStrokeWidth: number | null = null;
  @Input() canCollectiveMove = true;
  @Input() canCollectiveRotate = true;
  @Input() canCollectiveScale = true;
  @Input() canCollectiveOpacity = true;
  @Input() canCollectiveStyle = true;
  @Input() alignmentReference: 'selection' | 'composition' | 'parent' = 'selection';
  @Input() collectiveFillCompatible = false;
  @Input() collectiveStrokeCompatible = false;
  @Input() selectedActions: AnimationAction[] = [];
  @Input() positionX = 0;
  @Input() positionY = 0;
  @Input() currentTime = 0;
  @Input() selectedKeyframeId: string | null = null;
  @Input() selectedActionId: string | null = null;
  @Input() animationMessage: string | null = null;
  @Input() rotationValue = 0;
  @Input() scaleXValue = 1;
  @Input() scaleYValue = 1;
  @Input() opacityValue = 1;
  @Input() currentStrokeProgress = 100;
  @Input() currentTextProgress = 100;
  @Input() currentPathProgress = 0;
  @Input() pathTargetName = '';
  @Input() pathProgressLocked = false;
  @Input() pathIsClosed = false;
  @Input() pathAnimationExists = false;
  @Input() pathAnimationDurationAvailable = 1;
  @Input() pathSelectionActive = false;
  @Input() compatiblePathObjects: SceneObject[] = [];
  @Input() pivotXValue = 50;
  @Input() pivotYValue = 50;
  @Input() pivotEditing = false;
  @Input() pivotLocked = true;
  @Input() pointEditing = false;
  @Input() selectedGeometryPointId: string | null = null;
  @Input() selectedGeometryPoint?: GeometryPoint;
  @Input() pointEditMessage = '';
  @Output() changed = new EventEmitter<void>();
  @Output() collectiveTransformChanged = new EventEmitter<{
    property: 'x' | 'y' | 'rotation' | 'scale';
    value: number;
  }>();
  @Output() beginCollectiveEdit = new EventEmitter<void>();
  @Output() endCollectiveEdit = new EventEmitter<void>();
  @Output() collectivePropertyChanged = new EventEmitter<{
    property: 'opacity' | 'fillColor' | 'strokeColor' | 'strokeWidth';
    value: number | string;
  }>();
  @Output() alignmentReferenceChange = new EventEmitter<'selection' | 'composition' | 'parent'>();
  @Output() alignRequested = new EventEmitter<'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom'>();
  @Output() distributeRequested = new EventEmitter<'horizontal' | 'vertical'>();
  @Output() textProgressChanged = new EventEmitter<number>();
  @Output() textSettingsChanged = new EventEmitter<Partial<TextAnimationSettings>>();
  @Output() regenerateTextOrder = new EventEmitter<void>();
  @Output() beginTextProgressEdit = new EventEmitter<void>();
  @Output() endTextProgressEdit = new EventEmitter<void>();
  @Output() pathProgressChanged = new EventEmitter<number>();
  @Output() pathDirectionChanged = new EventEmitter<'normal' | 'reverse'>();
  @Output() pathOrientationChanged = new EventEmitter<'fixed' | 'tangent'>();
  @Output() createPathAnimation = new EventEmitter<{
    turns: number;
    duration: number;
    start: number;
    arrival: number;
    ease: EasingKind;
  }>();
  @Output() choosePath = new EventEmitter<void>();
  @Output() choosePathCandidate = new EventEmitter<string>();
  @Output() clearPath = new EventEmitter<void>();
  @Output() cancelPathSelection = new EventEmitter<void>();
  @Output() lifetimeStartChange = new EventEmitter<number>();
  @Output() lifetimeEndChange = new EventEmitter<number>();
  @Output() lifetimeEndLinkChange = new EventEmitter<boolean>();
  @Output() removeObject = new EventEmitter<string>();
  @Output() loadDemo = new EventEmitter<void>();
  @Output() addAction = new EventEmitter<AnimationKind>();
  @Output() removeAction = new EventEmitter<string>();
  @Output() duplicateAction = new EventEmitter<string>();
  @Output() toggleActionLock = new EventEmitter<string>();
  @Output() assignContent = new EventEmitter<SceneObjectKind>();
  @Output() positionChanged = new EventEmitter<{ x?: number; y?: number }>();
  @Output() changeActionKind = new EventEmitter<{ actionId: string; kind: AnimationKind }>();
  @Output() selectAction = new EventEmitter<string>();
  @Output() addKeyframe = new EventEmitter<string>();
  @Output() moveKeyframe = new EventEmitter<{ actionId: string; keyframeId: string; time: number }>();
  @Output() actionTimingChange = new EventEmitter<{
    actionId: string;
    start: number;
    duration: number;
  }>();
  @Output() updateProperty = new EventEmitter<{
    property: 'rotation' | 'scaleX' | 'scaleY' | 'opacity' | 'zIndex';
    value: number;
  }>();
  @Output() stackingRequested = new EventEmitter<'front' | 'up' | 'down' | 'back'>();
  @Output() strokeProgressChanged = new EventEmitter<number>();
  @Output() beginStrokeProgressEdit = new EventEmitter<void>();
  @Output() endStrokeProgressEdit = new EventEmitter<void>();
  @Output() togglePivotEditing = new EventEmitter<void>();
  @Output() togglePointEditing = new EventEmitter<void>();
  @Output() finishPointEditing = new EventEmitter<void>();
  @Output() selectGeometryPoint = new EventEmitter<string>();
  @Output() pointChanged = new EventEmitter<{ x?: number; y?: number }>();

  pathAnimationTurns = 1;
  pathAnimationDuration = 1;
  pathAnimationStart = 0;
  pathAnimationArrival = 100;
  pathAnimationEase: EasingKind = 'linear';
  private pathStartEdited = false;
  private pathDurationEdited = false;
  private pathFormIdentity = '';

  ngOnChanges(changes: SimpleChanges): void {
    const identity = `${this.selected?.id ?? ''}:${this.selected?.pathTargetId ?? ''}:${this.pathAnimationExists}`;
    if (identity !== this.pathFormIdentity) {
      this.pathFormIdentity = identity;
      this.pathAnimationTurns = 1;
      this.pathAnimationEase = 'linear';
      this.pathStartEdited = false;
      this.pathDurationEdited = false;
      this.pathAnimationStart = this.currentTime;
      this.pathAnimationDuration = this.pathAnimationDurationAvailable;
      this.pathAnimationArrival = this.selected?.pathDirection === 'reverse' ? 0 : 100;
    } else if (changes['currentTime'] && !this.pathStartEdited) {
      this.pathAnimationStart = this.currentTime;
      if (!this.pathDurationEdited) this.pathAnimationDuration = this.pathAnimationDurationAvailable;
    } else if (changes['pathAnimationDurationAvailable'] && !this.pathDurationEdited) {
      this.pathAnimationDuration = this.pathAnimationDurationAvailable;
    }
  }

  updatePathAnimationStart(value: number): void {
    this.pathAnimationStart = value;
    this.pathStartEdited = true;
    if (!this.pathDurationEdited) {
      this.pathAnimationDuration = Math.max(
        0,
        this.pathAnimationDurationAvailable - (value - this.currentTime),
      );
    }
  }

  updatePathAnimationDuration(value: number): void {
    this.pathAnimationDuration = value;
    this.pathDurationEdited = true;
  }

  changeFollowPathDirection(direction: 'normal' | 'reverse'): void {
    if (!this.pathIsClosed && !this.pathAnimationExists) {
      this.pathAnimationArrival = direction === 'reverse' ? 0 : 100;
    }
    this.pathDirectionChanged.emit(direction);
  }

  submitPathAnimation(): void {
    this.createPathAnimation.emit({
      turns: this.pathAnimationTurns,
      duration: this.pathAnimationDuration,
      start: this.pathAnimationStart,
      arrival: this.pathAnimationArrival,
      ease: this.pathAnimationEase,
    });
  }
  @Output() tangentChanged = new EventEmitter<{
    handleId: string;
    property: 'incomingTangent' | 'outgoingTangent';
    x?: number;
    y?: number;
  }>();
  @Output() tangentModeChange = new EventEmitter<TangentMode>();
  @Output() removePoint = new EventEmitter<string>();
  @Output() addPointAnimation = new EventEmitter<{
    property: 'position' | 'incomingTangent' | 'outgoingTangent';
    handleId?: string;
  }>();
  @Output() pivotChanged = new EventEmitter<{ x?: number; y?: number }>();
  newActionKind: AnimationKind = 'move';

  get stackingValue(): number | null {
    return this.selectedObjects.length > 1 ? this.commonZIndex : this.currentZIndex;
  }

  lifetimeDuration(object: SceneObject): number {
    const end =
      object.lifetimeEndLinked === false
        ? (object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    return Math.max(0, end - (object.lifetimeStart ?? 0));
  }

  textSettings(object: SceneObject): TextAnimationSettings {
    return { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation };
  }

  directMemberCount(object: SceneObject): number {
    return object.kind === 'group'
      ? this.project.objects.filter((member) => member.parentId === object.id).length
      : 0;
  }

  hasCommonGroupParent(): boolean {
    if (this.selectedObjects.length === 0) return false;
    const parentId = this.selectedObjects[0]?.parentId;
    return !!parentId && this.selectedObjects.every((object) => object.parentId === parentId);
  }

  textAnimationLocked(object: SceneObject): boolean {
    return (
      object.locked || this.selectedActions.some((action) => action.kind === 'textProgress' && action.locked)
    );
  }

  setTextSetting<K extends keyof TextAnimationSettings>(property: K, value: TextAnimationSettings[K]): void {
    this.textSettingsChanged.emit({ [property]: value });
  }

  isVectorShape(object: SceneObject): boolean {
    return ['rect', 'circle', 'triangle', 'polygon', 'line', 'polyline', 'bezier', 'arrow'].includes(
      object.kind,
    );
  }

  canAnimateStroke(object: SceneObject): boolean {
    return ['line', 'arrow', 'polyline', 'bezier', 'rect', 'circle', 'triangle', 'polygon'].includes(
      object.kind,
    );
  }

  setStrokeProgress(value: number): void {
    if (!Number.isFinite(value)) return;
    this.strokeProgressChanged.emit(Math.max(0, Math.min(100, value)));
  }

  strokeProgressLocked(object: SceneObject): boolean {
    return (
      object.locked ||
      this.selectedActions.some(
        (action) =>
          action.kind === 'stroke' &&
          action.locked &&
          (action.id === this.selectedActionId ||
            (this.currentTime >= action.start && this.currentTime <= action.start + action.duration)),
      )
    );
  }

  setStrokeDirection(object: SceneObject, value: 'normal' | 'reverse'): void {
    object.strokeDirection = value;
    this.changed.emit();
  }

  isEditableGeometry(object: SceneObject): boolean {
    return (
      object.kind === 'line' ||
      object.kind === 'arrow' ||
      object.kind === 'triangle' ||
      object.kind === 'polygon' ||
      object.kind === 'polyline' ||
      object.kind === 'bezier'
    );
  }

  geometryPointLabel(object: SceneObject, index: number): string {
    return object.kind === 'polyline' || object.kind === 'bezier' || object.kind === 'polygon'
      ? this.i18n.translate('object.numberedPoint', { number: index + 1 })
      : this.i18n.translate('object.letteredPoint', { letter: String.fromCharCode(65 + index) });
  }

  geometryPointIndex(object: SceneObject, pointId: string): number {
    return object.geometryPoints?.findIndex((point) => point.id === pointId) ?? -1;
  }

  canDeleteGeometryPoint(object: SceneObject): boolean {
    const point = object.geometryPoints?.find((item) => item.id === this.selectedGeometryPointId);
    const tangentIds = new Set([point?.incomingTangent?.id, point?.outgoingTangent?.id]);
    return (
      (object.kind === 'polyline' || object.kind === 'bezier' || object.kind === 'polygon') &&
      (object.geometryPoints?.length ?? 0) > (object.kind === 'polygon' ? 3 : 2) &&
      !this.selectedActions.some(
        (action) =>
          action.kind === 'point' &&
          action.locked &&
          (action.pointId === this.selectedGeometryPointId ||
            (action.handleId !== undefined && tangentIds.has(action.handleId))),
      )
    );
  }

  canAddPointAnimation(pointId: string): boolean {
    return !this.selectedActions.some(
      (action) =>
        action.kind === 'point' &&
        action.pointId === pointId &&
        (action.property ?? 'position') === 'position',
    );
  }

  isTangentLocked(
    pointId: string,
    property: 'incomingTangent' | 'outgoingTangent',
    handleId: string,
  ): boolean {
    const point = this.selected?.geometryPoints?.find((item) => item.id === pointId);
    const linked =
      point?.tangentMode !== 'independent' && !!point?.incomingTangent && !!point.outgoingTangent;
    return this.selectedActions.some(
      (action) =>
        action.kind === 'point' &&
        action.pointId === pointId &&
        action.locked &&
        (linked
          ? action.property === 'incomingTangent' || action.property === 'outgoingTangent'
          : action.property === property && action.handleId === handleId),
    );
  }

  canAddTangentAnimation(
    pointId: string,
    property: 'incomingTangent' | 'outgoingTangent',
    handleId: string,
  ): boolean {
    const point = this.selected?.geometryPoints?.find((item) => item.id === pointId);
    const linked =
      point?.tangentMode !== 'independent' && !!point?.incomingTangent && !!point.outgoingTangent;
    return !this.selectedActions.some(
      (action) =>
        action.kind === 'point' &&
        action.pointId === pointId &&
        (linked
          ? action.property === 'incomingTangent' || action.property === 'outgoingTangent'
          : action.property === property && action.handleId === handleId),
    );
  }

  isClosedShape(object: SceneObject): boolean {
    return (
      object.kind === 'rect' ||
      object.kind === 'circle' ||
      object.kind === 'triangle' ||
      object.kind === 'polygon'
    );
  }

  fillIsEnabled(object: SceneObject): boolean {
    return object.fillEnabled ?? this.isClosedShape(object);
  }

  strokeIsEnabled(object: SceneObject): boolean {
    return (
      object.strokeEnabled ??
      (object.kind === 'line' ||
        object.kind === 'polyline' ||
        object.kind === 'bezier' ||
        object.kind === 'arrow')
    );
  }

  vectorColor(object: SceneObject, property: 'fillColor' | 'strokeColor'): string {
    return object[property] ?? object.color;
  }

  setVectorColor(object: SceneObject, property: 'fillColor' | 'strokeColor', color: string): void {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    object[property] = color;
    this.changed.emit();
  }

  setManualVectorColor(object: SceneObject, property: 'fillColor' | 'strokeColor', value: string): void {
    if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return;
    const expanded =
      value.length === 4 ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}` : value;
    this.setVectorColor(object, property, expanded);
  }

  setStrokeStyle(object: SceneObject, style: StrokeStyle): void {
    object.strokeStyle = style;
    this.changed.emit();
  }

  setStrokeWidth(object: SceneObject, width: number): void {
    if (!Number.isFinite(width) || width < 0) return;
    object.strokeWidth = width;
    this.changed.emit();
  }

  get positionLocked(): boolean {
    const selectedAction = this.selectedActions.find((action) => action.id === this.selectedActionId);
    const selected = this.selectedActions.find(
      (action) =>
        action.kind === 'move' &&
        action.keyframes.some((keyframe) => keyframe.id === this.selectedKeyframeId),
    );
    const active =
      (selectedAction?.kind === 'move' ? selectedAction : undefined) ??
      selected ??
      [...this.selectedActions].reverse().find((action) => action.kind === 'move');
    return !!active?.locked;
  }

  get selectedAnimationLocked(): boolean {
    return !!this.selectedActions.find((action) => action.id === this.selectedActionId)?.locked;
  }

  propertyLocked(property: 'position' | 'rotation' | 'scale' | 'opacity' | 'zIndex'): boolean {
    const action = this.selectedActions.find((item) => item.id === this.selectedActionId);
    if (!action?.locked) return false;
    const kinds: Record<typeof property, AnimationKind[]> = {
      position: ['move', 'bounce'],
      rotation: ['rotate'],
      scale: ['scale', 'pulse'],
      opacity: ['fade'],
      zIndex: ['zIndex'],
    };
    return action.kind !== 'point' && kinds[property].includes(action.kind);
  }

  parameterName(kind: AnimationKind, index: number): string {
    return kind === 'move'
      ? index === 0
        ? 'X'
        : 'Y'
      : this.i18n.translate('object.scaleAxis', { axis: index === 0 ? 'X' : 'Y' });
  }

  configureAction(action: AnimationAction, kind: AnimationKind): void {
    if (action.kind === kind || action.locked) return;
    this.changeActionKind.emit({ actionId: action.id, kind });
  }

  parameterValues(action: AnimationAction, endpoint: 'from' | 'to'): number[] {
    return action.kind === 'move' || action.kind === 'point' ? [] : action[endpoint];
  }

  updateParameter(action: AnimationAction, endpoint: 'from' | 'to', index: number, value: number): void {
    if (action.kind === 'move' || action.kind === 'point' || action.locked || !Number.isFinite(value)) return;
    const boundedValue = action.kind === 'stroke' ? Math.max(0, Math.min(100, value)) : value;
    action[endpoint][index] = boundedValue;
    const frame = endpoint === 'from' ? action.keyframes?.[0] : action.keyframes?.at(-1);
    if (frame) frame.value[index] = boundedValue;
    this.changed.emit();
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

  updateTiming(action: AnimationAction, property: 'start' | 'duration', value: number): void {
    this.actionTimingChange.emit({
      actionId: action.id,
      start: property === 'start' ? value : action.start,
      duration: property === 'duration' ? value : action.duration,
    });
  }

  actionLabel(action: AnimationAction): string {
    if (action.kind === 'zIndex') return this.i18n.translate('stacking.zIndex');
    if (action.kind === 'pathProgress') return this.i18n.translate('followPath.actionName');
    if (action.kind !== 'point') return action.kind;
    const object = this.project.objects.find((item) => item.id === action.target);
    const index = object?.geometryPoints?.findIndex((point) => point.id === action.pointId) ?? -1;
    if (!object || index < 0) return this.i18n.translate('object.pointAnimation');
    const propertyName = {
      position: this.i18n.translate('common.position'),
      incomingTangent: this.i18n.translate('object.incoming'),
      outgoingTangent: this.i18n.translate('object.outgoing'),
    }[action.property ?? 'position'];
    return `${this.geometryPointLabel(object, index)} · ${propertyName}`;
  }
}
