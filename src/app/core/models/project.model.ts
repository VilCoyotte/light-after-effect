export type SceneObjectKind =
  | 'empty'
  | 'rect'
  | 'circle'
  | 'triangle'
  | 'polygon'
  | 'line'
  | 'polyline'
  | 'bezier'
  | 'arrow'
  | 'text'
  | 'image'
  | 'group';
export type StrokeStyle = 'solid' | 'dashed' | 'dotted';
export type StrokeDirection = 'normal' | 'reverse';
export type AnimationKind =
  | 'move'
  | 'zIndex'
  | 'rotate'
  | 'scale'
  | 'fade'
  | 'bounce'
  | 'pulse'
  | 'shake'
  | 'typewriter'
  | 'stroke'
  | 'textProgress'
  | 'pathProgress'
  | 'textPathOffset'
  | 'textPathDistance'
  | 'textPathSpacing';
export type EasingKind = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
export type TextAnimationUnit = 'character' | 'word' | 'line';
export type TextAnimationEffect = 'reveal' | 'opacity' | 'position' | 'scale' | 'rotation';
export type TextAnimationOrder = 'normal' | 'reverse' | 'random';
export type TextPathAlignment = 'start' | 'center' | 'end';

export interface TextAnimationSettings {
  unit: TextAnimationUnit;
  effect: TextAnimationEffect;
  order: TextAnimationOrder;
  /** Unit-to-unit overlap from 0 to 100 percent. Ignored for reveal. */
  overlap: number;
  offsetX: number;
  offsetY: number;
  scaleStart: number;
  rotationStart: number;
  /** Stable 32-bit seed for deterministic random order. */
  randomSeed: number;
}

export const DEFAULT_TEXT_ANIMATION_SETTINGS: Readonly<TextAnimationSettings> = {
  unit: 'character',
  effect: 'reveal',
  order: 'normal',
  overlap: 25,
  offsetX: 0,
  offsetY: 30,
  scaleStart: 0,
  rotationStart: 90,
  randomSeed: 1,
};

export interface AnimationKeyframe<TValue = number[]> {
  id: string;
  time: number;
  value: TValue;
}

export interface GeometryPoint {
  id: string;
  x: number;
  y: number;
  incomingTangent?: GeometryTangent;
  outgoingTangent?: GeometryTangent;
  tangentMode?: TangentMode;
}

export interface GeometryTangent {
  id: string;
  x: number;
  y: number;
}

export type TangentMode = 'symmetric' | 'aligned' | 'independent';

export interface SceneObject {
  id: string;
  name: string;
  kind: SceneObjectKind;
  /** Group parent; render stacking is evaluated within each sibling set. */
  parentId?: string | null;
  /** Integer stacking level within the immediate parent's coordinate space. */
  zIndex?: number;
  /** Stable sibling tie-breaker used by stacking commands; independent of layer order. */
  stackOrder?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  /** Local pivot position as percentages of the object's unscaled dimensions. */
  pivotX?: number;
  pivotY?: number;
  /** Composition-space correction to the pivot position, retained after pivot changes. */
  pivotOffsetX?: number;
  pivotOffsetY?: number;
  /** Missing values in older projects are treated as a centered, locked pivot. */
  pivotLocked?: boolean;
  /** Structural visibility start in composition seconds. Missing values default to zero. */
  lifetimeStart?: number;
  /** Explicit visibility end in composition seconds; ignored while linked to composition end. */
  lifetimeEnd?: number;
  /** Missing values in older projects default to true to preserve full-composition visibility. */
  lifetimeEndLinked?: boolean;
  /** Progress of the text reveal, defaulting to 100 for legacy projects. */
  textProgress?: number;
  /** Per-object settings for the sequential text effect. */
  textAnimation?: TextAnimationSettings;
  /** Local path vertices for triangles, polygons, lines, polylines, Bezier curves and arrows. */
  geometryPoints?: GeometryPoint[];
  fillEnabled?: boolean;
  fillColor?: string;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  /** Percentage of the vector outline to reveal; older projects default to 100. */
  strokeProgress?: number;
  /** Direction of trace reveal. The first path vertex remains the origin for closed shapes. */
  strokeDirection?: StrokeDirection;
  /** Stable ID of the graphic used as a path support. */
  pathTargetId?: string;
  /** Unbounded for closed paths, bounded to [0, 100] for open paths. */
  pathProgress?: number;
  pathDirection?: StrokeDirection;
  pathOrientation?: 'fixed' | 'tangent';
  /** Stable path reference used only to position text glyphs along a support. */
  textPathTargetId?: string;
  textPathAlignment?: TextPathAlignment;
  textPathOffset?: number;
  textPathDistance?: number;
  textPathSpacing?: number;
  textPathReverse?: boolean;
  opacity: number;
  color: string;
  text: string;
  fontFamily?: string;
  visible: boolean;
  locked: boolean;
  src?: string;
  /** Reusable local scene and animation data for an animated clip. Only groups may own clip data. */
  clipContent?: AnimatedClipContent;
}

export interface AnimatedClipContent {
  version: 1;
  name: string;
  width: number;
  height: number;
  /** Optional for compatibility with clips created before the cadence field was stored. */
  fps?: number;
  duration: number;
  objects: SceneObject[];
  actions: AnimationAction[];
}

interface AnimationActionBase {
  id: string;
  target: string;
  start: number;
  duration: number;
  locked?: boolean;
}

export interface PositionAnimationAction extends AnimationActionBase {
  kind: 'move';
  keyframes: AnimationKeyframe<[number, number]>[];
  locked: boolean;
}

export interface PointAnimationAction extends AnimationActionBase {
  kind: 'point';
  pointId: string;
  property?: 'position' | 'incomingTangent' | 'outgoingTangent';
  handleId?: string;
  keyframes: AnimationKeyframe<[number, number]>[];
  locked: boolean;
}

export interface TweenAnimationAction extends AnimationActionBase {
  kind: Exclude<AnimationKind, 'move'>;
  from: number[];
  to: number[];
  ease: EasingKind;
  /** Tween actions can store explicit timeline keyframes for properties edited in the timeline. */
  keyframes?: AnimationKeyframe<number[]>[];
}

export type KeyframedAnimationAction =
  | PositionAnimationAction
  | PointAnimationAction
  | (TweenAnimationAction & {
      kind: 'rotate' | 'scale' | 'fade' | 'stroke';
      keyframes: AnimationKeyframe<number[]>[];
    })
  | (TweenAnimationAction & {
      kind: 'zIndex';
      keyframes: AnimationKeyframe<number[]>[];
    })
  | (TweenAnimationAction & {
      kind: 'textProgress';
      keyframes: AnimationKeyframe<number[]>[];
    })
  | (TweenAnimationAction & {
      kind: 'pathProgress';
      keyframes: AnimationKeyframe<number[]>[];
    })
  | (TweenAnimationAction & {
      kind: 'textPathOffset' | 'textPathDistance' | 'textPathSpacing';
      keyframes: AnimationKeyframe<number[]>[];
    });

export type AnimationAction = PositionAnimationAction | PointAnimationAction | TweenAnimationAction;

export interface Project {
  version: 5;
  name: string;
  width: number;
  height: number;
  /** null or missing means transparent composition background. */
  backgroundColor?: string | null;
  fps: number;
  duration: number;
  objects: SceneObject[];
  actions: AnimationAction[];
}
