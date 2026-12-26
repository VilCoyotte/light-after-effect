import type { AnimationKeyframe } from '../../core/models/project.model';

/** Creates an independent keyframe value so editing one frame cannot mutate another. */
export function createAnimationKeyframe<TValue extends readonly number[]>(
  time: number,
  value: TValue,
): AnimationKeyframe<TValue> {
  return { id: crypto.randomUUID(), time, value: [...value] as unknown as TValue };
}

export function createAnimationKeyframePair<TValue extends readonly number[]>(
  startTime: number,
  endTime: number,
  startValue: TValue,
  endValue: TValue,
): [AnimationKeyframe<TValue>, AnimationKeyframe<TValue>] {
  return [createAnimationKeyframe(startTime, startValue), createAnimationKeyframe(endTime, endValue)];
}
