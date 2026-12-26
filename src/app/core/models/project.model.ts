export type SceneObjectKind = 'empty' | 'rect' | 'circle' | 'line' | 'text' | 'image';
export type AnimationKind =
  'move' | 'rotate' | 'scale' | 'fade' | 'bounce' | 'pulse' | 'shake' | 'typewriter';
export type EasingKind = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

export interface AnimationKeyframe<TValue = number[]> {
  id: string;
  time: number;
  value: TValue;
}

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
  | (TweenAnimationAction & {
      kind: 'rotate' | 'scale' | 'fade';
      keyframes: AnimationKeyframe<number[]>[];
    });

export type AnimationAction = PositionAnimationAction | TweenAnimationAction;

export interface Project {
  version: 2;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  objects: SceneObject[];
  actions: AnimationAction[];
}
