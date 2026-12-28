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
  | 'image';
export type StrokeStyle = 'solid' | 'dashed' | 'dotted';
export type AnimationKind =
  'move' | 'rotate' | 'scale' | 'fade' | 'bounce' | 'pulse' | 'shake' | 'typewriter';
export type EasingKind = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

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
  /** Local path vertices for triangles, polygons, lines, polylines, Bezier curves and arrows. */
  geometryPoints?: GeometryPoint[];
  fillEnabled?: boolean;
  fillColor?: string;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  opacity: number;
  color: string;
  text: string;
  fontFamily?: string;
  visible: boolean;
  locked: boolean;
  src?: string;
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
  /** Rotate, scale and fade actions use explicit timeline keyframes when this is present. */
  keyframes?: AnimationKeyframe<number[]>[];
}

export type KeyframedAnimationAction =
  | PositionAnimationAction
  | PointAnimationAction
  | (TweenAnimationAction & {
      kind: 'rotate' | 'scale' | 'fade';
      keyframes: AnimationKeyframe<number[]>[];
    });

export type AnimationAction = PositionAnimationAction | PointAnimationAction | TweenAnimationAction;

export interface Project {
  version: 3;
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
