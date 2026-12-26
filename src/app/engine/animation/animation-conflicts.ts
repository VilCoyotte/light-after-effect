import type { AnimationAction, AnimationKind } from '../../core/models/project.model';

export interface AnimationInterval {
  id?: string;
  target: string;
  kind: AnimationKind;
  start: number;
  duration: number;
}

const animatedProperties: Record<AnimationKind, readonly string[]> = {
  move: ['positionX', 'positionY'],
  rotate: ['rotation'],
  scale: ['scaleX', 'scaleY'],
  fade: ['opacity'],
  bounce: ['positionY'],
  pulse: ['scaleX', 'scaleY'],
  shake: ['positionX'],
  typewriter: ['text'],
};

export function findAnimationConflict(
  actions: readonly AnimationAction[],
  candidate: AnimationInterval,
): AnimationAction | undefined {
  return findAnimationConflicts(actions, candidate)[0];
}

export function findAnimationConflicts(
  actions: readonly AnimationAction[],
  candidate: AnimationInterval,
): AnimationAction[] {
  const candidateEnd = candidate.start + candidate.duration;
  const properties = animatedProperties[candidate.kind];

  return actions.filter((action) => {
    if (action.target !== candidate.target || action.id === candidate.id) return false;
    if (!properties.some((property) => animatedProperties[action.kind].includes(property))) return false;
    return candidate.start < action.start + action.duration && action.start < candidateEnd;
  });
}
